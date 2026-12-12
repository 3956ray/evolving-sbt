// Wallet-side only. Network access is limited to fetching the public prover
// and parameter files. The caller submits only the returned public proof.
import { LeanIMT } from "@zk-kit/lean-imt";
import { LiveTree, composeAdmissionWitness } from "../admission-witness.mjs";
import { hashPair, hashTriple, hashRecord } from "../web/admission-hash.mjs";
export { createKeys } from "../web/admission-hash.mjs";

let loading;
async function prover() {
    if (globalThis.snarkjs?.groth16) return globalThis.snarkjs;
    if (!loading) {
        loading = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "/snark.min.js";
            script.onload = () => globalThis.snarkjs?.groth16
                ? resolve(globalThis.snarkjs) : reject(Error("证明组件未正常加载"));
            script.onerror = () => reject(Error("无法加载证明组件"));
            document.head.append(script);
        }).catch(error => { loading = undefined; throw error; });
    }
    return loading;
}

const parameters = new Map();

// A cache miss loads these public assets once per circuit per page. Failed
// requests can be retried. No witness, proof or eligibility is cached here.
async function parameter(url) {
    const start = performance.now();
    const cacheHit = parameters.has(url);
    if (!cacheHit) {
        const bytes = fetch(url).then(async response => {
            if (!response.ok) throw Error("无法加载出证参数 " + url);
            return new Uint8Array(await response.arrayBuffer());
        }).catch(error => { parameters.delete(url); throw error; });
        parameters.set(url, bytes);
    }
    return { bytes: await parameters.get(url), ms: performance.now() - start, cacheHit };
}

let workerSupport;
function supportsPool() {
    // ffjavascript selects the hardware concurrency itself. Avoid the per-core worker allocation
    // (up to 64) on high-core-count or small-memory devices.
    const cores = navigator.hardwareConcurrency;
    if (typeof Worker !== "function" || !Number.isInteger(cores) || cores < 4 || cores > 16 ||
        (navigator.deviceMemory && navigator.deviceMemory < 4)) return Promise.resolve(false);
    if (!workerSupport) workerSupport = new Promise(resolve => {
        let worker, url, timer;
        function done(ok) {
            clearTimeout(timer);
            worker?.terminate();
            if (url) URL.revokeObjectURL(url);
            resolve(ok);
        }
        try {
            // The pinned browser backend also uses blob workers. Their CSP
            // failure may be asynchronous; check before initializing its pool.
            const checkWasm = "WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])).then(()=>postMessage(1),()=>postMessage(0))";
            url = URL.createObjectURL(new Blob([checkWasm], { type: "application/javascript" }));
            worker = new Worker(url);
            worker.onmessage = event => done(event.data === 1);
            worker.onerror = event => { event.preventDefault(); done(false); };
            timer = setTimeout(() => done(false), 1500);
        } catch { done(false); }
    });
    return workerSupport;
}

async function generate(name, witness, expectedSignals, timing) {
    const resolveRuntime = async () => {
        const start = performance.now();
        const api = await prover();
        return { api, ms: performance.now() - start };
    };
    const started = performance.now();
    const [runtime, wasm, zkey, workers] = await Promise.all([
        resolveRuntime(), parameter("/params/" + name + ".wasm"), parameter("/params/" + name + ".zkey"),
        name === "PrivateAdmission" && supportsPool()
    ]);
    const wtns = { type: "mem" };
    // These are the same two public operations used by snarkjs.fullProve.
    const witnessStart = performance.now();
    await runtime.api.wtns.calculate(witness, wasm.bytes, wtns);
    const proveStart = performance.now();
    let proof, publicSignals;
    try {
        ({ proof, publicSignals } = await runtime.api.groth16.prove(zkey.bytes, wtns, undefined, { singleThread: !workers }));
    } finally {
        wtns.data?.fill(0);
    }
    const serializeStart = performance.now();
    if (publicSignals.length !== expectedSignals.length ||
        !expectedSignals.every((value, i) => BigInt(value) === BigInt(publicSignals[i]))) {
        throw Error("证明公开输入与本次请求不一致");
    }
    const [a,b,c,signals] = JSON.parse("[" + await runtime.api.groth16.exportSolidityCallData(proof, publicSignals) + "]");
    const end = performance.now();
    const timings = { snapshotMs: timing.snapshotMs, composeMs: timing.composeMs, runtimeMs: runtime.ms,
        wasmMs: wasm.ms, wasmCacheHit: wasm.cacheHit, zkeyMs: zkey.ms, zkeyCacheHit: zkey.cacheHit,
        witnessMs: proveStart - witnessStart, proveMs: serializeStart - proveStart, serializeMs: end - serializeStart,
        totalMs: end - timing.start, mode: workers ? "workers" : "single", isolated: globalThis.crossOriginIsolated === true };
    return { a, b, c, signals, ms: Math.round(end - started), timings };
}

export function commitmentForKeys(keys) {
    return hashTriple(1n, keys.nk, keys.trap).toString();
}

