// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Vm } from "forge-std/Vm.sol";
import { SignatureChecker } from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import { IEvolvingSBT } from "../../src/interfaces/IEvolvingSBT.sol";
import {
    IHolderTree,
    INamespaceTrees,
    IHolderBindVerifier,
    IPrivateAdmissionVerifier,
    IPrivateAdmission,
    Proof,
    Session,
    Presentation
} from "../../spec/v03/IPrivateAdmission.sol";

abstract contract M0Files {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    string internal constant FILE = "vectors/v03/baseline.json";
}

/// @dev Independently reconstruct the frozen candidate.1 examples with Solidity ABI encoding.
contract M0BaselineTest is M0Files {
    bytes32 private constant SESSION = keccak256(
        "Session(bytes32 eventId,bytes32 benefitId,bytes32 entranceId,address relayer,bytes16 nonce,uint64 deadline)"
    );
    bytes32 private constant DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    function field(string memory j, string memory p) private pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(j, p));
    }

    function same(string memory left, string memory right) private pure returns (bool) {
        return keccak256(bytes(left)) == keccak256(bytes(right));
    }

    function checkPair(
        string memory j,
        string memory ep,
        string memory rawKey,
        string memory fieldKey,
        bytes32 digest
    ) private pure {
        require(vm.parseJsonBytes32(j, string.concat(ep, rawKey)) == digest, "digest mismatch");
        require(field(j, string.concat(ep, fieldKey)) == (uint256(digest) >> 8), "field mismatch");
    }

    function sessionHash(string memory j, string memory p) private pure returns (bytes32) {
        bytes memory nonce = vm.parseJsonBytes(j, string.concat(p, "nonce"));
        uint256 deadline = vm.parseJsonUint(j, string.concat(p, "deadline"));
        require(nonce.length == 16 && deadline <= type(uint64).max, "session shape");
        // ABI bytes16 is left-aligned in one padded word.
        bytes16 value = abi.decode(bytes.concat(nonce, bytes16(0)), (bytes16));
        require(value != bytes16(0), "zero nonce");
        return keccak256(
            abi.encode(
                SESSION,
                vm.parseJsonBytes32(j, string.concat(p, "eventId")),
                vm.parseJsonBytes32(j, string.concat(p, "benefitId")),
                vm.parseJsonBytes32(j, string.concat(p, "entranceId")),
                vm.parseJsonAddress(j, string.concat(p, "relayer")),
                value,
                deadline
            )
        );
    }

    function checkContext(string memory j, string memory p, uint256 chainId, address gate) private pure {
        string memory ep = string.concat(p, ".expected.");
        checkPair(
            j,
            ep,
            "bindContextHash",
            "bindingContext",
            keccak256(
                abi.encode(
                    chainId,
                    vm.parseJsonAddress(j, ".baseContext.registry"),
                    vm.parseJsonAddress(j, ".baseContext.holder")
                )
            )
        );
        checkPair(
            j,
            ep,
            "policyHash",
            "policyTag",
            keccak256(
                abi.encode(
                    chainId,
                    vm.parseJsonAddress(j, ".baseContext.credential"),
                    vm.parseJsonBytes32(j, ".baseContext.namespace"),
                    vm.parseJsonBytes32(j, ".baseContext.policyId")
                )
            )
        );
        bytes32 digest = keccak256(
            abi.encode(
                chainId,
                gate,
                vm.parseJsonBytes32(j, string.concat(p, ".message.eventId")),
                vm.parseJsonBytes32(j, string.concat(p, ".message.benefitId"))
            )
        );
        checkPair(j, ep, "scopeHash", "scope", digest);
        bool sameScope = (uint256(digest) >> 8) == field(j, ".sessions[0].expected.scope");
        require(sameScope == vm.parseJsonBool(j, string.concat(p, ".sameScopeAsNorth")), "scope relation");
    }

    function checkSession(string memory p, string memory id) private view {
        string memory j = vm.readFile(FILE);
        require(same(vm.parseJsonString(j, string.concat(p, ".id")), id), "case order");
        string memory ep = string.concat(p, ".expected.");
        uint256 cid = vm.parseJsonUint(j, string.concat(p, ".domain.chainId"));
        address gate = vm.parseJsonAddress(j, string.concat(p, ".domain.verifyingContract"));
        require(
            same(vm.parseJsonString(j, string.concat(p, ".domain.name")), "PrivateContributionAdmission"),
            "name"
        );
        require(same(vm.parseJsonString(j, string.concat(p, ".domain.version")), "1"), "version");
        bytes32 sep = keccak256(
            abi.encode(DOMAIN, keccak256("PrivateContributionAdmission"), keccak256("1"), cid, gate)
        );
        require(sep == vm.parseJsonBytes32(j, string.concat(ep, "domainSeparator")), "separator");
        bytes32 msgHash = sessionHash(j, string.concat(p, ".message."));
        require(msgHash == vm.parseJsonBytes32(j, string.concat(ep, "structHash")), "struct hash");
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", sep, msgHash));
        checkPair(j, ep, "sessionDigest", "sessionDigestField", digest);
        checkContext(j, p, cid, gate);
    }

    function checkWord(string memory p) private view {
        string memory j = vm.readFile(FILE);
        uint256 w = field(j, string.concat(p, "statusWordDecimal"));
        require(
            w < 2 ** 161 && bytes32(w) == vm.parseJsonBytes32(j, string.concat(p, "statusWordHex")),
            "word width"
        );
        require((w & 1) == vm.parseJsonUint(j, string.concat(p, "active")), "active");
        require(((w >> 1) & type(uint64).max) == field(j, string.concat(p, "namespaceValidUntil")), "expiry");
        require(((w >> 65) & type(uint32).max) == field(j, string.concat(p, "supersededMask")), "superseded");
        require(((w >> 97) & type(uint32).max) == field(j, string.concat(p, "revokedClaimMask")), "claim");
        require(((w >> 129) & type(uint32).max) == field(j, string.concat(p, "revokedExpMask")), "experience");
    }

    function retained(uint256 written, uint256 nowSeq) private pure returns (bool) {
        return written != 0 && written <= nowSeq && nowSeq - written < 64;
    }

    function checkWindow(string memory p) private view {
        string memory j = vm.readFile(FILE);
        bool h = retained(5, 5 + vm.parseJsonUint(j, string.concat(p, "holderFurtherWrites")));
        bool a = retained(5, 5 + vm.parseJsonUint(j, string.concat(p, "archiveFurtherWrites")));
        require(!retained(0, 0) && !retained(4, 3), "unwritten");
        require(h == vm.parseJsonBool(j, string.concat(p, "holderAccepted")), "holder");
        require(a == vm.parseJsonBool(j, string.concat(p, "archiveAccepted")), "archive");
        string memory first = !h ? "UnknownHolderRoot" : (!a ? "UnknownArchiveRoot" : "acceptHistoricalRoots");
        require(same(first, vm.parseJsonString(j, string.concat(p, "expectedFirstResult"))), "order");
    }

    function test_session_north() external view {
        checkSession(".sessions[0]", "north");
    }

    function test_session_south() external view {
        checkSession(".sessions[1]", "south");
    }

    function test_session_nonceOnly() external view {
        checkSession(".sessions[2]", "nonceOnly");
    }

    function test_session_relayerOnly() external view {
        checkSession(".sessions[3]", "relayerOnly");
    }

    function test_session_deadlineOnly() external view {
        checkSession(".sessions[4]", "deadlineOnly");
    }

    function test_session_newEvent() external view {
        checkSession(".sessions[5]", "newEvent");
    }

    function test_session_newBenefit() external view {
        checkSession(".sessions[6]", "newBenefit");
    }

    function test_session_newContract() external view {
        checkSession(".sessions[7]", "newContract");
    }

    function test_session_newChain() external view {
        checkSession(".sessions[8]", "newChain");
    }

    function test_word_active() external view {
        checkWord(".statusWords[0].");
    }

    function test_word_endAtDeadline() external view {
        checkWord(".statusWords[1].");
    }

    function test_word_A_B31() external view {
        checkWord(".statusWords[2].");
    }

    function test_word_A_B31_withdrawB() external view {
        checkWord(".statusWords[3].");
    }

    function test_word_A_B31_withdrawB31() external view {
        checkWord(".statusWords[4].");
    }

    function test_word_suspended() external view {
        checkWord(".statusWords[5].");
    }

    function test_word_allBits() external view {
        checkWord(".statusWords[6].");
    }

    function test_window_63_63() external view {
        checkWindow(".historicalWindows[0].");
    }

    function test_window_64_63() external view {
        checkWindow(".historicalWindows[1].");
    }

    function test_window_63_64() external view {
        checkWindow(".historicalWindows[2].");
    }

    function test_window_64_64() external view {
        checkWindow(".historicalWindows[3].");
    }
}

