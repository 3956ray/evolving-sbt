// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { V02Fixture } from "../../helpers/V02Fixture.sol";

import { EvolvingSBT } from "../../../src/EvolvingSBT.sol";
import { IEvolvingSBT } from "../../../src/interfaces/IEvolvingSBT.sol";
import { ContributionRevocationRegistry } from "../../../src/ContributionRevocationRegistry.sol";
import { EvolvingSBTV03 } from "../../../src/v03/EvolvingSBTV03.sol";
import { NamespaceFactory } from "../../../src/v03/NamespaceFactory.sol";
import { ZkNamespaceState } from "../../../src/v03/ZkNamespaceState.sol";
import { ContributionRevocationRegistryV03 } from "../../../src/v03/ContributionRevocationRegistryV03.sol";
import { PoseidonBN254 } from "../../../src/v03/poseidon/PoseidonBN254.sol";
import { HolderBindingRegistry } from "../../../src/v03/HolderBindingRegistry.sol";
import { BindingFixtureVerifier, testBinding } from "./TestBinding.sol";
import { StateTrees } from "../../../src/v03/StateTrees.sol";
import { Proof } from "../../../spec/v03/IPrivateAdmission.sol";

/// @dev Exercise deployments through the same signed-growth ABI and signer helpers.
abstract contract V03Fixture is V02Fixture {
    PoseidonBN254 internal hashes;
    NamespaceFactory internal factory;
    EvolvingSBTV03 internal source;
    ZkNamespaceState internal trees;
    ContributionRevocationRegistryV03 internal revocations;
    HolderBindingRegistry internal bindings;

    function _deploy() internal {
        holder = vm.addr(HOLDER_KEY);
        issuer = vm.addr(ISSUER_KEY);
        controller = vm.addr(CONTROLLER_KEY);
        hashes = PoseidonBN254(deployCode("PoseidonBN254.sol:PoseidonBN254"));
        factory = NamespaceFactory(deployCode("NamespaceFactory.sol:NamespaceFactory", abi.encode(hashes)));
        source = EvolvingSBTV03(
            deployCode("EvolvingSBTV03.sol:EvolvingSBTV03", abi.encode(address(this), factory))
        );
        // Use the unmodified v0.2 signers and ABI for the shared behavior tests.
        sbt = EvolvingSBT(address(source));
        policy = sbt.registerNamespace(NS, issuer, controller, "ipfs://community-profile-v1");
        trees = source.treesOf(NS);
        revocations = ContributionRevocationRegistryV03(source.revocationsOf(NS));
        registry = ContributionRevocationRegistry(address(revocations));
    }

    function setUp() public virtual override {
        _deploy();
        vm.prank(issuer);
        registry.activate();
        token = _mintInitialized();
    }

    function _bindingRegistry() internal returns (HolderBindingRegistry) {
        BindingFixtureVerifier v = new BindingFixtureVerifier();
        return HolderBindingRegistry(
            deployCode(
                "HolderBindingRegistry.sol:HolderBindingRegistry", abi.encode(hashes, v, address(v).codehash)
            )
        );
    }

    function _bind(HolderBindingRegistry h, address who, uint256 c) internal {
        Proof memory p = testBinding(address(h), who, c);
        vm.prank(who);
        h.bind(c, p);
    }

    function _register(bytes32 ns) internal returns (ZkNamespaceState) {
        sbt.registerNamespace(ns, issuer, controller, "ipfs://community-profile-v1");
        ContributionRevocationRegistryV03 r = ContributionRevocationRegistryV03(source.revocationsOf(ns));
        vm.prank(issuer);
        r.activate();
        return source.treesOf(ns);
    }

    function _signed(
        uint256 id,
        bytes32 ns,
        EvolvingSBT.Evidence memory ev,
        IEvolvingSBT.NamespaceStatus status,
        uint64 until
    )
        internal
        view
        returns (IEvolvingSBT.Transition memory t, bytes memory data, bytes memory authorization)
    {
        IEvolvingSBT.StateHead memory h = sbt.stateOf(id, ns);
        (, IEvolvingSBT.PolicyStatus memory live) = sbt.policyOf(ns, sbt.policyIdOf(ns));
        data = abi.encode(ev);
        t = IEvolvingSBT.Transition(
            id,
            ns,
            h.revision,
            sbt.hashState(h),
            h.revision == 0 ? 0 : live.epoch,
            live.epoch,
            sbt.previewTransition(id, ns, ev, status, until),
            keccak256(data),
            uint64(block.timestamp + 1 hours)
        );
        bool growth =
            ev.operation == EvolvingSBT.Operation.Append || ev.operation == EvolvingSBT.Operation.Correct;
        authorization = abi.encode(
            EvolvingSBT.Authorization(_sig(growth ? ISSUER_KEY : CONTROLLER_KEY, sbt.transitionDigest(t)), "")
        );
    }

    function _apply(
        uint256 id,
        bytes32 ns,
        EvolvingSBT.Evidence memory ev,
        IEvolvingSBT.NamespaceStatus status,
        uint64 until
    ) internal {
        (IEvolvingSBT.Transition memory t, bytes memory data, bytes memory auth) =
            _signed(id, ns, ev, status, until);
        address account = sbt.ownerOf(id);
        vm.prank(account);
        sbt.applyTransition(t, data, auth);
    }

    function _initialize(uint256 id, bytes32 ns, uint64 until) internal {
        EvolvingSBT.Record memory none;
        _apply(
            id,
            ns,
            EvolvingSBT.Evidence(EvolvingSBT.Operation.Initialize, none),
            IEvolvingSBT.NamespaceStatus.Active,
            until
        );
    }

    function _appendTo(uint256 id, bytes32 ns, uint256 nonce) internal {
        EvolvingSBT.Record memory row = _record(nonce);
        row.subject = sbt.ownerOf(id);
        _apply(
            id,
            ns,
            EvolvingSBT.Evidence(EvolvingSBT.Operation.Append, row),
            IEvolvingSBT.NamespaceStatus.Active,
            sbt.stateOf(id, ns).validUntil
        );
    }

    function _treeDigest(ZkNamespaceState av, uint256 id) internal view returns (bytes32) {
        (uint32 n, uint256 a) = av.archiveHead();
        (uint64 m, uint256 v) = av.validityHead();
        return keccak256(abi.encode(n, a, m, v, av.statusWord(id)));
    }

    function _snapshot() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                sbt.stateOf(token, NS),
                sbt.recordCount(token, NS),
                _treeDigest(trees, token),
                registry.hasRevocations(token)
            )
        );
    }

    error SyntheticLiveFailure();

    function _breakLive() internal {
        // Match the leaf domain only. Archive hashing completes before the failing V write.
        vm.mockCallRevert(
            address(hashes),
            abi.encodePacked(hashes.hash3.selector, StateTrees.LIVE),
            abi.encodeWithSelector(SyntheticLiveFailure.selector)
        );
    }
}
