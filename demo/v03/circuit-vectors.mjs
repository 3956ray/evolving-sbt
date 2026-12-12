// Reproducible witness-only vectors for the same compiled WASM used by the Anvil runner.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { wtns } from "snarkjs";
import { deadline, witness } from "./circuit-vector-fixture.mjs";

if (process.argv.length !== 3) throw Error("Usage: node circuit-vectors.mjs PRIVATE_ADMISSION_BUNDLE");
const wasm = await readFile(path.join(process.argv[2], "PrivateAdmission_js", "PrivateAdmission.wasm"));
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
    ["same holder, two token IDs", { secondToken: 7n }, false],
    ["superseded version at slot 31", { secondIndex: 31n, superseded: 1n << 31n }, false],
    ["claim withdrawal at slot 31", { secondIndex: 31n, revokedClaim: 1n << 31n }, false],
    ["both version flags set", { secondIndex: 31n, superseded: 1n << 31n, revokedClaim: 1n << 31n }, false],
    ["experience withdrawal at ordinal 31", { secondOrdinal: 31n, revokedExp: 1n << 31n }, false],
    ["unselected neighboring flags", { secondIndex: 31n, secondOrdinal: 31n, superseded: 2n, revokedClaim: 2n, revokedExp: 2n }, true],
    ["out of range record index", { secondIndex: 32n }, false],
    ["out of range experience ordinal", { secondOrdinal: 32n }, false]
];
console.log("WASM SHA-256", createHash("sha256").update(wasm).digest("hex"));
for (const [label, input, accepted] of vectors) {
    const calculate = () => wtns.calculate(witness(input), wasm, { type: "mem" });
    if (accepted) await calculate();
    else await assert.rejects(calculate, error => /assert fail|constraint/i.test(String(error)));
    console.log("PASS", accepted ? "accepted" : "rejected", label);
}
// The odd-position holder's canonical path has one real sibling followed by
// padding. Modify only the padding flags to exercise the compact prefix rule.
for (const [label, change] of [
    ["nonboolean Lean flag", used => { used[0] = 2; }],
    ["active Lean step after padding", used => { used[2] = 1; }]
]) {
    const input = witness();
    change(input.holderUsed);
    await assert.rejects(() => wtns.calculate(input, wasm, { type: "mem" }),
        error => /assert fail|constraint/i.test(String(error)));
    console.log("PASS rejected", label);
}
console.log("PASS", vectors.length + 2, "witness-only vectors");
