// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { ContributionRevocationRegistryV03 } from "./ContributionRevocationRegistryV03.sol";
import { INamespaceSource, ZkNamespaceState } from "./ZkNamespaceState.sol";
import { PoseidonBN254 } from "./poseidon/PoseidonBN254.sol";
import { StateTrees } from "./StateTrees.sol";

/// @dev Split deployment to keep the signed-growth source below the runtime code limit.
///      Both modules always bind to the calling source. Only the issuer can complete
///      activation, after the source has recorded both reverse links.
contract NamespaceFactory {
    // Initialized once, no mutator. EvolvingSBTV03 checks this contract's runtime on deployment.
    PoseidonBN254 public hasher;

    constructor(PoseidonBN254 hashes) {
        StateTrees.checkHasher(hashes);
        hasher = hashes;
    }

    function create(bytes32 namespace, bytes32 policy, address issuer, address controller)
        external
        returns (ZkNamespaceState trees, address registry)
    {
        INamespaceSource source = INamespaceSource(msg.sender);
        registry =
            address(new ContributionRevocationRegistryV03(source, namespace, policy, issuer, controller));
        trees = new ZkNamespaceState(source, namespace, policy, registry, hasher);
    }
}
