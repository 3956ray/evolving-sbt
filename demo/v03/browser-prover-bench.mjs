// Synthetic two-record qualification. Real Chromium Groth16 proofs, independently
// verified in Node. Run with the local PrivateAdmission parameter directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { cpus } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { groth16, zKey } from "snarkjs";
import { getCurveFromName } from "ffjavascript";
import { witness } from "./circuit-vector-fixture.mjs";
import { hashTriple } from "./web/admission-hash.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [folder, output, mode = "candidate", countArg = "4", warmArg = "3"] = process.argv.slice(2);
if (!folder || !output || !["baseline", "baseline-workers", "candidate", "candidate-single", "candidate-blocked"].includes(mode)) {
    throw Error("Usage: node demo/v03/browser-prover-bench.mjs PARAM_DIR OUT.json [baseline|baseline-workers|candidate|candidate-single|candidate-blocked] [contexts] [warm runs]");
}
const contexts = Number(countArg), repeats = Number(warmArg);
assert(Number.isInteger(contexts) && contexts > 0 && Number.isInteger(repeats) && repeats >= 1);
const esbuild = createRequire(new URL("./web/package.json", import.meta.url))("esbuild");
const { chromium } = createRequire(new URL("../../.agents/skills/verify-evolving-sbt/scripts/browser/package.json", import.meta.url))("playwright-core");
const studio = join(here, "studio");
const isBaseline = mode.startsWith("baseline");
let source = isBaseline ? execFileSync("git", ["show", "17fb89d:demo/v03/studio/wallet-crypto.mjs"], { cwd: here, encoding: "utf8" }) : readFileSync(join(studio, "wallet-crypto.mjs"), "utf8");
if (mode === "baseline-workers") source = source.replace("{ singleThread: true }", "{ singleThread: false }");
const [wallet] = (await esbuild.build({ stdin: { contents: source, resolveDir: studio }, bundle: true, format: "esm", minify: true, write: false })).outputFiles;
let library = readFileSync(join(here, "node_modules/snarkjs/build/snarkjs.min.js"), "utf8");
if (isBaseline) {
    // Add three clocks around the original awaits. No substituted snarkjs API,
    // downloaded-byte cache, input conversion or prover configuration.
    const pinned = 'const l=qi(t),c={type:"mem"};return await Ii(l,a,c,i),await xi(e,c,o,n)';
    assert.equal(library.split(pinned).length, 2, "unexpected snarkjs 0.7.6 build");
    library = library.replace(pinned, 'const l=qi(t),c={type:"mem"},s=performance.now();await Ii(l,a,c,i);const m=performance.now(),p=await xi(e,c,o,n);globalThis.baselinePhases={witnessIncludingWasmMs:m-s,proveIncludingZkeyMs:performance.now()-m};return p');
}
const wasm = readFileSync(join(folder, "PrivateAdmission_js/PrivateAdmission.wasm"));
const zkeyFile = join(folder, "dev.zkey"), zkey = readFileSync(zkeyFile);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const files = new Map([
    ["/", ["text/html", "<!doctype html><title>Local prover measurement</title>"]],
    ["/wallet.js", ["application/javascript", wallet.contents]],
    ["/snark.min.js", ["application/javascript", library]],
    ["/params/PrivateAdmission.wasm", ["application/wasm", wasm]],
    ["/params/PrivateAdmission.zkey", ["application/octet-stream", zkey]]
]);
const endpoint = http.createServer((request, response) => {
    const file = files.get(request.url);
    if (!file) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", file[0]);
    response.setHeader("Cache-Control", "no-store");
    if (mode === "candidate-blocked") response.setHeader("Content-Security-Policy", "worker-src 'none'");
    response.end(file[1]);
});
const input = witness();
const fixture = JSON.parse(JSON.stringify({
    keys: { nk: "17", trap: "23" }, wallet: { address: "33", tokenId: "65535" },
    data: {
        policyTag: input.policyTag, holderRoot: input.holderRoot, validityRoot: input.validityRoot, recordRoot: input.recordRoot,
        bindings: [11n, 22n, 33n].map(holder => ({holder, leaf: hashTriple(2n, holder, hashTriple(1n, holder === 33n ? 17n : holder, 23n))})),
        records: [[65535, 0, 0], [7, 0, 0], [65535, 1, 1]].map(([tokenId, recordIndex, expOrdinal]) => ({tokenId, holder: 33, recordIndex, expOrdinal, validUntil: 0})),
        statuses: [{ tokenId: 65535, word: 1 }]
    }, session: { policyTag: input.policyTag, threshold: 2, deadline: 500, scope: 37 }
}, (_, v) => typeof v === "bigint" ? v.toString() : v));

