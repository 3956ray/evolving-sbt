// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Test } from "forge-std/Test.sol";
import { HolderBindingRegistry as Holder } from "../../src/v03/HolderBindingRegistry.sol";
import { StateTrees } from "../../src/v03/StateTrees.sol";
import { PoseidonBN254 } from "../../src/v03/poseidon/PoseidonBN254.sol";
import { IHolderBindVerifier, Proof } from "../../spec/v03/IPrivateAdmission.sol";
import { BindingFixtureVerifier, testBinding } from "./helpers/TestBinding.sol";

contract LastHolderFixture is Holder {
    constructor(PoseidonBN254 hashes, IHolderBindVerifier v) Holder(hashes, v, address(v).codehash) {
        _holders.seq = 65535;
        for (uint256 i; i < 16; ++i) {
            _holders.frontier[i] = _holders.zeros[i];
        }
    }
}

contract HolderBindingTest is Test {
    PoseidonBN254 internal hashes;
    BindingFixtureVerifier internal verifier;
    Holder internal h;
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    uint256 internal constant FP =
        21888242871839275222246405745257275088696311157297823662689037894645226208583;

    function setUp() public {
        hashes = PoseidonBN254(deployCode("PoseidonBN254.sol:PoseidonBN254"));
        verifier = new BindingFixtureVerifier();
        h = _deploy(address(verifier), address(verifier).codehash);
    }

    function _deploy(address v, bytes32 expected) private returns (Holder) {
        return Holder(
            deployCode("HolderBindingRegistry.sol:HolderBindingRegistry", abi.encode(hashes, v, expected))
        );
    }

    function _reject(Holder target, address who, uint256 c, Proof memory p, bytes4 reason) private {
        (uint32 beforeSeq, uint256 beforeRoot) = target.holderHead();
        (bool wasBound, uint256 previous) = target.commitmentOf(who);
        vm.expectRevert(reason);
        vm.prank(who);
        target.bind(c, p);
        (uint32 seq, uint256 root) = target.holderHead();
        assertEq(beforeSeq, seq);
        assertEq(beforeRoot, root);
        (bool bound, uint256 current) = target.commitmentOf(who);
        assertEq(wasBound, bound);
        assertEq(previous, current);
    }

    function testBindingIsCallerRegistryChainAndCommitmentSpecific() public {
        Proof memory p = testBinding(address(h), alice, 8);
        _reject(h, bob, 8, p, Holder.InvalidProof.selector);
        _reject(h, alice, 9, p, Holder.InvalidProof.selector);
        Holder other = _deploy(address(verifier), address(verifier).codehash);
        _reject(other, alice, 8, p, Holder.InvalidProof.selector);
        uint256 chain = block.chainid;
        vm.chainId(chain + 1);
        _reject(h, alice, 8, p, Holder.InvalidConfiguration.selector);
        vm.chainId(chain);
        vm.prank(alice);
        h.bind(8, p);
        (bool bound, uint256 c) = h.commitmentOf(alice);
        assertTrue(bound);
        assertEq(c, 8);
        _reject(h, alice, 8, p, Holder.AlreadyBound.selector);
        _reject(h, alice, 9, testBinding(address(h), alice, 9), Holder.AlreadyBound.selector);
        (uint32 seq, uint256 root) = h.holderHead();
        assertEq(seq, 1);
        assertTrue(h.knownHolderRoot(root));
    }

    function testZeroCommitmentDoesNotRepresentMissing() public {
        Proof memory p = testBinding(address(h), alice, 0);
        vm.prank(alice);
        h.bind(0, p);
        (bool bound, uint256 c) = h.commitmentOf(alice);
        assertTrue(bound);
        assertEq(c, 0);
        _reject(h, alice, 0, p, Holder.AlreadyBound.selector);
    }

    function testRejectsBindingWhenVerifierDisabledOrCodeChanges() public {
        Holder disabled = _deploy(address(0), 0);
        _reject(
            disabled, alice, 1, testBinding(address(disabled), alice, 1), Holder.InvalidConfiguration.selector
        );
        vm.etch(address(verifier), hex"60006000f3");
        _reject(h, alice, 1, testBinding(address(h), alice, 1), Holder.InvalidConfiguration.selector);
    }

    function testOnlyExactTrueMayWrite() public {
        bytes memory prefix = abi.encodePacked(IHolderBindVerifier.verifyProof.selector);
        Proof memory p = testBinding(address(h), alice, 1);
        bytes[5] memory invalid =
            [bytes(""), bytes(hex"01"), abi.encode(false), abi.encode(uint256(2)), abi.encode(true, true)];
        for (uint256 i; i < invalid.length; ++i) {
            vm.mockCall(address(verifier), prefix, invalid[i]);
            _reject(h, alice, 1, p, Holder.InvalidProof.selector);
            vm.clearMockedCalls();
        }
        vm.mockCallRevert(address(verifier), prefix, abi.encode(true));
        _reject(h, alice, 1, p, Holder.InvalidProof.selector);
    }

    function testNonCanonicalScalarsCoordinatesAndInfinity() public {
        Proof memory p = testBinding(address(h), alice, StateTrees.FR);
        _reject(h, alice, StateTrees.FR, p, Holder.InvalidField.selector);
        p = testBinding(address(h), alice, 1);
        p.a[0] = FP;
        _reject(h, alice, 1, p, Holder.InvalidField.selector);
        p = testBinding(address(h), alice, 1);
        p.b[1][1] = FP;
        _reject(h, alice, 1, p, Holder.InvalidField.selector);
        p = testBinding(address(h), alice, 1);
        p.c[1] = FP;
        _reject(h, alice, 1, p, Holder.InvalidField.selector);
        p = testBinding(address(h), alice, 1);
        delete p.c;
        _reject(h, alice, 1, p, Holder.InvalidProof.selector);
        p = testBinding(address(h), alice, 1);
        delete p.a;
        _reject(h, alice, 1, p, Holder.InvalidProof.selector);
        p = testBinding(address(h), alice, 1);
        delete p.b;
        _reject(h, alice, 1, p, Holder.InvalidProof.selector);
    }

    function testX04_04_LastAccountAndHolderCapacity() public {
        Holder full =
            Holder(deployCode("HolderBinding.t.sol:LastHolderFixture", abi.encode(hashes, verifier)));
        Proof memory p = testBinding(address(full), alice, 7);
        vm.prank(alice);
        full.bind(7, p);
        (uint32 seq, uint256 root) = full.holderHead();
        assertEq(seq, 65536);
        assertTrue(full.knownHolderRoot(root));
        _reject(full, bob, 8, testBinding(address(full), bob, 8), StateTrees.HolderCapacity.selector);
        (bool bound,) = full.commitmentOf(bob);
        assertFalse(bound);
    }
}
