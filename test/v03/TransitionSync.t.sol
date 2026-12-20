// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Vm } from "forge-std/Vm.sol";
import { V03Fixture } from "./helpers/V03Fixture.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import { EvolvingSBT } from "../../src/EvolvingSBT.sol";
import { EvolvingSBTV03 } from "../../src/v03/EvolvingSBTV03.sol";
import { ZkNamespaceState, INamespaceSource } from "../../src/v03/ZkNamespaceState.sol";
import {
    ContributionRevocationRegistryV03 as Registry
} from "../../src/v03/ContributionRevocationRegistryV03.sol";
import { INamespaceTrees } from "../../spec/v03/IPrivateAdmission.sol";

contract ActivationTest is V03Fixture {
    function setUp() public override {
        _deploy();
        vm.prank(holder);
        token = sbt.mint();
    }

    function testRegistrationRequiresExactReverseLinksAndIssuer() public {
        assertEq(address(trees.credential()), address(source));
        assertEq(trees.registry(), address(registry));
        assertEq(trees.namespace(), NS);
        assertEq(trees.policyId(), policy);
        assertEq(trees.policyTag(), uint256(keccak256(abi.encode(block.chainid, source, NS, policy))) >> 8);
        assertEq(address(trees.hasher()), address(hashes));
        vm.expectRevert(Registry.Unauthorized.selector);
        vm.prank(controller);
        revocations.activate();
        vm.expectRevert(Registry.InvalidConfiguration.selector);
        new Registry(INamespaceSource(address(source)), NS, policy, controller, issuer);
        Registry disconnected =
            new Registry(INamespaceSource(address(source)), NS, policy, issuer, controller);
        vm.expectRevert(Registry.InvalidConfiguration.selector);
        vm.prank(issuer);
        disconnected.activate();
        vm.prank(issuer);
        revocations.activate();
        assertEq(address(revocations.trees()), address(trees));
        vm.expectRevert(Registry.AlreadyActivated.selector);
        vm.prank(issuer);
        revocations.activate();
    }

    function testInactiveSourceRejectsAndRelayerNeedsHolderConsent() public {
        EvolvingSBT.Evidence memory init;
        (IEvolvingSBT.Transition memory t, bytes memory data, bytes memory auth) =
            _signed(token, NS, init, IEvolvingSBT.NamespaceStatus.Active, 0);
        bytes32 beforeState = _snapshot();
        vm.expectRevert(ZkNamespaceState.Inactive.selector);
        vm.prank(holder);
        sbt.applyTransition(t, data, auth);
        assertEq(_snapshot(), beforeState);
        vm.expectRevert(EvolvingSBTV03.Inactive.selector);
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, false);
        vm.expectRevert(Registry.Inactive.selector);
        vm.prank(issuer);
        revocations.setClaimRevoker(holder, true);
        vm.expectRevert(Registry.Inactive.selector);
        vm.prank(issuer);
        revocations.revoke(token, 0, Registry.Target.Claim, 0);
        vm.prank(issuer);
        revocations.activate();
        vm.expectRevert(EvolvingSBT.HolderConsentRequired.selector);
        sbt.applyTransition(t, data, auth);
        assertEq(_snapshot(), beforeState);
        EvolvingSBT.Authorization memory sig = abi.decode(auth, (EvolvingSBT.Authorization));
        sig.holderSignature = _sig(HOLDER_KEY, sbt.transitionDigest(t));
        assertEq(sbt.applyTransition(t, data, abi.encode(sig)), 1);
        assertEq(trees.statusWord(token), 1);
    }
}

