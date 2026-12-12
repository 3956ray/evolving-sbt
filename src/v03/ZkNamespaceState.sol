// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { IEvolvingSBT } from "../interfaces/IEvolvingSBT.sol";
import { EvolvingSBT } from "../EvolvingSBT.sol";
import { ContributionRevocationRegistry } from "../ContributionRevocationRegistry.sol";
import { PrivacyRevocationRegistry, IRevocationObserver } from "./PrivacyRevocationRegistry.sol";
import { IPoseidonPair, IPoseidonTriple, IPoseidonFive, TreeState } from "./TreeState.sol";

import { IERC165 } from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import { IAdmissionState, IAdmissionStateReader } from "./IAdmissionState.sol";

interface IPrivatePolicyControl {
    function privateUsesEnabled(bytes32 namespace) external view returns (bool);
    function subscribePolicyUses(bytes32 namespace) external returns (bool);
}

/// @dev Deployed code contains STOP followed by the 16 immutable sibling defaults.
/// A single EXTCODECOPY reads the table, without sixteen cold storage reads per update.
contract ValidityTreeDefaults {
    constructor(uint256[16] memory defaults) {
        bytes memory code = abi.encodePacked(bytes1(0), defaults);
        assembly ("memory-safe") {
            return(add(code, 32), mload(code))
        }
    }
}

