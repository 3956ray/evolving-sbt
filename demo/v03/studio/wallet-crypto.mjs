// Wallet-side only. Network access is limited to fetching the public prover
// and parameter files. The caller submits only the returned public proof.
import { LeanIMT } from "@zk-kit/lean-imt";
import { LiveTree, composeAdmissionWitness } from "../admission-witness.mjs";
import { hashPair, hashTriple, hashRecord } from "../web/admission-hash.mjs";
export { createKeys } from "../web/admission-hash.mjs";

let loading;
async function prover() {
    if (globalThis.snarkjs?.groth16) return globalThis.snarkjs.groth16;
    if (!loading) {
        loading = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "/snark.min.js";
            script.onload = () => globalThis.snarkjs?.groth16
                ? resolve(globalThis.snarkjs.groth16) : reject(Error("证明组件未正常加载"));
            script.onerror = () => reject(Error("无法加载证明组件"));
            document.head.append(script);
        }).catch(error => { loading = undefined; throw error; });
    }
    return loading;
}

async function generate(name, witness, expectedSignals) {
    const groth16 = await prover();
    const started = performance.now();
    const { proof, publicSignals } = await groth16.fullProve(witness,
        "/params/" + name + ".wasm", "/params/" + name + ".zkey", undefined, undefined, { singleThread: true });
    if (publicSignals.length !== expectedSignals.length ||
        !expectedSignals.every((value, i) => BigInt(value) === BigInt(publicSignals[i]))) {
        throw Error("证明公开输入与本次请求不一致");
    }
    const [a,b,c,signals] = JSON.parse("[" + await groth16.exportSolidityCallData(proof, publicSignals) + "]");
    return { a, b, c, signals, ms: Math.round(performance.now() - started) };
}

export function commitmentForKeys(keys) {
    return hashTriple(1n, keys.nk, keys.trap).toString();
}

export async function bindingProof(keys, context) {
    const bindingContext = BigInt(context);
    const commitment = commitmentForKeys(keys);
    const bindingResponse = hashTriple(6n, keys.nk, bindingContext);
    return generate("HolderBind", { nk: keys.nk, trap: keys.trap, commitment, bindingContext, bindingResponse },
        [commitment, bindingContext, bindingResponse]);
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
    const snapshot = restorePublicSnapshot(publicSnapshot);
    if (BigInt(session.policyTag) !== snapshot.policyTag) throw Error("请求的策略与快照不一致");
    const nullifier = hashTriple(5n, keys.nk, BigInt(session.scope));
    const indices = selectRecords(snapshot, wallet, session);
    const input = composeAdmissionWitness(snapshot, { ...keys, holder: wallet.address, tokenId: wallet.tokenId, indices },
        session, nullifier);
    return generate("PrivateAdmission", input, [input.holderRoot, input.recordRoot, input.validityRoot,
        input.policyTag, input.scope, input.nullifier, input.threshold, input.deadline, input.sessionChallenge]);
}
