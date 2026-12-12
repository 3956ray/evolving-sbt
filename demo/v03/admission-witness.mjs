const HOLDER_DEPTH = 16;
const RECORD_DEPTH = 20;
const LIVE_DEPTH = 16;

// A fixed-depth tree with implicit, prehashed empty subtrees. Updating one
// leaf touches its ancestors only, even for a large, sparsely issued token ID.
export class LiveTree {
    constructor(hashPair) {
        this.hashPair = hashPair;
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
        if (!Number.isInteger(index) || index < 0 || index >= 2 ** LIVE_DEPTH) throw Error("invalid validity-tree index");
        this.levels[0].set(index, leaf);
        for (let level = 0; level < LIVE_DEPTH; level++) {
            const leftIndex = index & ~1;
            const parent = this.hashPair(this.node(level, leftIndex), this.node(level, leftIndex + 1));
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
    if (siblings.length > maxDepth) throw Error("path exceeds circuit depth");
    const used = Array.from({ length: maxDepth }, (_, level) => Number(level < siblings.length));
    const right = used.map((_, level) => (index >> level) & 1);
    return { siblings: [...siblings, ...Array(maxDepth - siblings.length).fill(0n)], right, used };
}

export function composeAdmissionWitness(snapshot, wallet, session, nullifier) {
    const holder = BigInt(wallet.holder);
    const tokenId = BigInt(wallet.tokenId);
    const enrollment = snapshot.holders.get(holder);
    if (enrollment === undefined) throw Error("holder not registered in the shared snapshot");
    const holderPath = leanPath(snapshot.holderTree, enrollment, HOLDER_DEPTH);
    const indices = wallet.indices.map(Number);
    if (indices.length !== 1 && indices.length !== 2) throw Error("expected one or two history indices");
    if (indices.length === 1) indices.push(indices[0]);
    const records = indices.map(index => {
        const record = snapshot.records.get(tokenId)?.get(index);
        if (!record) throw Error("record missing from the shared snapshot");
        return record;
    });
    const paths = records.map(record => leanPath(snapshot.archive, record.position, RECORD_DEPTH));
    return {
        holderRoot: snapshot.holderRoot, recordRoot: snapshot.recordRoot, validityRoot: snapshot.validityRoot,
        policyTag: session.policyTag, scope: session.scope, threshold: session.threshold,
        sessionChallenge: session.sessionChallenge, deadline: session.deadline,
        nullifier,
        holder, tokenId, nk: wallet.nk, trap: wallet.trap,
        holderSiblings: holderPath.siblings, holderRight: holderPath.right, holderUsed: holderPath.used,
        statusWord: snapshot.statuses.get(tokenId) ?? 0n, validitySiblings: snapshot.live.path(Number(tokenId - 1n)),
        recordIndex: records.map(r => r.recordIndex), expOrdinal: records.map(r => r.expOrdinal),
        recordUntil: records.map(r => r.validUntil), recordSiblings: paths.map(p => p.siblings),
        recordRight: paths.map(p => p.right), recordUsed: paths.map(p => p.used)
    };
}
