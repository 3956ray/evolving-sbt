// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// M0 interoperability declarations only. This file is outside the ERC core.
struct Proof {
    uint256[2] a;
    uint256[2][2] b;
    uint256[2] c;
}

struct Session {
    bytes32 eventId;
    bytes32 benefitId;
    bytes32 entranceId;
    address relayer;
    bytes16 nonce;
    uint64 deadline;
}

struct Presentation {
    uint256 holderRoot;
    uint256 archiveRoot;
    uint256 validityRoot;
    uint256 nullifier;
    Proof proof;
}

interface IHolderTree {
    event HolderBound(uint32 index, address indexed holder, uint256 commitment, uint32 seq, uint256 newRoot);

    function bind(uint256 commitment, Proof calldata proof) external;
    function commitmentOf(address holder) external view returns (bool bound, uint256 commitment);
    function holderHead() external view returns (uint32 seq, uint256 root);
    function holderRootAt(uint32 seq) external view returns (bool known, uint256 root);
    function knownHolderRoot(uint256 root) external view returns (bool);
}

interface INamespaceTrees {
    event RecordArchived(
        uint256 indexed policyTag,
        uint32 index,
        uint256 tokenId,
        address holder,
        uint8 recordIndex,
        uint8 expOrdinal,
        uint64 recordValidUntil,
        bytes32 contentHash,
        uint32 seq,
        uint256 newRoot
    );

    event ValidityUpdated(
        uint256 indexed policyTag, uint256 indexed tokenId, uint256 statusWord, uint64 seq, uint256 newRoot
    );

    function archiveHead() external view returns (uint32 seq, uint256 root);
    function archiveRootAt(uint32 seq) external view returns (bool known, uint256 root);
    function knownArchiveRoot(uint256 root) external view returns (bool);
    function validityHead() external view returns (uint64 seq, uint256 currentValidityRoot);
}

interface IHolderBindVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[2] calldata publicSignals
    ) external view returns (bool);
}

interface IPrivateAdmissionVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[9] calldata publicSignals
    ) external view returns (bool);
}

interface IPrivateAdmission {
    error InvalidSession();
    error WrongRelayer();
    error InvalidGateSignature();
    error InvalidField();
    error SessionAlreadyUsed();
    error AlreadyConsumed();
    error InvalidConfiguration();
    error UsesDisabled();
    error UnknownHolderRoot();
    error UnknownArchiveRoot();
    error InvalidValidityRoot();
    error InvalidProof();

    event PrivateAdmitted(
        bytes32 indexed entranceId, bytes32 indexed sessionDigest, uint256 indexed nullifier
    );

    function sessionDigest(Session calldata session) external view returns (bytes32);
    function usedSessions(bytes16 nonce) external view returns (bool);
    function consumed(uint256 nullifier) external view returns (bool);
    function redeem(
        Session calldata session,
        bytes calldata gateSignature,
        Presentation calldata presentation
    ) external;
}