contract M0AbiTest is M0Files {
    string private constant ABI = "vectors/v03/abi.json";

    function test_coreAndTags() external view {
        require(type(IEvolvingSBT).interfaceId == 0x86ebb4d4, "core interface");
        string memory j = vm.readFile("vectors/v03/trees.json");
        string[8] memory labels =
            ["COMMIT", "HOLDER", "RECORD", "LIVE", "NULLIFIER", "NODE_H", "NODE_A", "NODE_V"];
        for (uint256 i; i < labels.length; ++i) {
            uint256 tag = uint256(keccak256(bytes(string.concat("ERC8498/v03/", labels[i])))) >> 8;
            require(tag == vm.parseUint(vm.parseJsonString(j, string.concat(".tags.", labels[i]))), labels[i]);
        }
    }

    function _checkCall(string memory j, string memory name, bytes memory data) private pure {
        string memory path = string.concat(".calls.", name);
        bytes memory selector = vm.parseJsonBytes(j, string.concat(path, ".selector"));
        require(selector.length == 4 && data.length >= 4, name);
        for (uint256 i; i < 4; ++i) {
            require(data[i] == selector[i], name);
        }
        require(keccak256(data) == vm.parseJsonBytes32(j, string.concat(path, ".keccak256")), name);
    }

    function _points() private pure returns (Proof memory) {
        // ABI order of snarkjs pi_b = [[3,4],[5,6],[1,0]]. Layout sentinels only.
        return Proof([uint256(1), 2], [[uint256(4), 3], [uint256(6), 5]], [uint256(7), 8]);
    }

    function _signals(string memory j) private pure returns (uint256[9] memory values) {
        string[] memory fields = vm.parseJsonStringArray(j, ".signals");
        require(fields.length == 9, "admission length");
        for (uint256 i; i < 9; ++i) {
            values[i] = vm.parseUint(fields[i]);
        }
    }

    function test_verifierABIsAndBinding() external view {
        string memory j = vm.readFile(ABI);
        string[] memory holder = vm.parseJsonStringArray(j, ".holder");
        require(holder.length == 2, "holder length");
        uint256[2] memory bind = [vm.parseUint(holder[0]), vm.parseUint(holder[1])];
        Proof memory p = _points();
        _checkCall(j, "bind", abi.encodeCall(IHolderTree.bind, (bind[0], p)));
        _checkCall(j, "verifyBind", abi.encodeCall(IHolderBindVerifier.verifyProof, (p.a, p.b, p.c, bind)));
        _checkCall(
            j,
            "verifyAdmission",
            abi.encodeCall(IPrivateAdmissionVerifier.verifyProof, (p.a, p.b, p.c, _signals(j)))
        );
    }

    function _north() private pure returns (Session memory) {
        return Session(
            bytes32(uint256(0x10)),
            bytes32(uint256(0x20)),
            bytes32(uint256(0x30)),
            0x5555555555555555555555555555555555555555,
            hex"0102030405060708090a0b0c0d0e0f10",
            2000000120
        );
    }

    function test_redeemLayout() external view {
        string memory j = vm.readFile(ABI);
        uint256[9] memory s = _signals(j);
        Presentation memory packet = Presentation(s[1], s[2], s[3], s[0], _points());
        bytes memory signature = vm.parseJsonBytes(j, ".signatures.north");
        _checkCall(j, "redeem", abi.encodeCall(IPrivateAdmission.redeem, (_north(), signature, packet)));
    }

    function test_fixtureSignaturesMatchOnlyTheirOwnDigest() external view {
        string memory j = vm.readFile(ABI);
        string memory baseline = vm.readFile(FILE);
        address signer = vm.parseJsonAddress(
            vm.readFile("vectors/v03/deployment.example.json"), ".admission.gateSigner"
        );
        string[3] memory names = ["north", "south", "nonceOnly"];
        for (uint256 i; i < names.length; ++i) {
            bytes memory signature = vm.parseJsonBytes(j, string.concat(".signatures.", names[i]));
            require(signature.length == 65, "signature width");
            for (uint256 k; k < 9; ++k) {
                string memory path = string.concat(".sessions[", vm.toString(k), "].expected.sessionDigest");
                bytes32 digest = vm.parseJsonBytes32(baseline, path);
                require(SignatureChecker.isValidSignatureNow(signer, digest, signature) == (k == i), names[i]);
            }
        }
    }

    function test_eventsAndIndexedFields() external {
        string memory j = vm.readFile(ABI);
        address account = 0x3333333333333333333333333333333333333333;
        bytes32 digest = vm.parseJsonBytes32(vm.readFile(FILE), ".sessions[0].expected.sessionDigest");
        vm.recordLogs();
        emit IHolderTree.HolderBound(1, account, 3, 4, 5);
        emit INamespaceTrees.RecordArchived(1, 2, 3, account, 5, 6, 7, bytes32(uint256(0x101)), 9, 10);
        emit INamespaceTrees.ValidityUpdated(1, 2, 3, 4, 5);
        emit IPrivateAdmission.PrivateAdmitted(_north().entranceId, digest, _signals(j)[0]);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        string[4] memory names = ["HolderBound", "RecordArchived", "ValidityUpdated", "PrivateAdmitted"];
        require(logs.length == 4, "event count");
        for (uint256 i; i < logs.length; ++i) {
            string memory path = string.concat(".events.", names[i]);
            bytes32[] memory topics = vm.parseJsonBytes32Array(j, string.concat(path, ".topics"));
            require(keccak256(abi.encode(topics)) == keccak256(abi.encode(logs[i].topics)), names[i]);
            require(
                keccak256(vm.parseJsonBytes(j, string.concat(path, ".data"))) == keccak256(logs[i].data),
                names[i]
            );
        }
    }

    function _checkError(string memory j, string memory name, bytes4 selector) private pure {
        bytes memory expected = vm.parseJsonBytes(j, string.concat(".errors.", name));
        require(keccak256(expected) == keccak256(abi.encodePacked(selector)), name);
    }

    function test_errorSelectors() external view {
        string memory j = vm.readFile(ABI);
        _checkError(j, "InvalidSession", IPrivateAdmission.InvalidSession.selector);
        _checkError(j, "WrongRelayer", IPrivateAdmission.WrongRelayer.selector);
        _checkError(j, "InvalidGateSignature", IPrivateAdmission.InvalidGateSignature.selector);
        _checkError(j, "InvalidField", IPrivateAdmission.InvalidField.selector);
        _checkError(j, "SessionAlreadyUsed", IPrivateAdmission.SessionAlreadyUsed.selector);
        _checkError(j, "AlreadyConsumed", IPrivateAdmission.AlreadyConsumed.selector);
        _checkError(j, "InvalidConfiguration", IPrivateAdmission.InvalidConfiguration.selector);
        _checkError(j, "UsesDisabled", IPrivateAdmission.UsesDisabled.selector);
        _checkError(j, "UnknownHolderRoot", IPrivateAdmission.UnknownHolderRoot.selector);
        _checkError(j, "UnknownArchiveRoot", IPrivateAdmission.UnknownArchiveRoot.selector);
        _checkError(j, "InvalidValidityRoot", IPrivateAdmission.InvalidValidityRoot.selector);
        _checkError(j, "InvalidProof", IPrivateAdmission.InvalidProof.selector);
    }
}
