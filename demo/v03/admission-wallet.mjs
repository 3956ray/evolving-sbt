// Local holder SDK. Public sources are read by contract and block range only.
// Selecting a holder, token, or contribution never makes an RPC request.
import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { LeanIMT } from "@zk-kit/lean-imt";
import { buildPoseidon } from "circomlibjs";
import { groth16 } from "snarkjs";
import { composeAdmissionWitness, LiveTree } from "./admission-witness.mjs";

const poseidon = await buildPoseidon();
const hash = (...inputs) => poseidon.F.toObject(poseidon(inputs));
const hashPair = (left, right) => hash(left, right);

// The same wallet seed recovers its opening across SBT reissuance. Event,
// entrance, and token identifiers never enter this derivation.
export function deriveAdmissionKeys(seed) {
    assert.ok(seed instanceof Uint8Array && seed.length === 32, "expected a 32-byte wallet seed");
    const derive = purpose => {
        const bytes = hkdfSync("sha256", seed, "ERC8498-private-admission-v0.3", purpose, 31);
        return BigInt("0x" + Buffer.from(bytes).toString("hex"));
    };
    return { nk: derive("nullifier-key"), trap: derive("commitment-trapdoor") };
}

export const bindingCommitment = (nk, trap) => hash(1n, nk, trap);

// fromBlock must cover all three contracts' event history, e.g. their earliest
// deployment block. Pin every query and root read to a single chain snapshot.
export async function syncAdmissionState(holderRegistry, state, fromBlock = 0, toBlock = "latest") {
    const provider = state.runner.provider;
    const head = await provider.getBlock(toBlock);
    assert.ok(head, "snapshot block unavailable");
    const tag = { blockTag: head.number };
    const [policyTag, holderRoot, recordRoot, validityRoot] = await Promise.all([
        state.policyTag(tag), holderRegistry.currentRoot(tag), state.currentRecordRoot(tag), state.currentValidityRoot(tag)
    ]);
    const snapshot = {
        blockNumber: head.number, policyTag, holderRoot, recordRoot, validityRoot,
        holderTree: new LeanIMT(hashPair), archive: new LeanIMT(hashPair), live: new LiveTree(hashPair),
        holders: new Map(), records: new Map(), statuses: new Map()
    };
    for (let start = fromBlock; start <= head.number; start += 2000) {
        const end = Math.min(start + 1999, head.number);
        const [bindings, records, updates] = await Promise.all([
            holderRegistry.queryFilter(holderRegistry.filters.HolderBound(), start, end),
            state.queryFilter(state.filters.RecordArchived(), start, end),
            state.queryFilter(state.filters.ValidityUpdated(), start, end)
        ]);
        for (const { args: [holder, commitment, leaf, root] } of bindings) {
            const key = BigInt(holder);
            assert.equal(hash(2n, key, commitment), leaf, "holder leaf mismatch");
            assert.ok(!snapshot.holders.has(key), "duplicate holder binding");
            snapshot.holders.set(key, snapshot.holderTree.size);
            snapshot.holderTree.insert(leaf);
            assert.equal(snapshot.holderTree.root, root, "holder root mismatch");
        }
        for (const { args: [tokenId, holder, recordIndex, expOrdinal, validUntil, leaf, root] } of records) {
            const packed = recordIndex | (expOrdinal << 5n) | (validUntil << 10n);
            assert.equal(hash(3n, policyTag, tokenId, BigInt(holder), packed), leaf, "record leaf mismatch");
            if (!snapshot.records.has(tokenId)) snapshot.records.set(tokenId, new Map());
            const history = snapshot.records.get(tokenId);
            assert.equal(Number(recordIndex), history.size, "incomplete record history");
            history.set(Number(recordIndex), { holder, recordIndex, expOrdinal, validUntil, position: snapshot.archive.size });
            snapshot.archive.insert(leaf);
            assert.equal(snapshot.archive.root, root, "archive root mismatch");
        }
        for (const { args: [tokenId, statusWord, leaf, root] } of updates) {
            assert.equal(statusWord === 0n ? 0n : hash(4n, tokenId, statusWord), leaf, "validity leaf mismatch");
            snapshot.statuses.set(tokenId, statusWord);
            snapshot.live.put(Number(tokenId - 1n), leaf);
            assert.equal(snapshot.live.root, root, "validity root mismatch");
        }
    }
    assert.equal(snapshot.holderTree.root ?? 0n, holderRoot);
    assert.equal(snapshot.archive.root ?? 0n, recordRoot);
    assert.equal(snapshot.live.root, validityRoot);
    assert.equal((await provider.getBlock(head.number)).hash, head.hash, "snapshot block changed; resync");
    return snapshot;
}

// Public input to every wallet, independent of the requesting holder or session.
// Arrays are ordered as inserted by the public source; no wallet secrets or
// preselected personal paths are serialized.
export function serializeAdmissionSnapshot(snapshot) {
    const bindings = [];
    const bindingLeaves = snapshot.holderTree.leaves;
    for (const [holder, position] of snapshot.holders) {
        bindings[position] = { holder: String(holder), leaf: String(bindingLeaves[position]) };
    }
    const records = [];
    for (const [tokenId, history] of snapshot.records) {
        for (const record of history.values()) {
            records[record.position] = { tokenId: String(tokenId), holder: String(record.holder),
                recordIndex: Number(record.recordIndex), expOrdinal: Number(record.expOrdinal),
                validUntil: String(record.validUntil) };
        }
    }
    return {
        blockNumber: snapshot.blockNumber, policyTag: String(snapshot.policyTag), holderRoot: String(snapshot.holderRoot),
        recordRoot: String(snapshot.recordRoot), validityRoot: String(snapshot.validityRoot), bindings, records,
        statuses: Array.from(snapshot.statuses, ([tokenId, word]) => ({ tokenId: String(tokenId), word: String(word) }))
    };
}

export function createAdmissionWitness(snapshot, wallet, session) {
    return composeAdmissionWitness(snapshot, wallet, session, hash(5n, wallet.nk, session.scope));
}

async function prove(paramsDir, name, witness, publicKeys) {
    const start = performance.now();
    const { proof, publicSignals } = await groth16.fullProve(witness,
        path.join(paramsDir, name + "_js", name + ".wasm"), path.join(paramsDir, "dev.zkey"));
    const ms = performance.now() - start;
    assert.deepEqual(publicSignals.map(BigInt), publicKeys.map(k => BigInt(witness[k])));
    const args = JSON.parse("[" + await groth16.exportSolidityCallData(proof, publicSignals) + "]");
    return { args, ms };
}

export function proveBinding(paramsDir, nk, trap, bindingContext) {
    const commitment = bindingCommitment(nk, trap);
    const bindingResponse = hash(6n, nk, bindingContext);
    return prove(paramsDir, "HolderBind", { nk, trap, commitment, bindingContext, bindingResponse },
        ["commitment", "bindingContext", "bindingResponse"]);
}

export function proveAdmission(paramsDir, witness) {
    return prove(paramsDir, "PrivateAdmission", witness, [
        "holderRoot", "recordRoot", "validityRoot", "policyTag", "scope", "nullifier",
        "threshold", "deadline", "sessionChallenge"
    ]);
}
// The gate recovers the five remaining Groth16 inputs from its own signed context.
export function rootsAndNullifier(signals) {
    return [signals[0], signals[1], signals[2], signals[5]];
}
