// Local holder SDK. Public sources are read by contract and block range only.
// Selecting a holder, token, or contribution never makes an RPC request.
import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { LeanIMT } from "@zk-kit/lean-imt";
import { buildPoseidon } from "circomlibjs";
import { groth16 } from "snarkjs";

const poseidon = await buildPoseidon();
const hash = (...inputs) => poseidon.F.toObject(poseidon(inputs));
const hashPair = (left, right) => hash(left, right);
const HOLDER_DEPTH = 16;
const RECORD_DEPTH = 20;
const LIVE_DEPTH = 16;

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

// A fixed-depth tree with implicit, prehashed empty subtrees. Updating one
// leaf touches its ancestors only, even for a large, sparsely issued token ID.
class LiveTree {
    constructor() {
        this.empty = [0n];
        this.levels = Array.from({ length: LIVE_DEPTH + 1 }, () => new Map());
        for (let level = 0; level < LIVE_DEPTH; level++) {
            this.empty.push(hashPair(this.empty[level], this.empty[level]));
        }
    }

    node(level, index) {
        return this.levels[level].get(index) ?? this.empty[level];
    }

    get root() {
        return this.node(LIVE_DEPTH, 0);
    }

    put(index, leaf) {
        assert.ok(Number.isInteger(index) && index >= 0 && index < 2 ** LIVE_DEPTH);
        this.levels[0].set(index, leaf);
        for (let level = 0; level < LIVE_DEPTH; level++) {
            const leftIndex = index & ~1;
            const parent = hashPair(this.node(level, leftIndex), this.node(level, leftIndex + 1));
            index >>= 1;
            this.levels[level + 1].set(index, parent);
        }
    }

    path(index) {
        const siblings = [];
        for (let level = 0; level < LIVE_DEPTH; level++) {
            siblings.push(this.node(level, index ^ 1));
            index >>= 1;
        }
        return siblings;
    }
}

function leanPath(tree, position, maxDepth) {
    const { siblings, index } = tree.generateProof(position);
    assert.ok(siblings.length <= maxDepth);
    const used = Array.from({ length: maxDepth }, (_, level) => Number(level < siblings.length));
    const right = used.map((_, level) => (index >> level) & 1);
    return { siblings: [...siblings, ...Array(maxDepth - siblings.length).fill(0n)], right, used };
}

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
        holderTree: new LeanIMT(hashPair), archive: new LeanIMT(hashPair), live: new LiveTree(),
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
            history.set(Number(recordIndex), { recordIndex, expOrdinal, validUntil, position: snapshot.archive.size });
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

export function createAdmissionWitness(snapshot, wallet, session) {
    const holder = BigInt(wallet.holder);
    const tokenId = BigInt(wallet.tokenId);
    const enrollment = snapshot.holders.get(holder);
    assert.notEqual(enrollment, undefined, "holder not registered in the shared snapshot");
    const holderPath = leanPath(snapshot.holderTree, enrollment, HOLDER_DEPTH);
    const indices = wallet.indices.map(Number);
    assert.ok(indices.length === 1 || indices.length === 2, "expected one or two history indices");
    if (indices.length === 1) indices.push(indices[0]);
    const records = indices.map(index => {
        const record = snapshot.records.get(tokenId)?.get(index);
        assert.ok(record, "record missing from the shared snapshot");
        return record;
    });
    const paths = records.map(record => leanPath(snapshot.archive, record.position, RECORD_DEPTH));
    return {
        holderRoot: snapshot.holderRoot, recordRoot: snapshot.recordRoot, validityRoot: snapshot.validityRoot,
        policyTag: session.policyTag, scope: session.scope, threshold: session.threshold,
        sessionChallenge: session.sessionChallenge, deadline: session.deadline,
        nullifier: hash(5n, wallet.nk, session.scope),
        holder, tokenId, nk: wallet.nk, trap: wallet.trap,
        holderSiblings: holderPath.siblings, holderRight: holderPath.right, holderUsed: holderPath.used,
        statusWord: snapshot.statuses.get(tokenId) ?? 0n, validitySiblings: snapshot.live.path(Number(tokenId - 1n)),
        recordIndex: records.map(r => r.recordIndex), expOrdinal: records.map(r => r.expOrdinal),
        recordUntil: records.map(r => r.validUntil), recordSiblings: paths.map(p => p.siblings),
        recordRight: paths.map(p => p.right), recordUsed: paths.map(p => p.used)
    };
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
