// Synthetic material only: reconstruct the same statement for both benchmark variants.
import { LeanIMT } from "@zk-kit/lean-imt";
import { buildPoseidon } from "circomlibjs";
import { bindingCommitment, createAdmissionWitness } from "./admission-wallet.mjs";

const poseidon = await buildPoseidon();
const hash = (...inputs) => poseidon.F.toObject(poseidon(inputs));
const pair = (left, right) => hash(left, right);
const holder = 33n, token = 65535n, policyTag = 71n, nk = 17n, trap = 23n;
export const deadline = 500n;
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

export function witness({
    nsUntil = 0n, recUntil = 0n, secondToken = token, secondIndex = 1n, secondOrdinal = 1n,
    threshold = 2, sessionChallenge = 83n, superseded = 0n, revokedClaim = 0n, revokedExp = 0n
} = {}) {
    const word = 1n | (nsUntil << 1n) | (superseded << 65n) | (revokedClaim << 97n) | (revokedExp << 129n);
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
    history.set(Number(secondIndex), append(secondToken, secondIndex, secondOrdinal, recUntil));

    const snapshot = {
        holderTree, archive, holderRoot: holderTree.root, recordRoot: archive.root, validityRoot: live.root, live,
        holders: new Map([[holder, 2]]), records: new Map([[token, history]]), statuses: new Map([[token, word]])
    };
    return createAdmissionWitness(snapshot, { holder, tokenId: token, nk, trap, indices: threshold === 1 ? [secondIndex] : [0n, secondIndex] },
        { scope: 37n, policyTag, threshold, deadline, sessionChallenge });
}
