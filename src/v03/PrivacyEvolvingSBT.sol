// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { EvolvingSBT } from "../EvolvingSBT.sol";
import { ZkNamespaceState } from "./ZkNamespaceState.sol";

/// @notice Each privacy-enabled namespace installs its state observer at registration. It cannot be replaced.
contract PrivacyEvolvingSBT is EvolvingSBT {
    mapping(bytes32 namespace => ZkNamespaceState observer) public privacyState;
    mapping(bytes32 namespace => ZkNamespaceState observer) private _policySubscribers;
    mapping(uint256 tokenId => ZkNamespaceState[] observers) private _initializedObservers;

    error InvalidObserver();
    event PrivacyNamespaceBound(bytes32 indexed namespace, bytes32 indexed policy, address state);

    constructor(address admin) EvolvingSBT(admin) { }

    function registerPrivateNamespace(
        bytes32 ns,
        address issuer,
        address controller,
        string calldata uri,
        ZkNamespaceState state
    ) external onlyOwner returns (bytes32 policy) {
        if (address(state.credential()) != address(this) || state.namespace() != ns) {
            revert InvalidObserver();
        }
        policy = registerNamespace(ns, issuer, controller, uri);
        privacyState[ns] = state;
        state.bindPolicy(policy, issuer, controller);
        emit PrivacyNamespaceBound(ns, policy, address(state));
    }

    /// @notice Current controls for the single immutable registered policy in a namespace.
    /// @dev Avoids returning historical definition metadata on the redemption path.
    function privateUsesEnabled(bytes32 ns) external view returns (bool) {
        return _policy(ns).live.usesEnabled;
    }

    /// @dev Only the immutable bound observer can opt in; earlier observers keep polling.
    function subscribePolicyUses(bytes32 ns) external returns (bool currentUsesEnabled) {
        ZkNamespaceState state = privacyState[ns];
        if (msg.sender != address(state)) revert InvalidObserver();
        _policySubscribers[ns] = state;
        return _policy(ns).live.usesEnabled;
    }

    function _afterUsesChanged(bytes32 ns, bool enabled) internal override {
        ZkNamespaceState observer = _policySubscribers[ns];
        if (address(observer) != address(0)) observer.onPolicyUsesChanged(enabled);
    }

    function _afterTransition(uint256 tokenId, bytes32 ns, Evidence memory evidence, StateHead memory next)
        internal
        override
    {
        ZkNamespaceState state = privacyState[ns];
        if (address(state) == address(0)) return;
        Operation op = evidence.operation;
        if (op == Operation.Append || op == Operation.Correct) {
            Growth storage growth = _growth[tokenId][ns];
            // The base contract enforces MAX_RECORDS = 32 and validates the replaced claim before this hook.
            uint8 index = uint8(growth.records.length - 1);
            uint8 replaced =
                op == Operation.Correct ? uint8(growth.claimIndexPlusOne[evidence.record.replaces] - 1) : 0;
            state.onRecord(tokenId, evidence.record, index, op == Operation.Correct, replaced);
        } else {
            if (op == Operation.Initialize) _initializedObservers[tokenId].push(state);
            state.onLifecycle(tokenId, next.status, next.validUntil);
        }
    }

    function _afterBurn(uint256 tokenId) internal override {
        ZkNamespaceState[] storage observers = _initializedObservers[tokenId];
        for (uint256 i; i < observers.length; ++i) {
            observers[i].onBurn(tokenId);
        }
        delete _initializedObservers[tokenId];
    }
}
