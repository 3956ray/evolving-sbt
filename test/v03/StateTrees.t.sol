// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import { Test } from "forge-std/Test.sol";
import { StateTrees } from "../../src/v03/StateTrees.sol";
import { PoseidonBN254 } from "../../src/v03/poseidon/PoseidonBN254.sol";
import { PoseidonT4 } from "../../src/v03/poseidon/PoseidonT4.sol";

/// @dev The sparse last-index fixtures and reduced depth never enter src/.
contract StateTreesTest is Test {
    using StateTrees for StateTrees.AppendTree;
    using StateTrees for StateTrees.LiveTree;
    StateTrees.AppendTree internal h;
    StateTrees.AppendTree internal a;
    StateTrees.LiveTree internal v;
    PoseidonBN254 internal hashes;
    string internal j;

    function setUp() public {
        hashes = PoseidonBN254(deployCode("PoseidonBN254.sol:PoseidonBN254"));
        j = vm.readFile("vectors/v03/trees.json");
    }

    function field(string memory path) internal view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(j, path));
    }

    function _archiveLeaf(string memory row) internal view returns (uint256) {
        uint256 content = uint256(vm.parseJsonBytes32(j, string.concat(row, ".contentHash")));
        return hashes.hash9(
            [
                StateTrees.RECORD,
                field(string.concat(row, ".policyTag")),
                vm.parseJsonUint(j, string.concat(row, ".tokenId")),
                uint256(uint160(vm.parseJsonAddress(j, string.concat(row, ".holder")))),
                vm.parseJsonUint(j, string.concat(row, ".recordIndex")),
                vm.parseJsonUint(j, string.concat(row, ".expOrdinal")),
                field(string.concat(row, ".recordValidUntil")),
                content >> 128,
                content & type(uint128).max
            ]
        );
    }

    function _sparse(StateTrees.AppendTree storage t, string memory path, uint256 leaf, bool last) internal {
        assertEq(leaf, field(string.concat(path, ".path.leaf")));
        if (last) {
            // This fixture has only a last leaf, its 16 or 21 siblings are all empty.
            t.seq = (uint32(1) << t.depth) - 1;
            for (uint256 l; l < t.depth; ++l) {
                t.frontier[l] = t.zeros[l];
            }
        }
        (uint32 i, uint32 seq, uint256 root) = t.append(hashes, leaf);
        assertEq(i, vm.parseJsonUint(j, string.concat(path, ".path.index")));
        assertEq(seq, i + 1);
        assertEq(root, field(string.concat(path, ".path.root")));
        assertTrue(t.known(root));
    }

    function _vectors(bool last) internal {
        h.initialize(hashes, StateTrees.NODE_H, 16);
        a.initialize(hashes, StateTrees.NODE_A, 21);
        v.initialize(hashes);
        assertEq(h.root, field(".instances[0].emptyRoot"));
        assertEq(a.root, field(".instances[1].emptyRoot"));
        assertEq(v.root, field(".instances[2].emptyRoot"));
        string memory suffix = last ? ".paths[1]" : ".paths[0]";
        string memory path = string.concat(".instances[0]", suffix);
        uint256 leaf = hashes.hash3(
            [
                StateTrees.HOLDER,
                uint256(uint160(vm.parseJsonAddress(j, string.concat(path, ".row.holder")))),
                field(string.concat(path, ".row.commitment"))
            ]
        );
        _sparse(h, path, leaf, last);
        path = string.concat(".instances[1]", suffix);
        _sparse(a, path, _archiveLeaf(string.concat(path, ".row")), last);
        path = string.concat(".instances[2]", suffix);
        uint256 id = vm.parseJsonUint(j, string.concat(path, ".row.tokenId"));
        uint256 word = field(string.concat(path, ".row.statusWord"));
        assertEq(hashes.hash3([StateTrees.LIVE, id, word]), field(string.concat(path, ".path.leaf")));
        assertTrue(v.update(hashes, id, word));
        assertEq(v.root, field(string.concat(path, ".path.root")));
        assertFalse(v.update(hashes, id, word));
        assertEq(v.seq, 1);
    }

    function testM0EmptyAndFirstLeavesIncludingZeroStatus() public {
        _vectors(false);
    }

    function testX04_06_LastLeavesThenArchiveCapacity() public {
        _vectors(true);
        uint256 beforeRoot = a.root;
        vm.expectRevert(StateTrees.ArchiveCapacity.selector);
        this.append(false, 42);
        assertEq(a.seq, 2097152);
        assertEq(a.root, beforeRoot);
        vm.expectRevert(StateTrees.HolderCapacity.selector);
        this.append(true, 42);
        assertEq(h.seq, 65536);
    }

    function append(bool isH, uint256 value) external {
        if (isH) h.append(hashes, value);
        else a.append(hashes, value);
    }

    function writeV(uint256 token, uint256 word) external {
        v.update(hashes, token, word);
    }

    function testLiveIndexWidthAndCheckedSequence() public {
        v.initialize(hashes);
        vm.expectRevert(StateTrees.TokenCapacity.selector);
        this.writeV(0, 0);
        vm.expectRevert(StateTrees.TokenCapacity.selector);
        this.writeV(65537, 1);
        vm.expectRevert(StateTrees.InvalidStatusWord.selector);
        this.writeV(1, 1 << 161);
        uint256 empty = v.root;
        v.seq = type(uint64).max;
        vm.expectRevert(abi.encodeWithSignature("Panic(uint256)", 0x11));
        this.writeV(1, 1);
        assertEq(v.seq, type(uint64).max);
        assertEq(v.word[1], 0);
        assertEq(v.root, empty);
    }

    function testRejectHasherWithDifferentRuntimeOrParameterTable() public {
        StateTrees.checkHasher(hashes);
        vm.expectRevert(StateTrees.InvalidHasher.selector);
        this.check(PoseidonBN254(address(this)));
        vm.etch(hashes.roundConstants(), hex"00");
        vm.expectRevert(StateTrees.InvalidHasher.selector);
        this.check(hashes);
    }

    function check(PoseidonBN254 candidate) external view {
        StateTrees.checkHasher(candidate);
    }

    function testFieldEncodingAndDataSize() public {
        assertEq(hashes.roundConstants().code.length, 21761);
        vm.expectRevert(PoseidonT4.InvalidField.selector);
        hashes.hash3([uint256(0), StateTrees.FR, uint256(0)]);
        uint256[9] memory x;
        x[8] = StateTrees.FR;
        vm.expectRevert(PoseidonT4.InvalidField.selector);
        hashes.hash9(x);
    }

    function _small(StateTrees.AppendTree storage t, uint256 domain, bool isH) internal {
        t.initialize(hashes, domain, 3);
        uint256[8] memory leaves;
        for (uint32 k; k < 8; ++k) {
            leaves[k] = 7 + k;
            (, uint32 seq, uint256 root) = t.append(hashes, leaves[k]);
            uint256[8] memory layer;
            for (uint256 i; i < 8; ++i) {
                layer[i] = leaves[i];
            }
            for (uint256 size = 8; size > 1; size /= 2) {
                for (uint256 i; i < size; i += 2) {
                    layer[i / 2] = hashes.hash3([domain, layer[i], layer[i + 1]]);
                }
            }
            assertEq(layer[0], root);
            assertEq(seq, k + 1);
            (bool known, uint256 value) = t.rootAt(seq);
            assertTrue(known);
            assertEq(value, root);
        }
        uint256 end = t.root;
        vm.expectRevert(isH ? StateTrees.HolderCapacity.selector : StateTrees.ArchiveCapacity.selector);
        this.append(isH, 99);
        assertEq(t.root, end);
        assertEq(t.seq, 8);
    }

    function testSmallTreesCompleteLifetimesAgainstNaiveRebuild() public {
        _small(h, StateTrees.NODE_H, true);
        _small(a, StateTrees.NODE_A, false);
    }
}
