// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {
    PrivateContributionAdmission,
    IAdmissionHolderRoots,
    IAdmissionVerifier
} from "../src/v03/PrivateContributionAdmission.sol";
import { IAdmissionState, IAdmissionStateErrors } from "../src/v03/IAdmissionState.sol";
import { V02Fixture } from "./helpers/V02Fixture.sol";
import { EvolvingSBT } from "../src/EvolvingSBT.sol";
import { IEvolvingSBT } from "../src/interfaces/IEvolvingSBT.sol";
import { ContributionRevocationRegistry as Registry } from "../src/ContributionRevocationRegistry.sol";
import { PrivacyEvolvingSBT } from "../src/v03/PrivacyEvolvingSBT.sol";
import { ZkNamespaceState } from "../src/v03/ZkNamespaceState.sol";
import { IPoseidonPair, IPoseidonTriple, IPoseidonFive, TreeState } from "../src/v03/TreeState.sol";

/// @dev A cheap deterministic compressor for testing state transitions and tree shape.
/// The Anvil admission workflow runs the real matching Poseidon instances.
contract FixtureCompressor is IPoseidonPair, IPoseidonTriple, IPoseidonFive {
    function poseidon(uint256[2] calldata inputs) external pure returns (uint256) {
        return uint256(keccak256(abi.encode(inputs))) >> 8;
    }

    function poseidon(uint256[3] calldata inputs) external pure returns (uint256) {
        return uint256(keccak256(abi.encode(inputs))) >> 8;
    }

    function poseidon(uint256[5] calldata inputs) external pure returns (uint256) {
        return uint256(keccak256(abi.encode(inputs))) >> 8;
    }
}

/// @dev Mirrors the public read surface of the original v0.3 observer.
contract LegacyNamespaceReads {
    ZkNamespaceState private immutable source;

    constructor(ZkNamespaceState source_) {
        source = source_;
    }

    function currentValidityRoot() external view returns (uint256) {
        return source.currentValidityRoot();
    }

    function usesEnabled() external view returns (bool) {
        return source.usesEnabled();
    }

    function isRecentRecordRoot(uint256 root) external view returns (bool) {
        return source.isRecentRecordRoot(root);
    }

    function policyTag() external view returns (uint256) {
        return source.policyTag();
    }
}

contract LegacyPolicyReads is EvolvingSBT {
    constructor(address admin) EvolvingSBT(admin) { }

    function bind(ZkNamespaceState observer, bytes32 policy, address issuer, address controller)
        external
        onlyOwner
    {
        observer.bindPolicy(policy, issuer, controller);
    }
}

contract LegacyNarrowPolicyReads is LegacyPolicyReads {
    constructor(address admin) LegacyPolicyReads(admin) { }

    function privateUsesEnabled(bytes32 ns) external view returns (bool) {
        return _policy(ns).live.usesEnabled;
    }
}

/// @dev A previously deployed observer never subscribes to change callbacks.
contract PollingPolicyObserver {
    PrivacyEvolvingSBT public immutable credential;
    bytes32 public immutable namespace;

    constructor(PrivacyEvolvingSBT source, bytes32 ns) {
        credential = source;
        namespace = ns;
    }

    function bindPolicy(bytes32, address, address) external view {
        require(msg.sender == address(credential));
    }
}

