// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { IHolderBindVerifier, Proof } from "../../../spec/v03/IPrivateAdmission.sol";

/// @dev Test double for public-signal plumbing only. No curve or proof verification.
contract BindingFixtureVerifier is IHolderBindVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[2] calldata signals
    ) external pure returns (bool) {
        return a[0] == signals[0] && a[1] == signals[1] && b[0][0] == 1 && b[0][1] == 2 && b[1][0] == 3
            && b[1][1] == 4 && c[0] == 5 && c[1] == 6;
    }
}

function testBinding(address registry, address account, uint256 commitment) view returns (Proof memory p) {
    p.a = [commitment, uint256(keccak256(abi.encode(block.chainid, registry, account))) >> 8];
    p.b = [[uint256(1), uint256(2)], [uint256(3), uint256(4)]];
    p.c = [uint256(5), uint256(6)];
}
