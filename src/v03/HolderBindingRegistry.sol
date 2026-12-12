// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { EIP712 } from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import { SignatureChecker } from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import { IPoseidonPair, IPoseidonTriple, TreeState } from "./TreeState.sol";

interface IHolderBindingVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[3] calldata inputs
    ) external view returns (bool);
}

contract HolderBindingRegistry is EIP712 {
    using TreeState for TreeState.Archive;

    uint256 private constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    bytes32 private constant BIND_TYPEHASH = keccak256("Bind(address holder,uint256 commitment)");
    IPoseidonPair public immutable pairHasher;
    IPoseidonTriple public immutable tripleHasher;
    IHolderBindingVerifier public immutable verifier;
    TreeState.Archive private _holders;
    mapping(address => uint256) public commitments;
    mapping(uint256 => bool) public commitmentUsed;

    event HolderBound(address indexed holder, uint256 commitment, uint256 leaf, uint256 root);
    error InvalidConfiguration();
    error InvalidBinding();
    error Unauthorized();

    constructor(IPoseidonPair h2, IPoseidonTriple h3, IHolderBindingVerifier verifier_)
        EIP712("ERC8498 Holder Binding", "1")
    {
        if (
            address(h2).code.length == 0 || address(h3).code.length == 0
                || address(verifier_).code.length == 0
        ) {
            revert InvalidConfiguration();
        }
        pairHasher = h2;
        tripleHasher = h3;
        verifier = verifier_;
    }

    function bindingContext(address holder) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, address(this), holder))) >> 8;
    }

    function register(
        uint256 commitment,
        uint256 response,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c
    ) external {
        _register(msg.sender, commitment, response, a, b, c);
    }

    function registerFor(
        address holder,
        uint256 commitment,
        bytes calldata authorization,
        uint256 response,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c
    ) external {
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(BIND_TYPEHASH, holder, commitment)));
        if (!SignatureChecker.isValidSignatureNow(holder, digest, authorization)) revert Unauthorized();
        _register(holder, commitment, response, a, b, c);
    }

    function _register(
        address holder,
        uint256 commitment,
        uint256 response,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c
    ) private {
        if (
            holder == address(0) || commitments[holder] != 0 || commitment == 0 || commitment >= FIELD
                || commitmentUsed[commitment]
        ) revert InvalidBinding();
        if (!verifier.verifyProof(a, b, c, [commitment, bindingContext(holder), response])) {
            revert InvalidBinding();
        }
        commitments[holder] = commitment;
        commitmentUsed[commitment] = true;
        uint256 leaf = tripleHasher.poseidon([uint256(2), uint160(holder), commitment]);
        emit HolderBound(holder, commitment, leaf, _holders.append(pairHasher, 16, leaf));
    }

    function currentRoot() external view returns (uint256) {
        return _holders.current();
    }

    function isRecentRoot(uint256 root) external view returns (bool) {
        return _holders.recent(root);
    }
}
