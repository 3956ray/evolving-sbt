// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { V03Fixture } from "./helpers/V03Fixture.sol";
import { EvolvingSBT } from "../../src/EvolvingSBT.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import {
    ContributionRevocationRegistryV03 as Registry
} from "../../src/v03/ContributionRevocationRegistryV03.sol";
import { ContributionAdmission } from "../../src/ContributionAdmission.sol";

contract RegistrySyncTest is V03Fixture {
    address internal delegate = address(0xD311);
    EvolvingSBT.Record internal first;
    EvolvingSBT.Record internal latest;
    ContributionAdmission internal reader;

    function setUp() public override {
        super.setUp();
        reader = ContributionAdmission(
            deployCode(
                "ContributionAdmission.sol:ContributionAdmission",
                abi.encode(registry, keccak256("test"), keccak256("read-only"), uint8(1), issuer)
            )
        );
        _append(1); // A, slot 0
        first = _append(2); // B1, slot 1 and experience ordinal 1
        latest = _correct(first, 3); // B2, slot 2
        vm.prank(issuer);
        revocations.setClaimRevoker(delegate, true);
    }

    function _eligible(uint256 i) internal view returns (bool) {
        uint256[] memory selection = new uint256[](1);
        selection[0] = i;
        return reader.eligible(token, selection);
    }

    function testX03_01_RevokingOldClaimOnlyLeavesCurrentUnaffected() public {
        uint256 beforeWord = trees.statusWord(token);
        vm.prank(delegate);
        revocations.revoke(token, 1, Registry.Target.Claim, first.claimId);
        assertEq(trees.statusWord(token) ^ beforeWord, 1 << 98);
        assertFalse(_eligible(1));
        assertTrue(_eligible(2));
        assertTrue(_eligible(0));
        vm.expectRevert(Registry.AlreadyRevoked.selector);
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Claim, first.claimId);
    }

    function testX03_02_WholeExperienceViaOldVersionPersistsAcrossCorrection() public {
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Experience, first.experienceId);
        assertFalse(_eligible(2));
        EvolvingSBT.Record memory next = _correct(latest, 4);
        assertEq(trees.claimIndexPlusOne(token, next.claimId), 4);
        assertEq(trees.experienceOrdinalPlusOne(token, next.experienceId), 2);
        assertEq(trees.statusWord(token), 1 | (1 << 66) | (1 << 67) | (1 << 130));
        assertFalse(_eligible(3));
        assertTrue(_eligible(0));
        vm.expectRevert(Registry.AlreadyRevoked.selector);
        vm.prank(issuer);
        revocations.revoke(token, 3, Registry.Target.Experience, next.experienceId);
    }

    function testX03_03_NewVersionAfterCurrentClaimWithdrawal() public {
        vm.prank(issuer);
        revocations.revoke(token, 2, Registry.Target.Claim, latest.claimId);
        assertFalse(_eligible(2));
        assertFalse(_eligible(1));
        _correct(latest, 4);
        assertEq(trees.statusWord(token), 1 | (1 << 66) | (1 << 67) | (1 << 99));
        assertTrue(_eligible(3));
        assertFalse(_eligible(2));
    }

    function testX03_04_CurrentRoleAndExactTargetOnly() public {
        bytes32 beforeState = _snapshot();
        vm.expectRevert(Registry.Unauthorized.selector);
        vm.prank(delegate);
        revocations.revoke(token, 1, Registry.Target.Experience, first.experienceId);
        vm.expectRevert(Registry.RecordIdMismatch.selector);
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Claim, latest.claimId);
        vm.expectRevert(Registry.RecordIdMismatch.selector);
        vm.prank(issuer);
        revocations.revoke(token, 0, Registry.Target.Experience, first.experienceId);
        vm.prank(issuer);
        revocations.setClaimRevoker(delegate, false);
        vm.expectRevert(Registry.Unauthorized.selector);
        vm.prank(delegate);
        revocations.revoke(token, 1, Registry.Target.Claim, first.claimId);
        assertEq(_snapshot(), beforeState);
        assertFalse(revocations.claimRevokers(delegate));
    }

    function testX03_05_LiveFailureRestoresRevocationFilterFullIdAndTrees() public {
        bytes32 beforeState = _snapshot();
        _breakLive();
        vm.expectRevert(SyntheticLiveFailure.selector);
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Experience, first.experienceId);
        vm.clearMockedCalls();
        assertEq(beforeState, _snapshot());
        (bool revoked, uint256 atBlock) =
            revocations.revocationOf(token, Registry.Target.Experience, first.experienceId);
        assertFalse(revoked);
        assertEq(atBlock, 0);
        assertFalse(revocations.hasRevocations(token));
        assertTrue(_eligible(2));
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Experience, first.experienceId);
        assertFalse(_eligible(2));
    }

    function testFullFrozenHistoryB1ThroughB31OnlyBit130Changes() public {
        EvolvingSBT.Record memory row = latest;
        for (uint256 i = 4; i <= 32; ++i) {
            row = _correct(row, i);
        }
        assertEq(sbt.recordCount(token, NS), 32);
        assertEq(trees.claimIndexPlusOne(token, row.claimId), 32);
        assertEq(trees.experienceOrdinalPlusOne(token, row.experienceId), 2);
        assertTrue(_eligible(31));
        vm.prank(controller);
        sbt.setPolicyControls(NS, false, true);
        IEvolvingSBT.StateHead memory head = sbt.stateOf(token, NS);
        assertEq(head.revision, 33);
        (uint32 n, uint256 a) = trees.archiveHead();
        (uint64 m, uint256 v) = trees.validityHead();
        assertEq(n, 32);
        assertEq(m, 31);
        uint256 word = trees.statusWord(token);
        assertEq(word, 1 | (uint256(0x7ffffffe) << 65));
        vm.prank(issuer);
        revocations.revoke(token, 1, Registry.Target.Experience, first.experienceId);
        assertEq(word ^ trees.statusWord(token), 1 << 130);
        assertFalse(_eligible(31));
        assertTrue(_eligible(0));
        assertEq(sbt.recordCount(token, NS), 32);
        assertEq(sbt.hashState(head), sbt.hashState(sbt.stateOf(token, NS)));
        (uint32 n2, uint256 a2) = trees.archiveHead();
        (uint64 m2, uint256 v2) = trees.validityHead();
        assertEq(n2, n);
        assertEq(a2, a);
        assertEq(m2, m + 1);
        assertNotEq(v2, v);
        vm.prank(delegate);
        revocations.revoke(token, 31, Registry.Target.Claim, row.claimId);
        assertEq(word ^ trees.statusWord(token), (1 << 130) | (1 << 128));
    }
}
