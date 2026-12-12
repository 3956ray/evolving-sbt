// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { EIP712 } from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import { SignatureChecker } from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

interface IAdmissionHolderRoots {
    function isRecentRoot(uint256 root) external view returns (bool);
}

interface IAdmissionState {
    function usesEnabled() external view returns (bool);
    function policyTag() external view returns (uint256);
    function currentValidityRoot() external view returns (uint256);
    function isRecentRecordRoot(uint256 root) external view returns (bool);
}

interface IAdmissionVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata signals
    ) external view returns (bool);
}

/// @notice One entitlement ledger shared by every entrance for this event and benefit.
contract PrivateContributionAdmission is EIP712 {
    struct Session {
        bytes32 entranceId;
        address relayer;
        bytes32 nonce;
        uint64 deadline;
    }

    bytes32 private constant SESSION_TYPEHASH = keccak256(
        "Session(bytes32 eventId,bytes32 benefitId,bytes32 entranceId,address relayer,bytes32 nonce,uint64 deadline)"
    );
    IAdmissionHolderRoots public immutable holderRegistry;
    IAdmissionState public immutable state;
    IAdmissionVerifier public immutable verifier;
    bytes32 public immutable eventId;
    bytes32 public immutable benefitId;
    uint256 public immutable threshold;
    address public immutable gateSigner;
    uint256 public immutable scope;
    mapping(bytes32 => bool) public usedNonce;
    mapping(uint256 => bool) public nullifierUsed;

    event PrivateAdmitted(
        bytes32 indexed entranceId, bytes32 indexed sessionDigest, uint256 indexed nullifier
    );

    error InvalidConfiguration();
    error UsesDisabled();
    error SessionExpired();
    error InvalidRelayer();
    error NonceUsed();
    error AlreadyConsumed();
    error InvalidGateSignature();
    error ContextMismatch();
    error StaleValidityRoot();
    error InvalidArchiveRoot();
    error InvalidProof();

    constructor(
        IAdmissionHolderRoots holders,
        IAdmissionState state_,
        IAdmissionVerifier verifier_,
        bytes32 eventId_,
        bytes32 benefitId_,
        uint256 threshold_,
        address gateSigner_
    ) EIP712("PrivateContributionAdmission", "1") {
        if (
            address(holders).code.length == 0 || address(state_).code.length == 0
                || address(verifier_).code.length == 0 || gateSigner_ == address(0) || threshold_ == 0
                || threshold_ > 2
        ) revert InvalidConfiguration();
        holderRegistry = holders;
        state = state_;
        verifier = verifier_;
        eventId = eventId_;
        benefitId = benefitId_;
        threshold = threshold_;
        gateSigner = gateSigner_;
        scope = uint256(keccak256(abi.encode(block.chainid, address(this), eventId_, benefitId_))) >> 8;
    }

    function sessionDigest(Session calldata s) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(SESSION_TYPEHASH, eventId, benefitId, s.entranceId, s.relayer, s.nonce, s.deadline)
            )
        );
    }

    function challengeOf(Session calldata s) external view returns (uint256) {
        return _challenge(sessionDigest(s), s.relayer);
    }

    function _challenge(bytes32 digest, address relayer) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(digest, relayer))) >> 8;
    }

    /// @dev Signals: holder root, record root, validity root, policy, scope, nullifier, threshold, deadline, challenge.
    function redeemPrivate(
        Session calldata s,
        bytes calldata signature,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata signals
    ) external {
        if (block.timestamp > s.deadline) revert SessionExpired();
        if (msg.sender != s.relayer) revert InvalidRelayer();
        if (usedNonce[s.nonce]) revert NonceUsed();
        uint256 nullifier = signals[5];
        if (nullifierUsed[nullifier]) revert AlreadyConsumed();
        bytes32 digest = sessionDigest(s);
        if (!SignatureChecker.isValidSignatureNow(gateSigner, digest, signature)) {
            revert InvalidGateSignature();
        }
        if (!state.usesEnabled()) revert UsesDisabled();
        if (signals[2] != state.currentValidityRoot()) revert StaleValidityRoot();
        if (!holderRegistry.isRecentRoot(signals[0]) || !state.isRecentRecordRoot(signals[1])) {
            revert InvalidArchiveRoot();
        }
        if (
            signals[3] != state.policyTag() || signals[4] != scope || signals[6] != threshold
                || signals[7] != s.deadline || signals[8] != _challenge(digest, s.relayer)
        ) revert ContextMismatch();
        if (!verifier.verifyProof(a, b, c, signals)) revert InvalidProof();
        usedNonce[s.nonce] = true;
        nullifierUsed[nullifier] = true;
        emit PrivateAdmitted(s.entranceId, digest, nullifier);
    }
}