const results = [], proofs = [];
let browser;
try {
    await new Promise((ok, no) => endpoint.once("error", no).listen(0, "127.0.0.1", ok));
    browser = await chromium.launch(process.env.PSTACK_CHROME ? { executablePath: process.env.PSTACK_CHROME } : {});
    for (let ctx = 0; ctx < contexts; ctx++) {
        const context = await browser.newContext();
        if (mode === "candidate-single") await context.addInitScript(() => { window.Worker = undefined; });
        try {
            const page = await context.newPage();
            await page.goto("http://127.0.0.1:" + endpoint.address().port);
            await page.evaluate(async () => { window.walletSDK = await import("/wallet.js"); });
            for (let iteration = 0; iteration <= repeats; iteration++) {
                const challenge = 83 + ctx * (repeats + 1) + iteration;
                const sample = await page.evaluate(async ({ fixture, challenge }) => {
                    performance.clearResourceTimings();
                    const { keys, wallet, data, session } = fixture;
                    const start = performance.now();
                    const response = await walletSDK.admissionProof(keys, wallet, data, { ...session, sessionChallenge: challenge });
                    return {
                        wallMs: performance.now() - start, legacyMs: response.ms, timings: response.timings ?? globalThis.baselinePhases,
                        cores: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory, isolated: crossOriginIsolated,
                        resources: performance.getEntriesByType("resource").map(entry => ({
                            file: new URL(entry.name).pathname, durationMs: entry.duration, bytes: entry.encodedBodySize
                        })).filter(entry => entry.file.startsWith("/params/") || entry.file === "/snark.min.js"),
                        calldata: [response.a, response.b, response.c, response.signals]
                    };
                }, { fixture, challenge });
                for (const extension of ["wasm", "zkey"]) {
                    const loads = sample.resources.filter(entry => entry.file.endsWith("." + extension));
                    assert.equal(loads.length, isBaseline || iteration === 0 ? 1 : 0, "unexpected parameter transfer");
                    if (!isBaseline) assert.equal(sample.timings[extension + "CacheHit"], iteration !== 0);
                }
                if (mode === "candidate-single" || mode === "candidate-blocked") assert.equal(sample.timings.mode, "single");
                const { calldata, ...measurements } = sample;
                const [a,b,c,signals] = calldata;
                assert.equal(signals.length, 9);
                const expected = [input.holderRoot, input.recordRoot, input.validityRoot, input.policyTag,
                    input.scope, input.nullifier, input.threshold, input.deadline, challenge];
                assert.deepEqual(signals.map(BigInt), expected.map(BigInt));
                proofs.push({ signals: signals.map(v => BigInt(v).toString()), proof: { protocol: "groth16", curve: "bn128",
                    pi_a: [...a, "1"], pi_b: [[b[0][1], b[0][0]], [b[1][1], b[1][0]], ["1","0"]], pi_c: [...c,"1"] } });
                results.push({ context: ctx, iteration, ...measurements });
                console.error(mode, ctx, iteration, Math.round(sample.wallMs), "ms");
            }
        } finally { await context.close(); }
    }
    const verificationKey = await zKey.exportVerificationKey(zkeyFile);
    for (const { signals, proof } of proofs) assert(await groth16.verify(verificationKey, signals, proof));
    writeFileSync(resolve(output), JSON.stringify({
        mode, browser: browser.version(), node: process.version, platform: process.platform + "/" + process.arch,
        circuit: "PrivateAdmission", cpu: cpus()[0]?.model, wasmBytes: wasm.length, zkeyBytes: zkey.length,
        wasmSha256: digest(wasm), zkeySha256: digest(zkey), checkedProofs: proofs.length,
        snarkjs: "0.7.6", contexts, warmRunsPerContext: repeats, results
    }, null, 2) + "\n", { flag: "wx" });
} finally {
    await browser?.close();
    await new Promise(resolve => endpoint.close(resolve));
    const curve = await getCurveFromName("bn128");
    await curve.terminate();
}
