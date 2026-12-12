// Paired local CPU benchmark. Each pair proves the same private inputs and
// session, with both variants using the same pinned snarkjs settings.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { groth16, zKey } from "snarkjs";
import { witness } from "./circuit-vector-fixture.mjs";

const [before, after] = process.argv.slice(2);
if (!before || !after) throw Error("Usage: node compare-admission-circuits.mjs BEFORE_BUNDLE AFTER_BUNDLE");
const iterations = 12;
const samples = [];
const artifacts = {};
async function sha256(file) {
    return createHash("sha256").update(await readFile(file)).digest("hex");
}

for (const [variant, dir] of Object.entries({ before, after })) {
    const wasm = path.join(dir, "PrivateAdmission_js", "PrivateAdmission.wasm");
    const key = path.join(dir, "dev.zkey");
    artifacts[variant] = { wasm, key, verificationKey: await zKey.exportVerificationKey(key),
        keyHash: await sha256(key), wasmHash: await sha256(wasm) };
}

for (let round = -1; round < iterations; round++) {
    const input = witness({ sessionChallenge: BigInt(840 + round), threshold: 2 });
    const expected = ["holderRoot", "recordRoot", "validityRoot", "policyTag", "scope", "nullifier",
        "threshold", "deadline", "sessionChallenge"].map(k => BigInt(input[k]));
    for (const variant of round % 2 === 0 ? ["before", "after"] : ["after", "before"]) {
        const { wasm, key, verificationKey } = artifacts[variant];
        const start = performance.now();
        const { proof, publicSignals } = await groth16.fullProve(input, wasm, key);
        const proven = performance.now();
        assert.deepEqual(publicSignals.map(BigInt), expected);
        assert.equal(await groth16.verify(verificationKey, publicSignals, proof), true);
        const verified = performance.now();
        if (round === -1) {
            for (let i = 0; i < expected.length; i++) {
                const changed = [...publicSignals];
                changed[i] = String(expected[i] + 1n);
                assert.equal(await groth16.verify(verificationKey, changed, proof), false,
                    "changed public input " + i + " must be rejected");
            }
        } else {
            samples.push({ variant, round, proveMs: proven - start, verifyMs: verified - proven });
        }
    }
}

const summary = {};
for (const variant of ["before", "after"]) {
    summary[variant] = { keySha256: artifacts[variant].keyHash, wasmSha256: artifacts[variant].wasmHash };
    for (const metric of ["proveMs", "verifyMs"]) {
        const values = samples.filter(s => s.variant === variant).map(s => s[metric]).sort((a,b) => a-b);
        summary[variant][metric] = {
            median: (values[iterations / 2 - 1] + values[iterations / 2]) / 2,
            p95: values[Math.ceil(iterations * 0.95) - 1]
        };
    }
}
console.log(JSON.stringify({ iterations, warmupPairs: 1, publicSignalsChecked: 9, node: process.version,
    cpu: os.cpus()[0].model, threadsAvailable: os.availableParallelism(), summary, samples }, null, 2));
// snarkjs keeps the proving worker pool alive after all promises settle.
process.exit(0);
