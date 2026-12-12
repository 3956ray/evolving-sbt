// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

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
