// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { V03Fixture } from "./helpers/V03Fixture.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import { EvolvingSBT } from "../../src/EvolvingSBT.sol";
import { ContributionAdmission } from "../../src/ContributionAdmission.sol";
import { ContributionRevocationRegistry as Registry } from "../../src/ContributionRevocationRegistry.sol";

/// @dev Compare the legacy public gate to the data available to a future proof.
contract StateParityTest is V03Fixture {
    uint64 constant NOON = 12 hours;
    uint64 constant END = NOON + 2 minutes;
    ContributionAdmission internal one;
    ContributionAdmission internal two;

    function setUp() public override {
        vm.warp(NOON);
        super.setUp();
        one = _gate(1);
        two = _gate(2);
    }

    function _gate(uint8 threshold) internal returns (ContributionAdmission) {
        return ContributionAdmission(
            deployCode(
                "ContributionAdmission.sol:ContributionAdmission",
                abi.encode(registry, keccak256("test"), keccak256(abi.encode(threshold)), threshold, issuer)
            )
        );
    }

    function _covers(uint256 expiry, uint64 deadline) internal pure returns (bool) {
        return expiry == 0 || expiry >= deadline;
    }

    // Deliberately do not use the current flag, external registry reads, isUsable or admissionRecords.
    function _fromState(uint256[] memory indices, uint8 threshold, uint64 deadline)
        internal
        view
        returns (bool)
    {
        (, IEvolvingSBT.PolicyStatus memory live) = sbt.policyOf(NS, policy);
        uint256 word = trees.statusWord(token);
        if (
            !live.usesEnabled || word & 1 == 0 || indices.length != threshold
                || !_covers((word >> 1) & type(uint64).max, deadline)
        ) return false;
        uint256 seen;
        for (uint256 k; k < indices.length; ++k) {
            uint256 i = indices[k];
            if (i >= sbt.recordCount(token, NS)) return false;
            (EvolvingSBT.Record memory r,) = sbt.recordAt(token, NS, i);
            if (r.subject != holder || !_covers(r.validUntil, deadline)) return false;
            uint256 e = trees.experienceOrdinalPlusOne(token, r.experienceId) - 1;
            uint256 bit = uint256(1) << e;
            if (seen & bit != 0) return false;
            seen |= bit;
            uint256 exclude = (uint256(1) << (65 + i)) | (uint256(1) << (97 + i)) | (bit << 129);
            if (word & exclude != 0) return false;
        }
        return true;
    }

    function _single(uint256 i, bool expectedNow, bool expectedUntil) internal view {
        uint256[] memory indices = new uint256[](1);
        indices[0] = i;
        assertEq(one.eligible(token, indices), expectedNow, "v0.2 public");
        assertEq(_fromState(indices, 1, uint64(block.timestamp)), expectedNow, "v0.3 now");
        assertEq(_fromState(indices, 1, END), expectedUntil, "v0.3 deadline");
    }

    function _pair(uint256 i, uint256 j, bool expected) internal view {
        uint256[] memory pair = new uint256[](2);
        pair[0] = i;
        pair[1] = j;
        assertEq(two.eligible(token, pair), expected, "v0.2 pair");
        assertEq(_fromState(pair, 2, END), expected, "v0.3 pair");
    }

    function testParityThroughCorrectionsAndBothRevocationTargets() public {
        _single(0, false, false);
        _append(1);
        EvolvingSBT.Record memory b = _append(2);
        _pair(1, 0, true);
        _pair(0, 0, false);
        _pair(0, 2, false);
        EvolvingSBT.Record memory b2 = _correct(b, 3);
        _pair(0, 1, false);
        _pair(0, 2, true);
        _pair(1, 2, false);
        vm.prank(issuer);
        registry.revoke(token, 2, Registry.Target.Claim, b2.claimId);
        _pair(0, 2, false);
        _single(1, false, false);
        EvolvingSBT.Record memory b3 = _correct(b2, 4);
        _pair(0, 3, true);
        vm.prank(issuer);
        registry.revoke(token, 1, Registry.Target.Experience, b.experienceId);
        _pair(0, 3, false);
        _correct(b3, 5);
        _pair(0, 4, false);
        _single(0, true, true);
    }

    function testParityAcrossControlsAndLifecycle() public {
        _append(1);
        EvolvingSBT.Record memory empty;
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, true);
        _single(0, true, true);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, false);
        _single(0, false, false);
        vm.prank(controller);
        sbt.setPolicyControls(NS, true, true);
        _transition(EvolvingSBT.Operation.Suspend, empty, IEvolvingSBT.NamespaceStatus.Suspended, 0);
        _single(0, false, false);
        _transition(EvolvingSBT.Operation.Resume, empty, IEvolvingSBT.NamespaceStatus.Active, 0);
        _single(0, true, true);
        uint256 second = _mintInitialized();
        _transition(EvolvingSBT.Operation.Revoke, empty, IEvolvingSBT.NamespaceStatus.Revoked, 0);
        _single(0, false, false);
        token = second;
        _append(2);
        _single(0, true, true);
        vm.prank(holder);
        sbt.burn(token);
        _single(0, false, false);
    }

    function testRecordAt1201QualifiesAt1200ButDoesNotCover1202() public {
        EvolvingSBT.Record memory r = _record(1);
        r.validUntil = NOON + 1 minutes;
        _transition(EvolvingSBT.Operation.Append, r, IEvolvingSBT.NamespaceStatus.Active, 0);
        _single(0, true, false);
        r = _record(2);
        r.validUntil = END;
        _transition(EvolvingSBT.Operation.Append, r, IEvolvingSBT.NamespaceStatus.Active, 0);
        _single(1, true, true);
        _append(3);
        _single(2, true, true);
        bytes32 digest = _treeDigest(trees, token);
        vm.warp(NOON + 1 minutes);
        _single(0, true, false);
        vm.warp(NOON + 61);
        _single(0, false, false);
        vm.warp(END);
        _single(1, true, true);
        assertEq(_treeDigest(trees, token), digest);
    }

    function testNamespaceMustAlsoCoverDeadlineAndExtendToEquality() public {
        vm.prank(holder);
        token = sbt.mint();
        _initialize(token, NS, NOON + 1 minutes);
        _append(1);
        _single(0, true, false);
        bytes32 digest = _treeDigest(trees, token);
        vm.warp(NOON + 61);
        _single(0, false, false);
        assertEq(_treeDigest(trees, token), digest);
        EvolvingSBT.Record memory empty;
        _transition(EvolvingSBT.Operation.Extend, empty, IEvolvingSBT.NamespaceStatus.Active, END);
        _single(0, true, true);
        vm.warp(END);
        _single(0, true, true);
    }
}
