// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { ContributionRevocationRegistry } from "../ContributionRevocationRegistry.sol";
import { EvolvingSBT } from "../EvolvingSBT.sol";

interface IRevocationObserver {
    function onRegistryActivation() external;

    function onRevocation(uint256 tokenId, uint256 recordIndex, ContributionRevocationRegistry.Target kind)
        external;
}

/// @dev All inherited permission, ID resolution and monotonically increasing revocation checks apply.
contract PrivacyRevocationRegistry is ContributionRevocationRegistry {
    IRevocationObserver public immutable observer;

    constructor(
        EvolvingSBT sbt,
        bytes32 ns,
        bytes32 policy,
        address issuer_,
        address controller_,
        IRevocationObserver observer_
    ) ContributionRevocationRegistry(sbt, ns, policy, issuer_, controller_) {
        observer = observer_;
    }

    function _afterActivation() internal override {
        observer.onRegistryActivation();
    }

    function _afterRevocation(uint256 tokenId, uint256 recordIndex, Target kind) internal override {
        observer.onRevocation(tokenId, recordIndex, kind);
    }
}
