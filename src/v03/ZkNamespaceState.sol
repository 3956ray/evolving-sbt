// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { IEvolvingSBT } from "../interfaces/IEvolvingSBT.sol";
import { EvolvingSBT } from "../EvolvingSBT.sol";
import { ContributionRevocationRegistry } from "../ContributionRevocationRegistry.sol";
import { PrivacyRevocationRegistry, IRevocationObserver } from "./PrivacyRevocationRegistry.sol";
import { IPoseidonPair, IPoseidonTriple, IPoseidonFive, TreeState } from "./TreeState.sol";

/// @notice Record and validity roots for one immutable signed-growth namespace.
contract ZkNamespaceState is IRevocationObserver {
    using TreeState for TreeState.Archive;

    EvolvingSBT public immutable credential;
    bytes32 public immutable namespace;
    IPoseidonPair public immutable pairHasher;
    IPoseidonTriple public immutable tripleHasher;
    IPoseidonFive public immutable recordHasher;
    uint256 public immutable sourceChain;
    bytes32 public policyId;
    uint256 public policyTag;
    PrivacyRevocationRegistry public registry;

    TreeState.Archive private _records;
    uint256[17] private _empty;
    mapping(uint256 heapIndex => uint256 encodedNode) private _nodes;
    uint256 public currentValidityRoot;
    mapping(uint256 tokenId => uint256 word) public statusWord;
    mapping(uint256 tokenId => uint8[32] ordinals) private _ordinals;

    uint256 private constant STATUS_BITS = (1 << 65) - 1;
    event RecordArchived(
        uint256 indexed tokenId,
        address indexed holder,
        uint8 recordIndex,
        uint8 expOrdinal,
        uint64 validUntil,
        uint256 leaf,
        uint256 root
    );
    event ValidityUpdated(uint256 indexed tokenId, uint256 statusWord, uint256 leaf, uint256 root);
    error InvalidConfiguration();
    error UnauthorizedSource();
    error TokenOutOfRange();

    constructor(EvolvingSBT sbt, bytes32 ns, IPoseidonPair h2, IPoseidonTriple h3, IPoseidonFive h5) {
        if (
            address(sbt).code.length == 0 || ns == bytes32(0) || address(h2).code.length == 0
                || address(h3).code.length == 0 || address(h5).code.length == 0
        ) revert InvalidConfiguration();
        credential = sbt;
        namespace = ns;
        pairHasher = h2;
        tripleHasher = h3;
        recordHasher = h5;
        sourceChain = block.chainid;
        for (uint256 i; i < 16; ++i) {
            _empty[i + 1] = h2.poseidon([_empty[i], _empty[i]]);
        }
        currentValidityRoot = _empty[16];
    }

    modifier onlyCredential() {
        if (msg.sender != address(credential)) revert UnauthorizedSource();
        _;
    }

    /// @dev Called during namespace registration, before any transitions are possible.
    function bindPolicy(bytes32 policy, address issuer, address controller) external onlyCredential {
        if (address(registry) != address(0)) revert InvalidConfiguration();
        policyId = policy;
        policyTag = uint256(keccak256(abi.encode(sourceChain, credential, namespace, policy))) >> 8;
        registry = new PrivacyRevocationRegistry(credential, namespace, policy, issuer, controller, this);
    }

    function usesEnabled() external view returns (bool) {
        if (block.chainid != sourceChain || address(registry) == address(0) || !registry.activated()) {
            return false;
        }
        (, IEvolvingSBT.PolicyStatus memory live) = credential.policyOf(namespace, policyId);
        return live.usesEnabled;
    }

    /// @dev The source supplies the accepted history slots, not a caller-selected archive leaf.
    function onRecord(
        uint256 tokenId,
        EvolvingSBT.Record calldata record,
        uint8 index,
        bool correcting,
        uint8 replaced
    ) external onlyCredential {
        uint8 ordinal = correcting ? _ordinals[tokenId][replaced] : index;
        _ordinals[tokenId][index] = ordinal;
        uint256 meta = uint256(index) | (uint256(ordinal) << 5) | (uint256(record.validUntil) << 10);
        uint256 leaf = recordHasher.poseidon([uint256(3), policyTag, tokenId, uint160(record.subject), meta]);
        uint256 root = _records.append(pairHasher, 20, leaf);
        emit RecordArchived(tokenId, record.subject, index, ordinal, record.validUntil, leaf, root);
        if (correcting) _writeWord(tokenId, statusWord[tokenId] | (uint256(1) << (65 + uint256(replaced))));
    }

    function onLifecycle(uint256 tokenId, IEvolvingSBT.NamespaceStatus status, uint64 validUntil)
        external
        onlyCredential
    {
        // The archive uses five-bit record slots. This independent bound applies to the token's validity-tree key.
        if (tokenId == 0 || tokenId > type(uint16).max) revert TokenOutOfRange();
        uint256 lifecycle =
            (uint256(validUntil) << 1) | (status == IEvolvingSBT.NamespaceStatus.Active ? 1 : 0);
        _writeWord(tokenId, (statusWord[tokenId] & ~STATUS_BITS) | lifecycle);
    }

    function onBurn(uint256 tokenId) external onlyCredential {
        _writeWord(tokenId, 0);
    }

    function onRevocation(uint256 tokenId, uint256 recordIndex, ContributionRevocationRegistry.Target kind)
        external
    {
        if (msg.sender != address(registry)) revert UnauthorizedSource();
        uint256 bit = kind == ContributionRevocationRegistry.Target.Claim
            ? 97 + recordIndex
            : 129 + uint256(_ordinals[tokenId][recordIndex]);
        _writeWord(tokenId, statusWord[tokenId] | (uint256(1) << bit));
    }

    function _writeWord(uint256 tokenId, uint256 word) private {
        if (statusWord[tokenId] == word) return;
        statusWord[tokenId] = word;
        uint256 leaf = word == 0 ? 0 : tripleHasher.poseidon([uint256(4), tokenId, word]);
        uint256 node = leaf;
        uint256 index = (1 << 16) + tokenId - 1;
        for (uint256 level; level < 16; ++level) {
            // Offset by one so a genuine zero node is distinguishable from absent storage.
            if (node == _empty[level]) delete _nodes[index];
            else _nodes[index] = node + 1;
            uint256 sibling = _nodes[index ^ 1];
            sibling = sibling == 0 ? _empty[level] : sibling - 1;
            node =
                index & 1 == 0 ? pairHasher.poseidon([node, sibling]) : pairHasher.poseidon([sibling, node]);
            index >>= 1;
        }
        currentValidityRoot = node;
        emit ValidityUpdated(tokenId, word, leaf, node);
    }

    function currentRecordRoot() external view returns (uint256) {
        return _records.current();
    }

    function isRecentRecordRoot(uint256 root) external view returns (bool) {
        return _records.recent(root);
    }
}
