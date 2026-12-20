// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { PoseidonT4 } from "./PoseidonT4.sol";
import { Parameters } from "./Parameters.sol";

/// @dev Read-only data contract. STOP before the 680 big-endian words.
contract RoundConstants {
    constructor() {
        bytes memory data = bytes.concat(hex"00", Parameters.ROUNDS);
        assembly ("memory-safe") {
            return(add(data, 32), mload(data))
        }
    }
}

/// @notice Fixed M0 Poseidon(n) for n = 3 and 9, initial state [0, inputs...].
/// @dev The t=10 table lives separately to keep both runtimes within the code size limit.
///      No setters, proxy, arbitrary table addresses or caller-selected parameters.
contract PoseidonBN254 is PoseidonT4 {
    // Set once during creation. This keeps runtimeCode identical across deployments.
    address public roundConstants = address(new RoundConstants());

    function hash9(uint256[9] calldata input) external view returns (uint256 out) {
        for (uint256 i; i < 9; ++i) {
            if (input[i] >= F) revert InvalidField();
        }
        address table = roundConstants;
        bytes memory matrix = Parameters.MATRIX;
        // Two ten-word buffers followed by all 68 round rows. poseidon-lite's
        // row-major matrix multiplies the state column after each S-box layer.
        assembly ("memory-safe") {
            function fifth(x) -> y {
                let sq := mulmod(x, x, F)
                y := mulmod(mulmod(sq, sq, F), x, F)
            }
            function dot(row, state) -> sum {
                sum := mulmod(mload(row), mload(state), F)
                sum := addmod(sum, mulmod(mload(add(row, 32)), mload(add(state, 32)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 64)), mload(add(state, 64)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 96)), mload(add(state, 96)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 128)), mload(add(state, 128)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 160)), mload(add(state, 160)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 192)), mload(add(state, 192)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 224)), mload(add(state, 224)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 256)), mload(add(state, 256)), F), F)
                sum := addmod(sum, mulmod(mload(add(row, 288)), mload(add(state, 288)), F), F)
            }
            let a := mload(0x40)
            let b := add(a, 320)
            let constants := add(b, 320)
            mstore(0x40, add(constants, 21760))
            mstore(a, 0)
            calldatacopy(add(a, 32), 4, 288)
            extcodecopy(table, constants, 1, 21760)
            for { let round := 0 } lt(round, 68) { round := add(round, 1) } {
                let full := or(lt(round, 4), gt(round, 63))
                for { let lane := 0 } lt(lane, 320) { lane := add(lane, 32) } {
                    let ptr := add(a, lane)
                    let x := addmod(mload(ptr), mload(add(constants, lane)), F)
                    if or(full, iszero(lane)) { x := fifth(x) }
                    mstore(ptr, x)
                }
                constants := add(constants, 320)
                let row := add(matrix, 32)
                for { let lane := 0 } lt(lane, 320) { lane := add(lane, 32) } {
                    mstore(add(b, lane), dot(row, a))
                    row := add(row, 320)
                }
                let scratch := a
                a := b
                b := scratch
            }
            out := mload(a)
        }
    }
}