export async function bindingProof(keys, context) {
    const start = performance.now();
    const bindingContext = BigInt(context);
    const commitment = commitmentForKeys(keys);
    const bindingResponse = hashTriple(6n, keys.nk, bindingContext);
    return generate("HolderBind", { nk: keys.nk, trap: keys.trap, commitment, bindingContext, bindingResponse },
        [commitment, bindingContext, bindingResponse], { start, snapshotMs: 0, composeMs: performance.now() - start });
}

// Rebuild all three trees from the same public snapshot downloaded by every
// wallet. No token- or holder-indexed request is sent to the service.
export function restorePublicSnapshot(data) {
    const holderTree = new LeanIMT(hashPair);
    const archive = new LeanIMT(hashPair);
    const live = new LiveTree(hashPair);
    const holders = new Map(), records = new Map(), statuses = new Map();
    const policyTag = BigInt(data.policyTag);
    for (const entry of data.bindings) {
        holders.set(BigInt(entry.holder), holderTree.size);
        holderTree.insert(BigInt(entry.leaf));
    }
    for (const raw of data.records) {
        const token = BigInt(raw.tokenId), holder = BigInt(raw.holder);
        const index = Number(raw.recordIndex), ordinal = Number(raw.expOrdinal);
        if (!records.has(token)) records.set(token, new Map());
        const history = records.get(token);
        if (index !== history.size || index > 31 || !Number.isInteger(ordinal) || ordinal < 0 || ordinal > 31) {
            throw Error("归档记录的槽位无效");
        }
        const until = BigInt(raw.validUntil);
        const metadata = BigInt(index) | (BigInt(ordinal) << 5n) | (until << 10n);
        history.set(index, { holder, recordIndex: index, expOrdinal: ordinal, validUntil: until, position: archive.size });
        archive.insert(hashRecord(policyTag, token, holder, metadata));
    }
    for (const raw of data.statuses) {
        const token = BigInt(raw.tokenId), word = BigInt(raw.word);
        statuses.set(token, word);
        live.put(Number(token - 1n), word === 0n ? 0n : hashTriple(4n, token, word));
    }
    const holderRoot = holderTree.root ?? 0n, recordRoot = archive.root ?? 0n;
    if (holderRoot !== BigInt(data.holderRoot) || recordRoot !== BigInt(data.recordRoot) ||
        live.root !== BigInt(data.validityRoot)) throw Error("本地重建的树根与公开快照不匹配");
    return { holderRoot, recordRoot, validityRoot: live.root, holderTree, archive, live,
        holders, records, statuses, policyTag };
}

function selectRecords(snapshot, wallet, session) {
    const token = BigInt(wallet.tokenId), deadline = BigInt(session.deadline);
    const word = snapshot.statuses.get(token) ?? 0n;
    const namespaceExpiry = (word >> 1n) & ((1n << 64n) - 1n);
    if (!(word & 1n) || (namespaceExpiry !== 0n && namespaceExpiry < deadline)) {
        throw Error("凭证当前不可用于本次请求");
    }
    const threshold = Number(session.threshold);
    if (threshold !== 1 && threshold !== 2) throw Error("门槛必须为一或二");
    const versions = ((word >> 65n) | (word >> 97n)) & ((1n << 32n) - 1n);
    const experiences = word >> 129n;
    const history = snapshot.records.get(token) ?? new Map();
    const candidates = wallet.indices ?? Array.from(history.keys());
    const selected = [], ordinals = new Set();
    for (const index of candidates) {
        const entry = history.get(Number(index));
        if (!entry || entry.holder !== BigInt(wallet.address) ||
            (entry.validUntil !== 0n && entry.validUntil < deadline) ||
            ((versions >> BigInt(index)) & 1n) || ((experiences >> BigInt(entry.expOrdinal)) & 1n) ||
            ordinals.has(entry.expOrdinal)) continue;
        ordinals.add(entry.expOrdinal);
        selected.push(index);
        if (selected.length === threshold) break;
    }
    if (selected.length !== threshold) throw Error("当前有效且互异的贡献不足，无法为本次请求出证");
    return selected;
}

export async function admissionProof(keys, wallet, publicSnapshot, session) {
    const start = performance.now();
    const snapshot = restorePublicSnapshot(publicSnapshot);
    const composeStart = performance.now();
    if (BigInt(session.policyTag) !== snapshot.policyTag) throw Error("请求的策略与快照不一致");
    const nullifier = hashTriple(5n, keys.nk, BigInt(session.scope));
    const indices = selectRecords(snapshot, wallet, session);
    const input = composeAdmissionWitness(snapshot, { ...keys, holder: wallet.address, tokenId: wallet.tokenId, indices },
        session, nullifier);
    return generate("PrivateAdmission", input, [input.holderRoot, input.recordRoot, input.validityRoot,
        input.policyTag, input.scope, input.nullifier, input.threshold, input.deadline, input.sessionChallenge],
        { start, snapshotMs: composeStart - start, composeMs: performance.now() - composeStart });
}
