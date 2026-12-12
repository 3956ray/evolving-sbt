// Verify the same public, mined presentations independently of their consumed entitlements.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Contract, JsonRpcProvider } from "ethers";
import { groth16, zKey } from "snarkjs";
import { deployVerifier } from "./admission-fixture.mjs";

const [url, folder, evidence, nativeBinary] = process.argv.slice(2);
const read = async (name) => JSON.parse(await fs.readFile(path.join(evidence, name + ".json"), "utf8"));
const scenario = await read("scenario");
const readOnlyABI = ["function verifyProof(uint256[2],uint256[2][2],uint256[2],uint256[9]) view returns (bool)"];
const getJSONProof = ([a, b, c]) => ({
    protocol: "groth16",
    curve: "bn128",
    pi_a: [...a, "1"],
    pi_b: [...b.map((pair) => [pair[1], pair[0]]), ["1", "0"]],
    pi_c: [...c, "1"],
});
const provider = new JsonRpcProvider(url, undefined, { cacheTimeout: -1, batchMaxCount: 1, pollingInterval: 50 });
let native;
try {
    assert.equal(new URL(url).hostname, "127.0.0.1");
    assert.equal((await provider.getNetwork()).chainId, 31337n);
    const signer = await provider.getSigner(0);
    const canonical = await deployVerifier(folder, signer);
    const prepared = new Contract(scenario.contracts.verifier, readOnlyABI, provider);
    const vk = await zKey.exportVerificationKey(path.join(folder, "dev.zkey"));
    const cases = [];
    for (const receipt of scenario.receipts.filter((r) => r.status === 1)) {
        const row = await read(receipt.label);
        cases.push({
            label: receipt.label,
            proof: row.proof,
            signals: row.publicSignals,
            json: getJSONProof(row.proof),
        });
    }
    assert.ok(cases.length >= 3);
    async function rpcVerify(contract, item, signals = item.signals) {
        const data = contract.interface.encodeFunctionData("verifyProof", [...item.proof, signals]);
        const raw = await provider.send("eth_call", [{ to: contract.target, data }, "latest"]);
        return contract.interface.decodeFunctionResult("verifyProof", raw)[0];
    }
    const methods = {
        snarkjs: (item) => groth16.verify(vk, item.signals, item.json),
        canonicalCall: (item) => rpcVerify(canonical, item),
        preparedCall: (item) => rpcVerify(prepared, item),
    };
    let nativeStartup, nativeSha256;
    if (nativeBinary) {
        const keyFile = path.join(evidence, "verification-key.json");
        await fs.writeFile(keyFile, JSON.stringify(vk) + "\n");
        nativeSha256 = createHash("sha256")
            .update(await fs.readFile(nativeBinary))
            .digest("hex");
        const launch = performance.now();
        native = spawn(nativeBinary, [keyFile], { stdio: ["pipe", "pipe", "inherit"] });
        await once(native, "spawn");
        const replies = createInterface({ input: native.stdout })[Symbol.asyncIterator]();
        methods.nativeGnark = async (item, signals = item.signals) => {
            const [a, b, c] = item.proof;
            native.stdin.write(JSON.stringify({ a, b, c, signals }) + "\n");
            const { value, done } = await replies.next();
            if (done || (value !== "true" && value !== "false"))
                throw Error("Native verifier did not return a verdict");
            return value === "true";
        };
        assert.equal(await methods.nativeGnark(cases[0]), true);
        nativeStartup = performance.now() - launch;
    }
    // Cross-check an uncached valid tuple and the same tuple after one on-chain preparation.
    const fresh = await deployVerifier(folder, signer, true);
    const first = cases[0];
    assert.equal(await rpcVerify(fresh, first), true);
    const [policy, scope, threshold] = [3, 4, 6].map((i) => first.signals[i]);
    const tx = await fresh.prepareAdmissionContext(policy, scope, threshold);
    const preparation = await tx.wait();
    assert.equal(await rpcVerify(fresh, first), true);
    const different = cases.find((c) => BigInt(c.signals[4]) !== BigInt(scope));
    assert.ok(different);
    assert.equal(await rpcVerify(fresh, different), true);
    // Only a canonical key-derived point can be cached. Pre-populate a *different*
    // valid tuple too, so a cache hit is exercised for the wrong-statement case.
    await (await fresh.prepareAdmissionContext(BigInt(policy) + 1n, scope, threshold)).wait();
    const field = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
    for (let i = 0; i < 9; i++) {
        for (const value of [BigInt(first.signals[i]) + 1n, field]) {
            const signals = first.signals.with(i, value.toString());
            assert.equal(await rpcVerify(canonical, first, signals), false);
            assert.equal(await rpcVerify(fresh, first, signals), false);
            assert.equal(await groth16.verify(vk, signals, first.json), false);
            if (native) assert.equal(await methods.nativeGnark(first, signals), false);
        }
    }
    if (native) {
        const bad = { ...first, proof: [["0", "0"], first.proof[1], first.proof[2]] };
        assert.equal(await methods.nativeGnark(bad), false);
        assert.equal(await rpcVerify(canonical, bad), false);
        assert.equal(await methods.snarkjs({ ...bad, json: getJSONProof(bad.proof) }), false);
        assert.equal(await methods.nativeGnark(first, first.signals.slice(1)), false);
    }
    const samples = [];
    const names = Object.keys(methods);
    for (let round = -3; round < 36; round++) {
        const item = cases[(round + 3) % cases.length];
        for (let k = 0; k < names.length; k++) {
            const name = names[(k + round + 3) % names.length];
            const start = performance.now();
            const valid = await methods[name](item);
            const ms = performance.now() - start;
            assert.equal(valid, true);
            if (round >= 0) samples.push({ round, label: item.label, method: name, ms });
        }
    }
    const stats = {};
    for (const name of names) {
        const sorted = samples
            .filter((s) => s.method === name)
            .map((s) => s.ms)
            .sort((a, b) => a - b);
        stats[name] = {
            n: sorted.length,
            median: (sorted[17] + sorted[18]) / 2,
            p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        };
    }
    const deployGas = async (c) => String((await c.deploymentTransaction().wait()).gasUsed);
    const report = {
        passed: true,
        chainId: 31337,
        cpu: os.cpus()[0].model,
        node: process.version,
        caseLabels: cases.map((c) => c.label),
        publicSignals: 9,
        nativeStartupIncludingFirstVerifyMs: nativeStartup,
        nativeBinarySha256: nativeSha256,
        negativeChecksPerVerifier: 18,
        originalDeployGas: await deployGas(canonical),
        preparedDeployGas: await deployGas(fresh),
        preparationGas: String(preparation.gasUsed),
        preparationTx: tx.hash,
        warmupsPerMethod: 3,
        stats,
        samples,
    };
    await fs.writeFile(path.join(evidence, "verifier-profile.json"), JSON.stringify(report, null, 2) + "\n");
    if (native) {
        const done = once(native, "close");
        native.stdin.end();
        assert.equal((await done)[0], 0);
    }
    console.log("PASS isolated proof verification, prepared/unprepared equivalence and field checks");
    await provider.destroy();
    process.exit(0);
} catch (error) {
    native?.kill();
    console.error(error);
    await provider.destroy();
    process.exit(1);
}
