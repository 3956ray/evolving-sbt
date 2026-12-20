// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { V03Fixture } from "./helpers/V03Fixture.sol";
import { HolderBindingRegistry } from "../../src/v03/HolderBindingRegistry.sol";
import { ZkNamespaceState } from "../../src/v03/ZkNamespaceState.sol";
import { StateTrees } from "../../src/v03/StateTrees.sol";
import { IPrivateAdmission } from "../../spec/v03/IPrivateAdmission.sol";

contract RootWindowTest is V03Fixture {
    uint256 internal h5;
    uint256 internal a5;
    uint256 internal v;

    function setUp() public override {
        super.setUp();
        bindings = _bindingRegistry();
        // Reserve all three tokens before seq=5 so new archive rows never change V.
        _mintInitialized();
        _mintInitialized();
        (, v) = trees.validityHead();
        for (uint256 i = 1; i <= 5; ++i) {
            _pushH(i);
            _pushA(i);
        }
        (, h5) = bindings.holderHead();
        (, a5) = trees.archiveHead();
    }

    function _pushH(uint256 i) private {
        _bind(bindings, vm.addr(10000 + i), i);
    }

    function _pushA(uint256 i) private {
        _appendTo(1 + (i - 1) / 32, NS, i);
    }

    function check(uint256 hRoot, uint256 aRoot, uint256 vRoot) external view {
        StateTrees.checkRoots(bindings, trees, hRoot, aRoot, vRoot);
    }

    function _assertPair(bool hKnown, bool aKnown) private view {
        (bool hOk, uint256 hRoot) = bindings.holderRootAt(5);
        (bool aOk, uint256 aRoot) = trees.archiveRootAt(5);
        assertEq(hOk, hKnown);
        assertEq(aOk, aKnown);
        assertEq(hRoot, hKnown ? h5 : 0);
        assertEq(aRoot, aKnown ? a5 : 0);
        assertEq(bindings.knownHolderRoot(h5), hKnown);
        assertEq(trees.knownArchiveRoot(a5), aKnown);
        (uint64 seq, uint256 root) = trees.validityHead();
        assertEq(seq, 3);
        assertEq(root, v);
    }

    function testX02_01_02_03_04_07_Independent63And64WritesAndFullSequence() public {
        for (uint256 i = 6; i <= 68; ++i) {
            _pushH(i);
            _pushA(i);
        }
        _assertPair(true, true);
        this.check(h5, a5, v);
        vm.expectRevert(IPrivateAdmission.InvalidValidityRoot.selector);
        this.check(h5, a5, v + 1);
        uint256 at68 = vm.snapshotState();
        _pushH(69);
        _assertPair(false, true);
        vm.expectRevert(IPrivateAdmission.UnknownHolderRoot.selector);
        this.check(h5, a5, v);
        assertTrue(vm.revertToState(at68));
        _pushA(69);
        _assertPair(true, false);
        vm.expectRevert(IPrivateAdmission.UnknownArchiveRoot.selector);
        this.check(h5, a5, v);
        _pushH(69);
        _assertPair(false, false);
        vm.expectRevert(IPrivateAdmission.UnknownHolderRoot.selector);
        this.check(h5, a5, v);
        // 69 and 5 share the same slot. Only the full, matching sequence may read it.
        (bool validH, uint256 latestH) = bindings.holderRootAt(69);
        (bool validA, uint256 latestA) = trees.archiveRootAt(69);
        assertTrue(validH && validA);
        assertNotEq(latestH, h5);
        assertNotEq(latestA, a5);
        this.check(latestH, latestA, v);
    }

    function testX02_05_EmptySlotsFutureAndZero() public view {
        uint32[4] memory missing = [uint32(0), 6, 69, type(uint32).max];
        for (uint256 i; i < missing.length; ++i) {
            (bool hk, uint256 hr) = bindings.holderRootAt(missing[i]);
            (bool ak, uint256 ar) = trees.archiveRootAt(missing[i]);
            assertFalse(hk || ak);
            assertEq(hr, 0);
            assertEq(ar, 0);
        }
        assertFalse(bindings.knownHolderRoot(0));
        assertFalse(trees.knownArchiveRoot(0));
    }

    function testX02_06_RejectOtherRegistryPolicyAndKind() public {
        HolderBindingRegistry other = _bindingRegistry();
        _bind(other, holder, 99);
        (, uint256 foreignH) = other.holderHead();
        bytes32 ns = keccak256("second");
        ZkNamespaceState second = _register(ns);
        _initialize(token, ns, 0);
        _appendTo(token, ns, 1);
        (, uint256 foreignA) = second.archiveHead();
        assertFalse(trees.knownArchiveRoot(foreignA));
        assertFalse(bindings.knownHolderRoot(foreignH));
        assertFalse(trees.knownArchiveRoot(h5));
        assertFalse(bindings.knownHolderRoot(a5));
        vm.expectRevert(IPrivateAdmission.UnknownHolderRoot.selector);
        this.check(foreignH, a5, v);
        vm.expectRevert(IPrivateAdmission.UnknownArchiveRoot.selector);
        this.check(h5, foreignA, v);
    }
}
