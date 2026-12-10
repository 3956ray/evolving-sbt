// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {
    V02Fixture,
    EvolvingSBT,
    IEvolvingSBT,
    ContributionRevocationRegistry
} from "./helpers/V02Fixture.sol";
import { ContributionAdmission } from "../src/ContributionAdmission.sol";
import { LocalPresentation, IPoseidon2, IPresentationVerifier } from "../src/demo/LocalPresentation.sol";

// These tests exercise only the policy reads. The CLI runs the real Poseidon and Groth16 contracts.
contract LocalPresentationMaskTest is V02Fixture {
    ContributionAdmission private publicGate;
    LocalPresentation private presentation;

    function setUp() public override {
        super.setUp();
        publicGate = new ContributionAdmission(registry, bytes32("test"), bytes32("use"), 2, issuer);
        vm.mockCall(
            address(1234), abi.encodeWithSelector(IPoseidon2.poseidon.selector), abi.encode(uint256(1))
        );
        presentation =
            new LocalPresentation(publicGate, IPoseidon2(address(1234)), IPresentationVerifier(address(0)));
        vm.prank(holder);
        presentation.bind(token, 1);
    }

    function _checkAgainstPublicPolicy() private view {
        uint256[] memory pair = new uint256[](2);
        uint256 expected;
        uint256 bit = 1;
        for (uint256 i; i < 2; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                pair[0] = i;
                pair[1] = j;
                if (publicGate.eligible(token, pair)) expected |= bit;
                bit <<= 1;
            }
        }
        (uint256[2] memory masks,,) = presentation.snapshot();
        assertEq(masks[0], expected);
        assertEq(masks[1], 0);
    }

    function testEveryRevokedSubsetMatchesIndependentPairReads() public {
        bytes32[3] memory claims;
        for (uint256 i; i < 3; ++i) {
            claims[i] = _append(i + 1).claimId;
        }
        for (uint256 subset; subset < 8; ++subset) {
            uint256 checkpoint = vm.snapshotState();
            for (uint256 i; i < 3; ++i) {
                if (subset & (1 << i) == 0) continue;
                vm.prank(issuer);
                registry.revoke(token, i, ContributionRevocationRegistry.Target.Claim, claims[i]);
            }
            _checkAgainstPublicPolicy();
            assertTrue(vm.revertToStateAndDelete(checkpoint));
        }
    }

    function testSparseHistoryCorrectionExpiryAndBurn() public {
        _checkAgainstPublicPolicy();
        EvolvingSBT.Record memory first = _append(1);
        _checkAgainstPublicPolicy();
        EvolvingSBT.Record memory second = _record(2);
        second.validUntil = uint64(block.timestamp + 60);
        _transition(EvolvingSBT.Operation.Append, second, IEvolvingSBT.NamespaceStatus.Active, 0);
        _checkAgainstPublicPolicy();
        _correct(first, 3);
        _checkAgainstPublicPolicy();
        vm.warp(second.validUntil);
        _checkAgainstPublicPolicy();
        vm.warp(uint256(second.validUntil) + 1);
        _checkAgainstPublicPolicy();
        vm.prank(holder);
        sbt.burn(token);
        _checkAgainstPublicPolicy();
    }
}
