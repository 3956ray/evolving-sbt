// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { V02Fixture } from "../helpers/V02Fixture.sol";
import { V03Fixture } from "./helpers/V03Fixture.sol";
import { EvolvingSBT } from "../../src/EvolvingSBT.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import { IERC5192 } from "../../src/interfaces/IERC5192.sol";
import { ContributionRevocationRegistry as Registry } from "../../src/ContributionRevocationRegistry.sol";

/// @dev Run identical calldata against both deployments, including legacy compact reads.
abstract contract CompatibilityCases is V03Fixture {
    function testCoreAndReadExtensions() public view {
        assertEq(type(IEvolvingSBT).interfaceId, bytes4(0x86ebb4d4));
        assertTrue(sbt.supportsInterface(0x86ebb4d4));
        assertTrue(sbt.supportsInterface(type(IERC5192).interfaceId));
        assertTrue(sbt.supportsInterface(sbt.admissionRecords.selector));
        assertTrue(sbt.supportsInterface(0x80ac58cd));
        assertFalse(sbt.supportsInterface(0xffffffff));
        assertEq(sbt.ownerOf(token), holder);
        assertTrue(sbt.locked(token));
        assertEq(sbt.MAX_RECORDS(), 32);
        (IEvolvingSBT.PolicyDefinition memory def, IEvolvingSBT.PolicyStatus memory live) =
            sbt.policyOf(NS, policy);
        assertEq(def.verifier, address(sbt));
        assertEq(def.authorizationHash, keccak256(abi.encode(issuer, controller)));
        assertTrue(live.updatesEnabled && live.usesEnabled);
        assertEq(live.epoch, 1);
        assertEq(address(registry.credential()), address(sbt));
        assertTrue(registry.activated());
        assertEq(registry.policyId(), policy);
    }

    function testLifecycleHistoryAndIndependentStatus() public {
        IEvolvingSBT.StateHead memory h = sbt.stateOf(token, NS);
        assertEq(h.revision, 1);
        assertEq(uint256(h.status), 1);
        EvolvingSBT.Record memory a = _append(1);
        EvolvingSBT.Record memory a2 = _correct(a, 2);
        (, bool oldCurrent) = sbt.recordAt(token, NS, 0);
        (, bool newCurrent) = sbt.recordAt(token, NS, 1);
        assertFalse(oldCurrent);
        assertTrue(newCurrent);
        assertEq(sbt.recordCount(token, NS), 2);
        uint256[] memory selection = new uint256[](1);
        selection[0] = 1;
        (address account, bytes32[2][] memory ids) = sbt.admissionRecords(token, NS, policy, selection, true);
        assertEq(account, holder);
        assertEq(ids[0][0], a2.claimId);
        assertEq(ids[0][1], a.experienceId);
        h = sbt.stateOf(token, NS);
        assertEq(h.revision, 3);
        vm.prank(issuer);
        registry.revoke(token, 0, Registry.Target.Experience, a.experienceId);
        assertTrue(registry.anyRevoked(token, ids));
        assertEq(sbt.hashState(sbt.stateOf(token, NS)), sbt.hashState(h));
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, false);
        assertFalse(sbt.isUsable(token, NS));
        assertEq(sbt.hashState(sbt.stateOf(token, NS)), sbt.hashState(h));
        (, IEvolvingSBT.PolicyStatus memory controls) = sbt.policyOf(NS, policy);
        assertEq(controls.epoch, 2);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, true);
        EvolvingSBT.Record memory none;
        _transition(EvolvingSBT.Operation.Suspend, none, IEvolvingSBT.NamespaceStatus.Suspended, 0);
        assertFalse(sbt.isUsable(token, NS));
        _transition(EvolvingSBT.Operation.Resume, none, IEvolvingSBT.NamespaceStatus.Active, 0);
        assertTrue(sbt.isUsable(token, NS));
        _transition(EvolvingSBT.Operation.Revoke, none, IEvolvingSBT.NamespaceStatus.Revoked, 0);
        assertEq(sbt.stateOf(token, NS).revision, 6);
        assertFalse(sbt.isUsable(token, NS));
        vm.expectRevert(EvolvingSBT.NamespaceTerminated.selector);
        sbt.previewTransition(
            token,
            NS,
            EvolvingSBT.Evidence(EvolvingSBT.Operation.Resume, none),
            IEvolvingSBT.NamespaceStatus.Active,
            0
        );
    }

    function testRolesAndSoulboundSemantics() public {
        vm.expectRevert(EvolvingSBT.NotController.selector);
        vm.prank(issuer);
        sbt.setPolicyControls(NS, false, false);
        vm.expectRevert(Registry.Unauthorized.selector);
        vm.prank(controller);
        registry.setClaimRevoker(holder, true);
        vm.expectRevert(EvolvingSBT.Soulbound.selector);
        vm.prank(holder);
        sbt.transferFrom(holder, issuer, token);
        vm.expectRevert(EvolvingSBT.NotHolder.selector);
        vm.prank(issuer);
        sbt.burn(token);
        vm.prank(holder);
        sbt.burn(token);
        assertFalse(sbt.isUsable(token, NS));
        vm.prank(holder);
        assertEq(sbt.mint(), token + 1);
    }

    function testOnlyIssuerCanSignGrowthAndReplayFails() public {
        IEvolvingSBT.StateHead memory h = sbt.stateOf(token, NS);
        EvolvingSBT.Evidence memory ev = EvolvingSBT.Evidence(EvolvingSBT.Operation.Append, _record(3));
        bytes memory data = abi.encode(ev);
        IEvolvingSBT.Transition memory change = IEvolvingSBT.Transition(
            token,
            NS,
            h.revision,
            sbt.hashState(h),
            1,
            1,
            sbt.previewTransition(token, NS, ev, h.status, 0),
            keccak256(data),
            uint64(block.timestamp + 1 hours)
        );
        bytes32 digest = sbt.transitionDigest(change);
        bytes memory wrong = abi.encode(EvolvingSBT.Authorization(_sig(CONTROLLER_KEY, digest), ""));
        vm.expectRevert(EvolvingSBT.InvalidAuthorization.selector);
        sbt.applyTransition(change, data, wrong);
        assertEq(sbt.recordCount(token, NS), 0);
        bytes memory signed = abi.encode(EvolvingSBT.Authorization(_sig(ISSUER_KEY, digest), ""));
        assertEq(sbt.applyTransition(change, data, signed), 2);
        vm.expectRevert(EvolvingSBT.WrongPredecessor.selector);
        sbt.applyTransition(change, data, signed);
    }
}

contract CompatibilityV02Test is CompatibilityCases {
    function setUp() public override {
        V02Fixture.setUp();
    }
}

contract CompatibilityV03Test is CompatibilityCases { }
