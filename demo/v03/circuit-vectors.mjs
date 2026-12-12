// Reproducible witness-only vectors for the same compiled WASM used by the Anvil runner.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { LeanIMT } from "@zk-kit/lean-imt";
import { buildPoseidon } from "circomlibjs";
import { wtns } from "snarkjs";
import { bindingCommitment, createAdmissionWitness } from "./admission-wallet.mjs";

if (process.argv.length !== 3) throw Error("Usage: node circuit-vectors.mjs PRIVATE_ADMISSION_BUNDLE");
const wasm = await readFile(path.join(process.argv[2], "PrivateAdmission_js", "PrivateAdmission.wasm"));
const poseidon = await buildPoseidon();
const hash = (...inputs) => poseidon.F.toObject(poseidon(inputs));
const pair = (left, right) => hash(left, right);
const holder = 33n, token = 65535n, policyTag = 71n, nk = 17n, trap = 23n;
const deadline = 500n;
const holderTree = new LeanIMT(pair);
for (const address of [11n, 22n, holder]) {
    const commitment = bindingCommitment(address === holder ? nk : address, trap);
    holderTree.insert(hash(2n, address, commitment));
}

// A single nonzero token leaf at the high end of the fixed 16-level validity tree.
const empty = [0n];
for (let level = 0; level < 16; level++) empty.push(pair(empty[level], empty[level]));
function livePath(word) {
    let root = hash(4n, token, word);
    let position = Number(token - 1n);
    const siblings = empty.slice(0, 16);
    for (const sibling of siblings) {
        root = position & 1 ? pair(sibling, root) : pair(root, sibling);
        position >>= 1;
    }
    return { root, path: () => siblings };
}

function witness({ nsUntil = 0n, recUntil = 0n, secondToken = token, secondOrdinal = 1n, threshold = 2 }) {
    const word = 1n | (nsUntil << 1n);
    const live = livePath(word);
    const archive = new LeanIMT(pair);
    const history = new Map();
    function append(recordToken, recordIndex, expOrdinal, validUntil) {
        const meta = recordIndex | (expOrdinal << 5n) | (validUntil << 10n);
        const position = archive.size;
        archive.insert(hash(3n, policyTag, recordToken, holder, meta));
        return { recordIndex, expOrdinal, validUntil, position };
    }
    history.set(0, append(token, 0n, 0n, 0n));
    append(7n, 0n, 0n, 0n); // An unrelated leaf interleaves the selected pair.
    // For the negative cross-token vector, both real archive openings remain
    // valid individually and belong to the same holder, but tokens differ.
    history.set(1, append(secondToken, 1n, secondOrdinal, recUntil));

    const snapshot = {
        holderTree, archive, holderRoot: holderTree.root, recordRoot: archive.root, validityRoot: live.root, live,
        holders: new Map([[holder, 2]]), records: new Map([[token, history]]), statuses: new Map([[token, word]])
    };
    return createAdmissionWitness(snapshot, { holder, tokenId: token, nk, trap, indices: threshold === 1 ? [1] : [0, 1] },
        { scope: 37n, policyTag, threshold, deadline, sessionChallenge: 83n });
}

const vectors = [
    ["one valid record, unary-promotion path", { threshold: 1 }, true],
    ["two nonadjacent records, both nonexpiring", {}, true],
    ["record expires one second before deadline", { recUntil: deadline - 1n }, false],
    ["record expires at deadline", { recUntil: deadline }, true],
    ["record expires one second after deadline", { recUntil: deadline + 1n }, true],
    ["namespace expires one second before deadline", { nsUntil: deadline - 1n }, false],
    ["namespace expires at deadline", { nsUntil: deadline }, true],
    ["namespace expires one second after deadline", { nsUntil: deadline + 1n }, true],
    // Keep both version flags clear to isolate the ordinal constraint.
    ["different record indices, same experience ordinal", { secondOrdinal: 0n }, false],
    ["same holder, two token IDs", { secondToken: 7n }, false]
];
console.log("WASM SHA-256", createHash("sha256").update(wasm).digest("hex"));
for (const [label, input, accepted] of vectors) {
    const calculate = () => wtns.calculate(witness(input), wasm, { type: "mem" });
    if (accepted) await calculate();
    else await assert.rejects(calculate, error => /assert fail|constraint/i.test(String(error)));
    console.log("PASS", accepted ? "accepted" : "rejected", label);
}
console.log("PASS", vectors.length, "witness-only vectors");
