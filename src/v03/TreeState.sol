// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @dev ABIs of the deployed circomlibjs BN254 Poseidon contracts.
interface IPoseidonPair {
    function poseidon(uint256[2] calldata inputs) external pure returns (uint256);
}

interface IPoseidonTriple {
    function poseidon(uint256[3] calldata inputs) external pure returns (uint256);
}

interface IPoseidonFive {
    function poseidon(uint256[5] calldata inputs) external pure returns (uint256);
}

/// @dev Lean incremental Merkle tree: a lone node is promoted without hashing.
/// Only the frontier and last 64 roots are necessary on-chain; leaves are emitted for wallet reconstruction.
library TreeState {
    uint256 internal constant HISTORY = 64;

    struct Archive {
        uint256 size;
        mapping(uint256 level => uint256 node) frontier;
        uint256[64] roots;
        mapping(uint256 root => uint256 lastSize) seen;
    }

    error TreeFull();

    function append(Archive storage self, IPoseidonPair hasher, uint8 depth, uint256 leaf)
        internal
        returns (uint256 root)
    {
        uint256 index = self.size;
        if (index == 1 << depth) revert TreeFull();
        root = leaf;
        // Binary addition completes the trailing occupied subtrees. Only the
        // first vacant level becomes a new frontier entry; higher completed
        // subtrees are read to compute this root, never overwritten.
        uint256 level;
        uint256 occupied = index;
        while (occupied & 1 != 0) {
            root = hasher.poseidon([self.frontier[level], root]);
            occupied >>= 1;
            ++level;
        }
        self.frontier[level] = root;
        while (occupied != 0) {
            occupied >>= 1;
            ++level;
            if (occupied & 1 != 0) root = hasher.poseidon([self.frontier[level], root]);
        }
        uint256 slot = index % HISTORY;
        if (index >= HISTORY) {
            uint256 previous = self.roots[slot];
            if (self.seen[previous] == index + 1 - HISTORY) delete self.seen[previous];
        }
        self.roots[slot] = root;
        self.size = index + 1;
        self.seen[root] = index + 1;
    }

    function current(Archive storage self) internal view returns (uint256) {
        return self.size == 0 ? 0 : self.roots[(self.size - 1) % HISTORY];
    }

    function recent(Archive storage self, uint256 root) internal view returns (bool) {
        return self.seen[root] != 0;
    }
}
