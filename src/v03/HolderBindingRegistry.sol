// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { IHolderTree, IHolderBindVerifier, Proof } from "../../spec/v03/IPrivateAdmission.sol";
import { StateTrees } from "./StateTrees.sol";
import { PoseidonBN254 } from "./poseidon/PoseidonBN254.sol";

/// @notice One immutable account binding. Credential expiry, replacement and burn never reset it.
/// @dev The deployment must pin a separately authenticated, non-proxy HolderBind verifier.
///      Supplying two zeroes creates a permanently disabled instance. No bypass or upgrade entry point.
contract HolderBindingRegistry is IHolderTree {
    using StateTrees for StateTrees.AppendTree;

    uint256 internal constant FP =
        21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 public immutable chainId;
    PoseidonBN254 public immutable hasher;
    IHolderBindVerifier public immutable verifier;
    bytes32 public immutable verifierCodeHash;
    StateTrees.AppendTree internal _holders;
    mapping(address => uint256) private _commitmentPlusOne;

    error AlreadyBound();
    error InvalidConfiguration();
    error InvalidField();
    error InvalidProof();

    constructor(PoseidonBN254 hashes, IHolderBindVerifier bindVerifier, bytes32 trustedRuntimeHash) {
        StateTrees.checkHasher(hashes);
        address target = address(bindVerifier);
        if (target == address(0)) {
            if (trustedRuntimeHash != 0) revert InvalidConfiguration();
        } else if (target.code.length == 0 || target.codehash != trustedRuntimeHash) {
            revert InvalidConfiguration();
        }
        chainId = block.chainid;
        hasher = hashes;
        verifier = bindVerifier;
        verifierCodeHash = trustedRuntimeHash;
        _holders.initialize(hashes, StateTrees.NODE_H, 16);
    }

    function commitmentOf(address holder) external view returns (bool bound, uint256 commitment) {
        uint256 value = _commitmentPlusOne[holder];
        return value == 0 ? (false, uint256(0)) : (true, value - 1);
    }

    function holderHead() external view returns (uint32 seq, uint256 root) {
        return (_holders.seq, _holders.root);
    }

    function holderRootAt(uint32 seq) external view returns (bool, uint256) {
        return _holders.rootAt(seq);
    }

    function knownHolderRoot(uint256 root) external view returns (bool) {
        return _holders.known(root);
    }

    function bind(uint256 commitment, Proof calldata proof) external {
        address target = address(verifier);
        if (
            block.chainid != chainId || msg.sender == address(0) || target.code.length == 0
                || target.codehash != verifierCodeHash
        ) revert InvalidConfiguration();
        if (_commitmentPlusOne[msg.sender] != 0) revert AlreadyBound();
        if (_holders.seq >= StateTrees.TOKEN_CAPACITY) revert StateTrees.HolderCapacity();
        _verify(commitment, proof);
        uint256 leaf = hasher.hash3([StateTrees.HOLDER, uint256(uint160(msg.sender)), commitment]);
        _commitmentPlusOne[msg.sender] = commitment + 1;
        (uint32 index, uint32 seq, uint256 root) = _holders.append(hasher, leaf);
        emit HolderBound(index, msg.sender, commitment, seq, root);
    }

    function _verify(uint256 commitment, Proof calldata proof) private view {
        if (commitment >= StateTrees.FR) revert InvalidField();
        for (uint256 i; i < 2; ++i) {
            if (proof.a[i] >= FP || proof.c[i] >= FP || proof.b[i][0] >= FP || proof.b[i][1] >= FP) {
                revert InvalidField();
            }
        }
        if (
            proof.a[0] | proof.a[1] == 0 || proof.c[0] | proof.c[1] == 0
                || proof.b[0][0] | proof.b[0][1] | proof.b[1][0] | proof.b[1][1] == 0
        ) revert InvalidProof();
        uint256 context = uint256(keccak256(abi.encode(block.chainid, address(this), msg.sender))) >> 8;
        bytes memory args = abi.encodeCall(
            IHolderBindVerifier.verifyProof, (proof.a, proof.b, proof.c, [commitment, context])
        );
        address target = address(verifier);
        bool valid;
        // Copy at most one word and reject every response other than exactly ABI true.
        assembly ("memory-safe") {
            let ok := staticcall(gas(), target, add(args, 32), mload(args), 0, 32)
            valid := and(ok, and(eq(returndatasize(), 32), eq(mload(0), 1)))
        }
        if (!valid) revert InvalidProof();
    }
}
