// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Vm } from "forge-std/Vm.sol";
import { V03Fixture } from "./helpers/V03Fixture.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import { EvolvingSBT } from "../../src/EvolvingSBT.sol";
import { EvolvingSBTV03 } from "../../src/v03/EvolvingSBTV03.sol";
import { StateTrees } from "../../src/v03/StateTrees.sol";
import { ZkNamespaceState } from "../../src/v03/ZkNamespaceState.sol";
import { NamespaceFactory } from "../../src/v03/NamespaceFactory.sol";
import {
    ContributionRevocationRegistryV03 as Registry
} from "../../src/v03/ContributionRevocationRegistryV03.sol";
import { INamespaceTrees } from "../../spec/v03/IPrivateAdmission.sol";

/// @dev Test-only sparse prefix. Mint and every subsequent write use the unmodified implementation.
contract LastTokenFixture is EvolvingSBTV03 {
    constructor(address admin, NamespaceFactory f) EvolvingSBTV03(admin, f) {
        _nextTokenId = 65536;
    }
}

contract CapacityTest is V03Fixture {
    function testX04_01_FourthSpaceThenRejectFifth() public {
        for (uint256 i = 1; i <= 3; ++i) {
            bytes32 ns = bytes32(i);
            ZkNamespaceState av = _register(ns);
            assertEq(source.namespaces(i), ns);
            assertEq(address(av.credential()), address(source));
            assertEq(av.namespace(), ns);
        }
        bytes32 last = bytes32(uint256(4));
        vm.expectRevert(EvolvingSBTV03.NamespaceLimit.selector);
        sbt.registerNamespace(last, issuer, controller, "");
        assertEq(address(source.treesOf(last)), address(0));
        assertEq(source.revocationsOf(last), address(0));
        _initialize(token, bytes32(uint256(3)), 0);
        _appendTo(token, bytes32(uint256(3)), 1);
    }

    function _fill() internal returns (EvolvingSBT.Record memory last) {
        for (uint256 i = 1; i <= 32; ++i) {
            last = _append(i);
        }
        assertEq(sbt.recordCount(token, NS), 32);
        assertEq(sbt.stateOf(token, NS).revision, 33);
        assertEq(trees.claimIndexPlusOne(token, last.claimId), 32);
        assertEq(trees.experienceOrdinalPlusOne(token, last.experienceId), 32);
    }

    function _attempt33(EvolvingSBT.Evidence memory ev) internal {
        // No valid successor exists at capacity. Use a correctly signed request pointing at
        // the current state and ensure the capacity guard wins before next-root validation.
        IEvolvingSBT.StateHead memory h = sbt.stateOf(token, NS);
        (, IEvolvingSBT.PolicyStatus memory live) = sbt.policyOf(NS, h.policyId);
        bytes memory data = abi.encode(ev);
        IEvolvingSBT.Transition memory t = IEvolvingSBT.Transition(
            token,
            NS,
            h.revision,
            sbt.hashState(h),
            live.epoch,
            live.epoch,
            IEvolvingSBT.StateUpdate(h.stateRoot, h.policyId, h.status, h.validUntil),
            keccak256(data),
            uint64(block.timestamp + 1 hours)
        );
        bytes memory auth =
            abi.encode(EvolvingSBT.Authorization(_sig(ISSUER_KEY, sbt.transitionDigest(t)), ""));
        vm.expectRevert(EvolvingSBT.RecordLimitReached.selector);
        vm.prank(holder);
        sbt.applyTransition(t, data, auth);
    }

    function testX04_02_03_RejectAppendAndCorrectAt33WithoutMutation() public {
        EvolvingSBT.Record memory last = _fill();
        bytes32 beforeState = _snapshot();
        EvolvingSBT.Evidence memory ev = EvolvingSBT.Evidence(EvolvingSBT.Operation.Append, _record(33));
        vm.expectRevert(EvolvingSBT.RecordLimitReached.selector);
        sbt.previewTransition(token, NS, ev, IEvolvingSBT.NamespaceStatus.Active, 0);
        _attempt33(ev);
        assertEq(_snapshot(), beforeState);
        ev.operation = EvolvingSBT.Operation.Correct;
        ev.record.replaces = last.claimId;
        ev.record.experienceId = last.experienceId;
        vm.expectRevert(EvolvingSBT.RecordLimitReached.selector);
        sbt.previewTransition(token, NS, ev, IEvolvingSBT.NamespaceStatus.Active, 0);
        _attempt33(ev);
        assertEq(_snapshot(), beforeState);
        assertEq(trees.claimIndexPlusOne(token, ev.record.claimId), 0);
        (, bool current) = sbt.recordAt(token, NS, 31);
        assertTrue(current);
    }

    function testX04_05_LastTokenMapsToLastLiveSlotNoReuseAfterBurn() public {
        source =
            EvolvingSBTV03(deployCode("Capacity.t.sol:LastTokenFixture", abi.encode(address(this), factory)));
        sbt = EvolvingSBT(address(source));
        trees = _register(NS);
        vm.prank(holder);
        token = sbt.mint();
        assertEq(token, 65536);
        _initialize(token, NS, 0);
        _appendTo(token, NS, 1);
        assertEq(trees.statusWord(65536), 1);
        assertEq(trees.statusWord(1), 0);
        bytes32 digest = _treeDigest(trees, token);
        vm.expectRevert(StateTrees.TokenCapacity.selector);
        vm.prank(holder);
        sbt.mint();
        assertEq(_treeDigest(trees, token), digest);
        vm.prank(holder);
        sbt.burn(token);
        assertEq(trees.statusWord(token), 0);
        vm.expectRevert(StateTrees.TokenCapacity.selector);
        vm.prank(holder);
        sbt.mint();
        assertEq(sbt.balanceOf(holder), 0);
    }

    function testX04_07_BurnFourFullSpacesInOrderWithoutErasingHistoryOrBinding() public {
        bindings = _bindingRegistry();
        _bind(bindings, holder, 123);
        (uint32 h0, uint256 hr) = bindings.holderHead();
        ZkNamespaceState[4] memory managers;
        uint256[4] memory words;
        uint256[4] memory roots;
        managers[0] = trees;
        for (uint256 i; i < 4; ++i) {
            bytes32 ns = i == 0 ? NS : bytes32(i);
            if (i > 0) {
                managers[i] = _register(ns);
                _initialize(token, ns, 1_900_000_000);
            }
            for (uint256 j = 1; j <= 32; ++j) {
                _appendTo(token, ns, j);
            }
            Registry r = Registry(source.revocationsOf(ns));
            EvolvingSBT.Record memory last = _record(32);
            vm.prank(issuer);
            r.revoke(token, 31, Registry.Target.Experience, last.experienceId);
            assertEq(sbt.recordCount(token, ns), 32);
            words[i] = managers[i].statusWord(token);
            assertEq(words[i], 1 | (uint256(1) << 160) | (i == 0 ? 0 : uint256(1_900_000_000) << 1));
            (, roots[i]) = managers[i].archiveHead();
            vm.prank(controller);
            sbt.setPolicyControls(ns, false, false);
        }
        vm.recordLogs();
        vm.prank(holder);
        sbt.burn(token);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 5);
        for (uint256 i; i < 4; ++i) {
            assertEq(logs[i].emitter, address(managers[i]));
            assertEq(logs[i].topics[0], INamespaceTrees.ValidityUpdated.selector);
            assertEq(managers[i].statusWord(token), words[i] - 1);
            (uint32 n, uint256 a) = managers[i].archiveHead();
            assertEq(n, 32);
            assertEq(a, roots[i]);
            (uint64 v,) = managers[i].validityHead();
            assertEq(v, 3);
        }
        assertEq(logs[4].emitter, address(source));
        assertEq(sbt.balanceOf(holder), 0);
        vm.prank(holder);
        assertEq(sbt.mint(), token + 1);
        (uint32 h1, uint256 afterH) = bindings.holderHead();
        assertEq(h1, h0);
        assertEq(afterH, hr);
        (bool bound, uint256 c) = bindings.commitmentOf(holder);
        assertTrue(bound);
        assertEq(c, 123);
    }

    function testX04_08_FromIdenticalFullStateCorrectionsToValidityRemainAvailable() public {
        EvolvingSBT.Record memory last = _fill();
        bytes32 full = _snapshot();
        uint256 base = vm.snapshotState();
        vm.prank(issuer);
        revocations.revoke(token, 31, Registry.Target.Claim, last.claimId);
        assertEq(trees.statusWord(token), 1 | uint256(1) << 128);
        assertEq(sbt.stateOf(token, NS).revision, 33);
        assertTrue(vm.revertToState(base));
        assertEq(_snapshot(), full);
        EvolvingSBT.Record memory empty;
        _transition(EvolvingSBT.Operation.Suspend, empty, IEvolvingSBT.NamespaceStatus.Suspended, 0);
        assertEq(trees.statusWord(token), 0);
        assertEq(sbt.stateOf(token, NS).revision, 34);
        assertTrue(vm.revertToState(base));
        assertEq(_snapshot(), full);
        _transition(EvolvingSBT.Operation.Revoke, empty, IEvolvingSBT.NamespaceStatus.Revoked, 0);
        assertEq(trees.statusWord(token), 0);
        assertEq(sbt.stateOf(token, NS).revision, 34);
        vm.expectRevert(EvolvingSBT.NamespaceTerminated.selector);
        sbt.previewTransition(
            token,
            NS,
            EvolvingSBT.Evidence(EvolvingSBT.Operation.Resume, empty),
            IEvolvingSBT.NamespaceStatus.Active,
            0
        );
        assertTrue(vm.revertToState(base));
        assertEq(_snapshot(), full);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, false);
        assertFalse(sbt.isUsable(token, NS));
        assertEq(_snapshot(), full);
    }
}
