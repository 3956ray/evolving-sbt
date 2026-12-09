// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { ContributionAdmission } from "../ContributionAdmission.sol";

interface IPoseidon2 {
    function poseidon(uint256[2] calldata values) external pure returns (uint256);
}

interface IPresentationVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[3] calldata signals
    ) external view returns (bool);
}

/// @notice Bounded reviewer fixture: tokens 1 and 2, first three record positions, two distinct contributions.
contract LocalPresentation {
    uint256 private constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    ContributionAdmission public immutable policy;
    IPoseidon2 public immutable hasher;
    IPresentationVerifier public immutable verifier;
    address public immutable reviewer;

    struct Binding {
        address holder;
        uint256 commitment;
    }

    mapping(uint256 => Binding) public bindings;
    mapping(uint256 => bool) public accepted;
    error InvalidBinding();
    error InvalidRequest();
    error StaleRoot();
    error InvalidProof();
    event Verified(uint256 indexed challenge);

    constructor(ContributionAdmission policy_, IPoseidon2 hasher_, IPresentationVerifier verifier_) {
        require(policy_.threshold() == 2);
        policy = policy_;
        hasher = hasher_;
        verifier = verifier_;
        reviewer = msg.sender;
    }

    function bind(uint256 token, uint256 commitment) external {
        if (
            token == 0 || token > 2 || commitment == 0 || commitment >= FIELD
                || bindings[token].holder != address(0) || policy.credential().ownerOf(token) != msg.sender
        ) revert InvalidBinding();
        bindings[token] = Binding(msg.sender, commitment);
    }

    function _candidate(uint256 token) private view returns (uint256 mask, uint256 leaf) {
        Binding memory binding = bindings[token];
        if (binding.holder != address(0)) {
            uint256[] memory pair = new uint256[](2);
            uint256 bit = 1;
            for (uint256 i; i < 2; ++i) {
                pair[0] = i;
                for (uint256 j = i + 1; j < 3; ++j) {
                    pair[1] = j;
                    if (policy.eligible(token, pair)) mask |= bit;
                    bit <<= 1;
                }
            }
        }
        uint256 identity = hasher.poseidon([uint256(uint160(binding.holder)), binding.commitment]);
        leaf = hasher.poseidon([identity, mask]);
    }

    // Same read for every presenter. Neither a prover nor an indexer supplies the accepted root.
    function snapshot()
        public
        view
        returns (uint256[2] memory masks, uint256[2] memory leaves, uint256 root)
    {
        (masks[0], leaves[0]) = _candidate(1);
        (masks[1], leaves[1]) = _candidate(2);
        root = hasher.poseidon(leaves);
    }

    function challengeOf(bytes32 nonce, uint64 deadline) public view returns (uint256) {
        return uint256(
            keccak256(abi.encode(block.chainid, address(this), reviewer, address(policy), nonce, deadline))
        ) >> 8;
    }

    function present(
        bytes32 nonce,
        uint64 deadline,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[3] calldata signals
    ) external {
        uint256 challenge = challengeOf(nonce, deadline);
        if (
            msg.sender != reviewer || block.timestamp > deadline || challenge != signals[1]
                || accepted[challenge]
        ) {
            revert InvalidRequest();
        }
        (,, uint256 current) = snapshot();
        if (signals[0] != current) revert StaleRoot();
        if (!verifier.verifyProof(a, b, c, signals)) revert InvalidProof();
        accepted[challenge] = true;
        emit Verified(challenge);
    }
}