/// @notice Record and validity roots for one immutable signed-growth namespace.
contract ZkNamespaceState is IRevocationObserver, IAdmissionState, IERC165 {
    using TreeState for TreeState.Archive;

    EvolvingSBT public immutable credential;
    bytes32 public immutable namespace;
    IPoseidonPair public immutable pairHasher;
    IPoseidonTriple public immutable tripleHasher;
    IPoseidonFive public immutable recordHasher;
    uint256 public immutable sourceChain;
    bytes32 public policyId;
    // The canonical policy tag is a 248-bit digest. Its unused high bits hold
    // the source configuration, so redemption reads the tag and controls together.
    uint256 private constant TAG_MASK = type(uint248).max;
    uint256 private constant NARROW_READ = 1 << 248;
    uint256 private constant SUBSCRIBED = 1 << 249;
    uint256 private constant POLICY_ENABLED = 1 << 250;
    uint256 private constant REGISTRY_ACTIVE = 1 << 251;
    uint256 private _policyState;
    PrivacyRevocationRegistry public registry;

    TreeState.Archive private _records;
    address private immutable _emptyNodes;
    mapping(uint256 heapIndex => uint256 encodedNode) private _nodes;
    uint256 public currentValidityRoot;
    mapping(uint256 tokenId => uint256 word) public statusWord;
    mapping(uint256 tokenId => uint8[32] ordinalsPlusOne) private _correctedOrdinals;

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
        uint256[16] memory defaults;
        uint256 root;
        for (uint256 i; i < defaults.length; ++i) {
            defaults[i] = root;
            root = h2.poseidon([root, root]);
        }
        _emptyNodes = address(new ValidityTreeDefaults(defaults));
        currentValidityRoot = root;
    }

    modifier onlyCredential() {
        if (msg.sender != address(credential)) revert UnauthorizedSource();
        _;
    }

    /// @dev Called during namespace registration, before any transitions are possible.
    function bindPolicy(bytes32 policy, address issuer, address controller) external onlyCredential {
        if (address(registry) != address(0)) revert InvalidConfiguration();
        policyId = policy;
        uint256 config = uint256(keccak256(abi.encode(sourceChain, credential, namespace, policy))) >> 8;
        // Older sources lack the atomic subscription hook; read their controls live.
        IPrivatePolicyControl source = IPrivatePolicyControl(address(credential));
        try source.subscribePolicyUses(namespace) returns (bool enabled) {
            config |= SUBSCRIBED;
            if (enabled) config |= POLICY_ENABLED;
        } catch {
            try source.privateUsesEnabled(namespace) returns (bool) {
                config |= NARROW_READ;
            } catch { }
        }
        _policyState = config;
        registry = new PrivacyRevocationRegistry(credential, namespace, policy, issuer, controller, this);
    }

    function policyTag() public view returns (uint256) {
        return _policyState & TAG_MASK;
    }

    function usesEnabled() public view returns (bool) {
        return _usesEnabled(_policyState);
    }

    function _usesEnabled(uint256 config) private view returns (bool) {
        if (block.chainid != sourceChain || config & REGISTRY_ACTIVE == 0) return false;
        if (config & SUBSCRIBED != 0) return config & POLICY_ENABLED != 0;
        if (config & NARROW_READ != 0) {
            return IPrivatePolicyControl(address(credential)).privateUsesEnabled(namespace);
        }
        (, IEvolvingSBT.PolicyStatus memory live) = credential.policyOf(namespace, policyId);
        return live.usesEnabled;
    }

    function onRegistryActivation() external {
        if (msg.sender != address(registry)) revert UnauthorizedSource();
        _policyState |= REGISTRY_ACTIVE;
    }

    function onPolicyUsesChanged(bool enabled) external onlyCredential {
        if (enabled) _policyState |= POLICY_ENABLED;
        else _policyState &= ~POLICY_ENABLED;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IERC165).interfaceId || id == type(IAdmissionStateReader).interfaceId;
    }

    function validateAdmissionRoots(uint256 recordRoot, uint256 validityRoot)
        external
        view
        returns (uint256)
    {
        uint256 config = _policyState;
        if (!_usesEnabled(config)) revert UsesDisabled();
        if (validityRoot != currentValidityRoot) revert StaleValidityRoot();
        if (!_records.recent(recordRoot)) revert InvalidArchiveRoot();
        return config & TAG_MASK;
    }

    /// @dev The source supplies the accepted history slots, not a caller-selected archive leaf.
    function onRecord(
        uint256 tokenId,
        EvolvingSBT.Record calldata record,
        uint8 index,
        bool correcting,
        uint8 replaced
    ) external onlyCredential {
        uint8 ordinal = index;
        if (correcting) {
            ordinal = _ordinal(tokenId, replaced);
            _correctedOrdinals[tokenId][index] = ordinal + 1;
        }
        uint256 meta = uint256(index) | (uint256(ordinal) << 5) | (uint256(record.validUntil) << 10);
        uint256 leaf =
            recordHasher.poseidon([uint256(3), policyTag(), tokenId, uint160(record.subject), meta]);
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
            : 129 + uint256(_ordinal(tokenId, recordIndex));
        _writeWord(tokenId, statusWord[tokenId] | (uint256(1) << bit));
    }

    /// @dev Fresh experiences use their history index. Only corrections need a stored ordinal.
    function _ordinal(uint256 tokenId, uint256 index) private view returns (uint8) {
        uint8 stored = _correctedOrdinals[tokenId][index];
        // The array bounds check above guarantees index < 32.
        return stored == 0 ? uint8(index) : stored - 1;
    }

    function _writeWord(uint256 tokenId, uint256 word) private {
        if (statusWord[tokenId] == word) return;
        statusWord[tokenId] = word;
        uint256 leaf = word == 0 ? 0 : tripleHasher.poseidon([uint256(4), tokenId, word]);
        uint256[16] memory defaults;
        address table = _emptyNodes;
        assembly ("memory-safe") {
            extcodecopy(table, defaults, 1, 512)
        }
        uint256 node = leaf;
        uint256 index = (1 << 16) + tokenId - 1;
        for (uint256 level; level < 16; ++level) {
            // Offset by one so a genuine zero node is distinguishable from absent storage.
            if (node == defaults[level]) delete _nodes[index];
            else _nodes[index] = node + 1;
            uint256 sibling = _nodes[index ^ 1];
            sibling = sibling == 0 ? defaults[level] : sibling - 1;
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
