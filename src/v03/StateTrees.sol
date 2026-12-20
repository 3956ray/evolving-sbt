// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Parameters } from "./poseidon/Parameters.sol";
import { PoseidonBN254 } from "./poseidon/PoseidonBN254.sol";
import { IHolderTree, INamespaceTrees, IPrivateAdmission } from "../../spec/v03/IPrivateAdmission.sol";

/// @dev Storage and codecs shared by the account registry and each namespace manager.
///      Internal functions only. Writers never receive a root from a caller.
library StateTrees {
    uint256 internal constant FR =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 internal constant HOLDER = uint256(keccak256("ERC8498/v03/HOLDER")) >> 8;
    uint256 internal constant RECORD = uint256(keccak256("ERC8498/v03/RECORD")) >> 8;
    uint256 internal constant LIVE = uint256(keccak256("ERC8498/v03/LIVE")) >> 8;
    uint256 internal constant NODE_H = uint256(keccak256("ERC8498/v03/NODE_H")) >> 8;
    uint256 internal constant NODE_A = uint256(keccak256("ERC8498/v03/NODE_A")) >> 8;
    uint256 internal constant NODE_V = uint256(keccak256("ERC8498/v03/NODE_V")) >> 8;
    uint32 internal constant WINDOW = 64;
    uint256 internal constant TOKEN_CAPACITY = 1 << 16;

    struct Checkpoint {
        uint32 seq;
        uint256 root;
    }

    struct AppendTree {
        uint32 seq;
        uint8 depth;
        uint256 root;
        uint256 domain;
        uint256[21] zeros;
        uint256[21] frontier;
        Checkpoint[64] history;
    }

    struct LiveTree {
        uint64 seq;
        uint256 root;
        uint256[16] zeros;
        // One-based binary heap. A stored zero means uninitialized, even for a genuine zero hash.
        mapping(uint256 position => uint256) valuePlusOne;
        mapping(uint256 tokenId => uint256) word;
    }

    error HolderCapacity();
    error ArchiveCapacity();
    error TokenCapacity();
    error InvalidStatusWord();
    error InvalidHasher();

    /// @dev Called only from the two deployment constructors. Hash and table are fixed by this build.
    function checkHasher(PoseidonBN254 hasher) internal view {
        if (
            address(hasher).codehash != keccak256(type(PoseidonBN254).runtimeCode)
                || hasher.roundConstants().codehash != Parameters.TABLE_CODE_HASH
        ) revert InvalidHasher();
    }

    function initialize(AppendTree storage tree, PoseidonBN254 hasher, uint256 domain, uint8 depth) internal {
        assert(tree.depth == 0 && depth > 0 && depth <= 21 && (domain == NODE_H || domain == NODE_A));
        tree.depth = depth;
        tree.domain = domain;
        uint256 zero;
        for (uint256 level; level < depth; ++level) {
            tree.zeros[level] = zero;
            zero = hasher.hash3([domain, zero, zero]);
        }
        tree.root = zero;
    }

    function initialize(LiveTree storage tree, PoseidonBN254 hasher) internal {
        uint256 zero;
        for (uint256 level; level < 16; ++level) {
            tree.zeros[level] = zero;
            zero = hasher.hash3([NODE_V, zero, zero]);
        }
        tree.root = zero;
    }

    function append(AppendTree storage tree, PoseidonBN254 hasher, uint256 value)
        internal
        returns (uint32 index, uint32 seq, uint256 root)
    {
        index = tree.seq;
        uint256 domain = tree.domain;
        uint256 depth = tree.depth;
        if (index >= (uint256(1) << depth)) {
            if (domain == NODE_H) revert HolderCapacity();
            revert ArchiveCapacity();
        }
        // Only the lowest zero bit completes a new left subtree needed by a future right sibling.
        bool saved;
        uint256 pos = index;
        for (uint256 level; level < depth; ++level) {
            if (pos & 1 == 0) {
                if (!saved) {
                    tree.frontier[level] = value;
                    saved = true;
                }
                value = hasher.hash3([domain, value, tree.zeros[level]]);
            } else {
                value = hasher.hash3([domain, tree.frontier[level], value]);
            }
            pos >>= 1;
        }
        seq = index + 1;
        root = value;
        tree.seq = seq;
        tree.root = root;
        tree.history[index % WINDOW] = Checkpoint(seq, root);
    }

    function rootAt(AppendTree storage tree, uint32 seq) internal view returns (bool, uint256) {
        uint32 n = tree.seq;
        if (seq == 0 || seq > n || n - seq >= WINDOW) return (false, 0);
        Checkpoint storage item = tree.history[(seq - 1) % WINDOW];
        if (item.seq != seq) return (false, 0);
        return (true, item.root);
    }

    function known(AppendTree storage tree, uint256 root) internal view returns (bool) {
        uint32 n = tree.seq;
        uint32 start = n > WINDOW ? n - WINDOW : 0;
        while (n > start) {
            Checkpoint storage item = tree.history[(n - 1) % WINDOW];
            if (item.seq == n && item.root == root) return true;
            --n;
        }
        return false;
    }

    function update(LiveTree storage tree, PoseidonBN254 hasher, uint256 tokenId, uint256 word)
        internal
        returns (bool changed)
    {
        if (tokenId == 0 || tokenId > TOKEN_CAPACITY) revert TokenCapacity();
        if (word >> 161 != 0) revert InvalidStatusWord();
        uint256 pos = TOKEN_CAPACITY + tokenId - 1;
        if (tree.word[tokenId] == word && tree.valuePlusOne[pos] != 0) return false;
        tree.word[tokenId] = word;
        uint256 value = hasher.hash3([LIVE, tokenId, word]);
        for (uint256 level; level < 16; ++level) {
            tree.valuePlusOne[pos] = value + 1;
            uint256 stored = tree.valuePlusOne[pos ^ 1];
            uint256 peer = stored == 0 ? tree.zeros[level] : stored - 1;
            value = pos & 1 == 0 ? hasher.hash3([NODE_V, value, peer]) : hasher.hash3([NODE_V, peer, value]);
            pos >>= 1;
        }
        tree.root = value;
        ++tree.seq;
        return true;
    }

    /// @dev Common read-side check. Execution and proof verification belong to the later gate.
    function checkRoots(IHolderTree h, INamespaceTrees av, uint256 holder, uint256 archive, uint256 live)
        internal
        view
    {
        if (!h.knownHolderRoot(holder)) revert IPrivateAdmission.UnknownHolderRoot();
        if (!av.knownArchiveRoot(archive)) revert IPrivateAdmission.UnknownArchiveRoot();
        (, uint256 current) = av.validityHead();
        if (live != current) revert IPrivateAdmission.InvalidValidityRoot();
    }
}