contract PrivacyTreeStateTest is V02Fixture {
    using TreeState for TreeState.Archive;

    FixtureCompressor private hash;
    ZkNamespaceState private state;
    TreeState.Archive private tree;

    function setUp() public override {
        hash = new FixtureCompressor();
        holder = vm.addr(HOLDER_KEY);
        issuer = vm.addr(ISSUER_KEY);
        controller = vm.addr(CONTROLLER_KEY);
        PrivacyEvolvingSBT privateSbt = PrivacyEvolvingSBT(
            deployCode("PrivacyEvolvingSBT.sol:PrivacyEvolvingSBT", abi.encode(address(this)))
        );
        sbt = privateSbt;
        state = ZkNamespaceState(
            deployCode("ZkNamespaceState.sol:ZkNamespaceState", abi.encode(sbt, NS, hash, hash, hash))
        );
        policy = privateSbt.registerPrivateNamespace(NS, issuer, controller, "ipfs://private-v03", state);
        registry = state.registry();
        assertFalse(state.usesEnabled());
        vm.prank(issuer);
        registry.activate();
        token = _mintInitialized();
    }

    function testAppendAndCorrectionRetainOrdinalAndSeparateInvalidation() public {
        uint256 initial = state.currentValidityRoot();
        EvolvingSBT.Record memory a = _append(100);
        _append(101);
        uint256 beforeCorrection = state.currentRecordRoot();
        assertEq(state.currentValidityRoot(), initial);
        EvolvingSBT.Record memory corrected = _correct(a, 102);
        uint256 afterCorrection = state.currentRecordRoot();
        assertNotEq(afterCorrection, beforeCorrection);
        assertTrue(state.isRecentRecordRoot(beforeCorrection));
        assertEq(state.statusWord(token), 1 | (uint256(1) << 65));

        vm.prank(issuer);
        registry.revoke(token, 2, Registry.Target.Claim, corrected.claimId);
        uint256 word = 1 | (uint256(1) << 65) | (uint256(1) << 99);
        assertEq(state.statusWord(token), word);
        vm.prank(issuer);
        registry.revoke(token, 2, Registry.Target.Experience, a.experienceId);
        word |= uint256(1) << 129;
        assertEq(state.statusWord(token), word);
        assertEq(state.currentRecordRoot(), afterCorrection);
        _correct(corrected, 103);
        assertEq(state.statusWord(token), word | (uint256(1) << 67));
        assertNotEq(state.currentValidityRoot(), initial);
        assertEq(sbt.recordCount(token, NS), 4);
    }

    function testPolicyControlsAndLifecycle() public {
        uint256 active = state.currentValidityRoot();
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, false);
        assertFalse(state.usesEnabled());
        assertEq(state.currentValidityRoot(), active);
        EvolvingSBT.Record memory empty;
        uint64 expiry = uint64(block.timestamp + 1 hours);
        vm.prank(holder);
        token = sbt.mint();
        _transition(EvolvingSBT.Operation.Initialize, empty, IEvolvingSBT.NamespaceStatus.Active, expiry);
        _transition(EvolvingSBT.Operation.Suspend, empty, IEvolvingSBT.NamespaceStatus.Suspended, expiry);
        assertEq(state.statusWord(token), uint256(expiry) << 1);
        _transition(EvolvingSBT.Operation.Extend, empty, IEvolvingSBT.NamespaceStatus.Suspended, expiry + 10);
        _transition(EvolvingSBT.Operation.Resume, empty, IEvolvingSBT.NamespaceStatus.Active, expiry + 10);
        assertEq(state.statusWord(token), 1 | (uint256(expiry + 10) << 1));
        vm.prank(holder);
        sbt.burn(token);
        assertEq(state.statusWord(token), 0);
        assertEq(state.currentValidityRoot(), active);
    }

    function testFullArchiveAndPausedUpdatesStillAcceptRevocation() public {
        for (uint256 i; i < 32; ++i) {
            _append(i);
        }
        uint256 records = state.currentRecordRoot();
        uint256 validity = state.currentValidityRoot();
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, true);
        EvolvingSBT.Record memory last = _record(31);
        vm.prank(issuer);
        registry.revoke(token, 31, Registry.Target.Experience, last.experienceId);
        assertEq(state.statusWord(token), 1 | (uint256(1) << 160));
        assertEq(state.currentRecordRoot(), records);
        assertNotEq(state.currentValidityRoot(), validity);
        assertTrue(state.usesEnabled());
    }

    function testPackedValidityKeysAndBurnAreTokenScoped() public {
        uint256 root1 = state.currentValidityRoot();
        uint256 second = _mintInitialized();
        uint256 both = state.currentValidityRoot();
        assertNotEq(both, root1);
        vm.prank(holder);
        sbt.burn(second);
        assertEq(state.currentValidityRoot(), root1);
        assertEq(state.statusWord(token), 1);
    }

    function testObserverRequiresCanonicalSourcesAndRegistration() public {
        vm.expectRevert(ZkNamespaceState.UnauthorizedSource.selector);
        state.onBurn(token);
        vm.expectRevert(ZkNamespaceState.UnauthorizedSource.selector);
        state.onRevocation(token, 0, Registry.Target.Claim);
        vm.expectRevert(EvolvingSBT.NamespaceAlreadyRegistered.selector);
        PrivacyEvolvingSBT(address(sbt)).registerPrivateNamespace(NS, issuer, controller, "other", state);
    }

    function testAdmissionReadsUseCurrentPolicyAndValidityWithRecentArchive() public {
        _append(1);
        uint256 recent = state.currentRecordRoot();
        uint256 current = state.currentValidityRoot();
        _append(2);
        assertEq(state.validateAdmissionRoots(recent, current), state.policyTag());
        vm.expectRevert(IAdmissionStateErrors.InvalidArchiveRoot.selector);
        state.validateAdmissionRoots(0, current);
        vm.expectRevert(IAdmissionStateErrors.StaleValidityRoot.selector);
        state.validateAdmissionRoots(recent, 0);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, false);
        vm.expectRevert(IAdmissionStateErrors.UsesDisabled.selector);
        state.validateAdmissionRoots(recent, current);
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, true);
        assertEq(state.validateAdmissionRoots(recent, current), state.policyTag());
    }

    function testOnlyBoundSourcesCanNotifyAndFailedPolicyNotificationRollsBack() public {
        vm.expectRevert(ZkNamespaceState.UnauthorizedSource.selector);
        state.onRegistryActivation();
        vm.expectRevert(ZkNamespaceState.UnauthorizedSource.selector);
        state.onPolicyUsesChanged(false);
        vm.expectRevert(PrivacyEvolvingSBT.InvalidObserver.selector);
        PrivacyEvolvingSBT(address(sbt)).subscribePolicyUses(NS);

        bytes memory error = abi.encodeWithSignature("ObserverFailure()");
        vm.mockCallRevert(address(state), abi.encodeCall(state.onPolicyUsesChanged, (false)), error);
        vm.expectRevert(error);
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, false);
        assertTrue(state.usesEnabled());
        (, IEvolvingSBT.PolicyStatus memory live) = sbt.policyOf(NS, policy);
        assertTrue(live.usesEnabled && live.updatesEnabled);
        assertEq(live.epoch, 1);
    }

    function testActivationNotificationRollsBackAndCannotEnablePausedPolicy() public {
        bytes32 ns = keccak256("another namespace");
        ZkNamespaceState observer = ZkNamespaceState(
            deployCode("ZkNamespaceState.sol:ZkNamespaceState", abi.encode(sbt, ns, hash, hash, hash))
        );
        PrivacyEvolvingSBT(address(sbt)).registerPrivateNamespace(ns, issuer, controller, "second", observer);
        Registry bound = observer.registry();
        vm.prank(controller);
        sbt.setPolicyControls(ns, true, false);
        uint256 expectedTag = uint256(keccak256(abi.encode(block.chainid, sbt, ns, observer.policyId()))) >> 8;
        assertEq(observer.policyTag(), expectedTag);
        bytes memory error = abi.encodeWithSignature("ObserverFailure()");
        vm.mockCallRevert(address(observer), abi.encodeCall(observer.onRegistryActivation, ()), error);
        vm.expectRevert(error);
        vm.prank(issuer);
        bound.activate();
        assertFalse(bound.activated());
        assertFalse(observer.usesEnabled());
        vm.clearMockedCalls();
        vm.prank(issuer);
        bound.activate();
        assertFalse(observer.usesEnabled());
        assertEq(observer.policyTag(), expectedTag);
        vm.prank(controller);
        sbt.setPolicyControls(ns, true, true);
        assertTrue(observer.usesEnabled());
        assertEq(observer.policyTag(), expectedTag);
        vm.chainId(block.chainid + 1);
        assertFalse(observer.usesEnabled());
    }

    function testEarlierObserversCanPollPolicyWithoutSubscribing() public {
        bytes32 ns = keccak256("polling namespace");
        PrivacyEvolvingSBT source = PrivacyEvolvingSBT(address(sbt));
        PollingPolicyObserver old = new PollingPolicyObserver(source, ns);
        source.registerPrivateNamespace(ns, issuer, controller, "legacy", ZkNamespaceState(address(old)));
        vm.prank(controller);
        source.setPolicyControls(ns, false, false);
        assertFalse(source.privateUsesEnabled(ns));
        vm.prank(controller);
        source.setPolicyControls(ns, true, true);
        assertTrue(source.privateUsesEnabled(ns));
    }

    function testAdmissionControlReadIndependentOfSpecificationUriSize() public {
        bytes32 other = keccak256("long policy URI");
        ZkNamespaceState second = ZkNamespaceState(
            deployCode("ZkNamespaceState.sol:ZkNamespaceState", abi.encode(sbt, other, hash, hash, hash))
        );
        PrivacyEvolvingSBT(address(sbt))
            .registerPrivateNamespace(other, issuer, controller, string(new bytes(4096)), second);
        Registry secondRegistry = second.registry();
        vm.prank(issuer);
        secondRegistry.activate();
        // Warm both read paths before comparing. Loading a four-kilobyte definition
        // from storage would still require at least 128 extra warm SLOADs.
        assertTrue(state.usesEnabled());
        assertTrue(second.usesEnabled());
        uint256 start = gasleft();
        bool enabled = state.usesEnabled();
        uint256 small = start - gasleft();
        assertTrue(enabled);
        start = gasleft();
        enabled = second.usesEnabled();
        uint256 large = start - gasleft();
        assertTrue(enabled);
        assertLt(large, small + 1000);
    }

    function testBurnClearsEachInitializedNamespace() public {
        bytes32 other = keccak256("second namespace");
        ZkNamespaceState second = ZkNamespaceState(
            deployCode("ZkNamespaceState.sol:ZkNamespaceState", abi.encode(sbt, other, hash, hash, hash))
        );
        PrivacyEvolvingSBT(address(sbt)).registerPrivateNamespace(other, issuer, controller, "second", second);
        uint256 empty = second.currentValidityRoot();
        IEvolvingSBT.StateHead memory initial = sbt.stateOf(token, other);
        EvolvingSBT.Evidence memory op;
        bytes memory raw = abi.encode(op);
        IEvolvingSBT.Transition memory change = IEvolvingSBT.Transition(
            token,
            other,
            0,
            sbt.hashState(initial),
            0,
            1,
            sbt.previewTransition(token, other, op, IEvolvingSBT.NamespaceStatus.Active, 0),
            keccak256(raw),
            uint64(block.timestamp + 1 hours)
        );
        bytes memory auth =
            abi.encode(EvolvingSBT.Authorization(_sig(CONTROLLER_KEY, sbt.transitionDigest(change)), ""));
        vm.prank(holder);
        sbt.applyTransition(change, raw, auth);
        assertNotEq(second.currentValidityRoot(), empty);
        vm.prank(holder);
        sbt.burn(token);
        assertEq(state.currentValidityRoot(), empty);
        assertEq(second.currentValidityRoot(), empty);
        assertEq(second.statusWord(token), 0);
    }

    function testEarlierCredentialUsesFullPolicyRead() public {
        LegacyPolicyReads old = LegacyPolicyReads(
            deployCode("PrivacyTreeState.t.sol:LegacyPolicyReads", abi.encode(address(this)))
        );
        _checkOlderCredentialUpdates(old);
    }

    function testEarlierCredentialWithNarrowGetterRemainsLive() public {
        LegacyPolicyReads old = LegacyPolicyReads(
            deployCode("PrivacyTreeState.t.sol:LegacyNarrowPolicyReads", abi.encode(address(this)))
        );
        _checkOlderCredentialUpdates(old);
    }

    function _checkOlderCredentialUpdates(LegacyPolicyReads old) private {
        ZkNamespaceState observer = ZkNamespaceState(
            deployCode("ZkNamespaceState.sol:ZkNamespaceState", abi.encode(old, NS, hash, hash, hash))
        );
        bytes32 boundPolicy = old.registerNamespace(NS, issuer, controller, "legacy");
        old.bind(observer, boundPolicy, issuer, controller);
        Registry bound = observer.registry();
        vm.prank(issuer);
        bound.activate();
        assertTrue(observer.usesEnabled());
        vm.prank(controller);
        old.setPolicyControls(NS, true, false);
        assertFalse(observer.usesEnabled());
    }

    function testEarlierObserverUsesSeparateRootAndPolicyReads() public {
        _append(1);
        LegacyNamespaceReads old = new LegacyNamespaceReads(state);
        PrivateContributionAdmission gate = new PrivateContributionAdmission(
            IAdmissionHolderRoots(address(hash)),
            IAdmissionState(address(old)),
            IAdmissionVerifier(address(hash)),
            bytes32("test-event"),
            bytes32("test-benefit"),
            1,
            issuer
        );
        PrivateContributionAdmission.Session memory session = PrivateContributionAdmission.Session(
            bytes32("north"), address(this), bytes32("nonce"), uint64(block.timestamp + 60)
        );
        bytes memory signature = _sig(ISSUER_KEY, gate.sessionDigest(session));
        uint256[9] memory signals;
        signals[1] = state.currentRecordRoot();
        uint256[2] memory a;
        uint256[2][2] memory b;
        vm.expectRevert(IAdmissionStateErrors.StaleValidityRoot.selector);
        gate.redeemPrivate(session, signature, a, b, a, signals);
        signals[2] = state.currentValidityRoot();
        vm.mockCall(address(hash), abi.encodeCall(IAdmissionHolderRoots.isRecentRoot, (0)), abi.encode(true));
        vm.expectRevert(PrivateContributionAdmission.ContextMismatch.selector);
        gate.redeemPrivate(session, signature, a, b, a, signals);
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, false);
        vm.expectRevert(IAdmissionStateErrors.UsesDisabled.selector);
        gate.redeemPrivate(session, signature, a, b, a, signals);
        assertFalse(gate.usedNonce(session.nonce));
    }

    function testLeanFrontierMatchesIndependentLevelReductionAndEvictsThe65thRoot() public {
        uint256 first;
        uint256 second;
        for (uint256 n = 1; n <= 65; ++n) {
            uint256 root = tree.append(hash, 16, n);
            uint256[] memory level = new uint256[](n);
            for (uint256 i; i < n; ++i) {
                level[i] = i + 1;
            }
            uint256 width = n;
            while (width > 1) {
                for (uint256 i; i < width; i += 2) {
                    level[i / 2] = i + 1 < width ? hash.poseidon([level[i], level[i + 1]]) : level[i];
                }
                width = (width + 1) / 2;
            }
            assertEq(root, level[0]);
            if (n == 1) first = root;
            if (n == 2) second = root;
            assertEq(tree.recent(first), n <= 64);
        }
        assertTrue(tree.recent(second));
    }
}
