// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { EvolvingSBT } from "../EvolvingSBT.sol";
import { IEvolvingSBT } from "../interfaces/IEvolvingSBT.sol";
import { INamespaceTrees } from "../../spec/v03/IPrivateAdmission.sol";
import { StateTrees } from "./StateTrees.sol";
import { PoseidonBN254 } from "./poseidon/PoseidonBN254.sol";

/// @dev The source shares the original record ABI. Both reverse links are fixed at registration.
interface INamespaceSource is IEvolvingSBT {
    function recordCount(uint256 tokenId, bytes32 namespace) external view returns (uint256);
    function recordAt(uint256 tokenId, bytes32 namespace, uint256 index)
        external
        view
        returns (EvolvingSBT.Record memory, bool);
    function treesOf(bytes32 namespace) external view returns (ZkNamespaceState);
    function revocationsOf(bytes32 namespace) external view returns (address);
}

interface IActivation {
    function activated() external view returns (bool);
}

/// @notice Append-only record archive and current validity tree for exactly one policy.
/// @dev Only the source can sync accepted records and lifecycle. Only its activated registry
///      can add revocation bits. No caller supplies a leaf, root, mask or experience ordinal.
contract ZkNamespaceState is INamespaceTrees {
    using StateTrees for StateTrees.AppendTree;
    using StateTrees for StateTrees.LiveTree;

    INamespaceSource public immutable credential;
    address public immutable registry;
    PoseidonBN254 public immutable hasher;
    bytes32 public immutable namespace;
    bytes32 public immutable policyId;
    uint256 public immutable chainId;
    uint256 public immutable policyTag;

    StateTrees.AppendTree internal _archive;
    StateTrees.LiveTree internal _live;
    mapping(uint256 tokenId => mapping(bytes32 claimId => uint8)) public claimIndexPlusOne;
    mapping(uint256 tokenId => mapping(bytes32 experienceId => uint8)) public experienceOrdinalPlusOne;

    error UnauthorizedWriter();
    error Inactive();
    error InvalidSource();
    error WrongChain();

    constructor(
        INamespaceSource source,
        bytes32 ns,
        bytes32 policy,
        address revocations,
        PoseidonBN254 hashes
    ) {
        if (address(source).code.length == 0 || revocations.code.length == 0) {
            revert InvalidSource();
        }
        credential = source;
        registry = revocations;
        namespace = ns;
        policyId = policy;
        chainId = block.chainid;
        policyTag = uint256(keccak256(abi.encode(block.chainid, source, ns, policy))) >> 8;
        hasher = hashes;
        _archive.initialize(hashes, StateTrees.NODE_A, 21);
        _live.initialize(hashes);
    }

    modifier onlySource() {
        if (msg.sender != address(credential)) revert UnauthorizedWriter();
        if (block.chainid != chainId) revert WrongChain();
        if (!IActivation(registry).activated()) revert Inactive();
        _;
    }

    function archiveHead() external view returns (uint32 seq, uint256 root) {
        return (_archive.seq, _archive.root);
    }

    function archiveRootAt(uint32 seq) external view returns (bool, uint256) {
        return _archive.rootAt(seq);
    }

    function knownArchiveRoot(uint256 root) external view returns (bool) {
        return _archive.known(root);
    }

    function validityHead() external view returns (uint64 seq, uint256 currentValidityRoot) {
        return (_live.seq, _live.root);
    }

    function statusWord(uint256 tokenId) external view returns (uint256) {
        return _live.word[tokenId];
    }

    /// @dev Called after the signed source has updated its canonical history and head.
    function syncRecord(uint256 tokenId) external onlySource {
        uint256 count = credential.recordCount(tokenId, namespace);
        if (count == 0 || count > 32) revert InvalidSource();
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 index = uint8(count - 1);
        (EvolvingSBT.Record memory row, bool current) = credential.recordAt(tokenId, namespace, index);
        if (!current || claimIndexPlusOne[tokenId][row.claimId] != 0) revert InvalidSource();
        uint8 first = experienceOrdinalPlusOne[tokenId][row.experienceId];
        uint8 replaced;
        if (row.replaces == 0) {
            if (first != 0) revert InvalidSource();
            first = index + 1;
            experienceOrdinalPlusOne[tokenId][row.experienceId] = first;
        } else {
            replaced = claimIndexPlusOne[tokenId][row.replaces];
            if (first == 0 || replaced == 0 || replaced > index) revert InvalidSource();
        }
        claimIndexPlusOne[tokenId][row.claimId] = index + 1;
        _archiveRecord(tokenId, index, first - 1, row);
        if (replaced != 0) _write(tokenId, _live.word[tokenId] | (uint256(1) << (65 + replaced - 1)));
    }

    function _archiveRecord(uint256 tokenId, uint8 i, uint8 e, EvolvingSBT.Record memory row) private {
        uint256 content = uint256(row.contentHash);
        uint256 leaf = hasher.hash9(
            [
                StateTrees.RECORD,
                policyTag,
                tokenId,
                uint256(uint160(row.subject)),
                uint256(i),
                uint256(e),
                uint256(row.validUntil),
                content >> 128,
                content & type(uint128).max
            ]
        );
        (uint32 index, uint32 seq, uint256 root) = _archive.append(hasher, leaf);
        emit RecordArchived(
            policyTag, index, tokenId, row.subject, i, e, row.validUntil, row.contentHash, seq, root
        );
    }

    function syncLifecycle(uint256 tokenId) external onlySource {
        IEvolvingSBT.StateHead memory head = credential.stateOf(tokenId, namespace);
        if (head.revision == 0 || head.policyId != policyId) revert InvalidSource();
        uint256 word = (_live.word[tokenId] >> 65) << 65;
        word |= uint256(head.validUntil) << 1;
        if (head.status == IEvolvingSBT.NamespaceStatus.Active) word |= 1;
        _write(tokenId, word);
    }

    function syncBurn(uint256 tokenId) external onlySource {
        _write(tokenId, _live.word[tokenId] & ~uint256(1));
    }

    /// @dev The registry first validates the expected ID against recordAt, including old versions.
    function syncRevocation(uint256 tokenId, bool wholeExperience, bytes32 id) external {
        if (msg.sender != registry) revert UnauthorizedWriter();
        if (block.chainid != chainId) revert WrongChain();
        if (!IActivation(registry).activated()) revert Inactive();
        uint8 pos = wholeExperience ? experienceOrdinalPlusOne[tokenId][id] : claimIndexPlusOne[tokenId][id];
        if (pos == 0) revert InvalidSource();
        uint256 offset = wholeExperience ? 129 : 97;
        _write(tokenId, _live.word[tokenId] | (uint256(1) << (offset + pos - 1)));
    }

    function _write(uint256 tokenId, uint256 word) private {
        if (_live.update(hasher, tokenId, word)) {
            emit ValidityUpdated(policyTag, tokenId, word, _live.seq, _live.root);
        }
    }
}