contract TransitionSyncTest is V03Fixture {
    function testExclusiveWritersAndChain() public {
        bytes32 beforeState = _snapshot();
        vm.expectRevert(ZkNamespaceState.UnauthorizedWriter.selector);
        vm.prank(issuer);
        trees.syncRecord(token);
        vm.expectRevert(ZkNamespaceState.UnauthorizedWriter.selector);
        vm.prank(address(registry));
        trees.syncLifecycle(token);
        vm.expectRevert(ZkNamespaceState.UnauthorizedWriter.selector);
        vm.prank(holder);
        trees.syncBurn(token);
        vm.expectRevert(ZkNamespaceState.UnauthorizedWriter.selector);
        vm.prank(address(source));
        trees.syncRevocation(token, true, 0);
        uint256 orig = block.chainid;
        vm.chainId(orig + 1);
        vm.expectRevert(EvolvingSBTV03.WrongChain.selector);
        vm.prank(holder);
        sbt.burn(token);
        vm.expectRevert(Registry.WrongChain.selector);
        vm.prank(issuer);
        revocations.setClaimRevoker(holder, true);
        vm.chainId(orig);
        assertEq(_snapshot(), beforeState);
    }

    function testCorrectWritesAThenVAndPreservesOrdinal() public {
        (uint64 initSeq, uint256 initRoot) = trees.validityHead();
        assertEq(initSeq, 1);
        _append(10);
        EvolvingSBT.Record memory prior = _append(11);
        (uint64 unchanged, uint256 root) = trees.validityHead();
        assertEq(unchanged, initSeq);
        assertEq(root, initRoot);
        vm.recordLogs();
        EvolvingSBT.Record memory row = _correct(prior, 12);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 3);
        assertEq(logs[0].emitter, address(trees));
        assertEq(logs[0].topics[0], INamespaceTrees.RecordArchived.selector);
        assertEq(logs[0].topics[1], bytes32(trees.policyTag()));
        (uint32 n, uint256 a) = trees.archiveHead();
        assertEq(n, 3);
        assertEq(
            logs[0].data,
            abi.encode(uint32(2), token, holder, uint8(2), uint8(1), row.validUntil, row.contentHash, n, a)
        );
        assertEq(logs[1].emitter, address(trees));
        assertEq(logs[1].topics[0], INamespaceTrees.ValidityUpdated.selector);
        (uint64 m, uint256 v) = trees.validityHead();
        assertEq(m, 2);
        assertNotEq(v, initRoot);
        assertEq(logs[1].data, abi.encode(1 | (uint256(1) << 66), m, v));
        assertEq(logs[2].emitter, address(sbt));
        assertEq(logs[2].topics[0], IEvolvingSBT.StateTransitioned.selector);
        assertEq(trees.claimIndexPlusOne(token, prior.claimId), 2);
        assertEq(trees.claimIndexPlusOne(token, row.claimId), 3);
        assertEq(trees.experienceOrdinalPlusOne(token, row.experienceId), 2);
    }

    function testLateFailureRestoresSignedSourceIndicesAndArchive() public {
        EvolvingSBT.Record memory prior = _append(1);
        EvolvingSBT.Record memory r = _record(2);
        r.replaces = prior.claimId;
        r.experienceId = prior.experienceId;
        (IEvolvingSBT.Transition memory t, bytes memory data, bytes memory auth) = _signed(
            token,
            NS,
            EvolvingSBT.Evidence(EvolvingSBT.Operation.Correct, r),
            IEvolvingSBT.NamespaceStatus.Active,
            0
        );
        bytes32 beforeState = _snapshot();
        _breakLive();
        vm.expectRevert(SyntheticLiveFailure.selector);
        sbt.applyTransition(t, data, auth);
        vm.clearMockedCalls();
        assertEq(_snapshot(), beforeState);
        assertEq(trees.claimIndexPlusOne(token, r.claimId), 0);
        (bool known, uint256 root) = trees.archiveRootAt(2);
        assertFalse(known);
        assertEq(root, 0);
        (, bool active) = sbt.recordAt(token, NS, 0);
        assertTrue(active);
        assertEq(sbt.applyTransition(t, data, auth), 3);
    }

    function testLifecycleExpiryControlsAndZeroWordNoOp() public {
        EvolvingSBT.Record memory none;
        _transition(EvolvingSBT.Operation.Suspend, none, IEvolvingSBT.NamespaceStatus.Suspended, 0);
        assertEq(trees.statusWord(token), 0);
        bytes32 suspended = _treeDigest(trees, token);
        vm.recordLogs();
        _transition(EvolvingSBT.Operation.Revoke, none, IEvolvingSBT.NamespaceStatus.Revoked, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], IEvolvingSBT.StateTransitioned.selector);
        assertEq(_treeDigest(trees, token), suspended);
        vm.prank(holder);
        sbt.burn(token);
        assertEq(_treeDigest(trees, token), suspended);
        vm.prank(holder);
        uint256 next = sbt.mint();
        uint64 end = uint64(block.timestamp + 60);
        _initialize(next, NS, end);
        assertEq(trees.statusWord(next), (uint256(end) << 1) | 1);
        _transitionFor(
            next, EvolvingSBT.Operation.Extend, none, IEvolvingSBT.NamespaceStatus.Active, end + 120
        );
        assertEq(trees.statusWord(next), (uint256(end + 120) << 1) | 1);
        bytes32 afterExtend = _treeDigest(trees, next);
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, false);
        assertEq(_treeDigest(trees, next), afterExtend);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, true);
        vm.warp(end + 121);
        assertFalse(sbt.isUsable(next, NS));
        assertEq(_treeDigest(trees, next), afterExtend);
    }

    function testBurnRevertsEarlierSpacesIfALaterWriteFails() public {
        bytes32 ns = keccak256("later");
        ZkNamespaceState second = _register(ns);
        _initialize(token, ns, 0);
        bytes32 first = _treeDigest(trees, token);
        bytes32 last = _treeDigest(second, token);
        vm.mockCallRevert(
            address(second),
            abi.encodeCall(second.syncBurn, (token)),
            abi.encodeWithSelector(SyntheticLiveFailure.selector)
        );
        vm.expectRevert(SyntheticLiveFailure.selector);
        vm.prank(holder);
        sbt.burn(token);
        assertEq(_treeDigest(trees, token), first);
        assertEq(_treeDigest(second, token), last);
        assertEq(sbt.ownerOf(token), holder);
    }
}
