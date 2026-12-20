import { isHexString } from 'ethers';
import { scalar, tokenIndex, uint } from '../../tools/v03/codec.mjs';
import { SparseTree } from '../../tools/v03/tree.mjs';
import { check, events, quantity, tagOf } from './rpc.ts';
import type { Deployment, Header, Heads, RawLog } from './rpc.ts';

type HolderRow = { index: number; holder: string; commitment: bigint };
type LiveRow = { tokenId: bigint; statusWord: bigint };
export type ArchiveRow = {
  index: number; policyTag: bigint; tokenId: bigint; holder: string;
  recordIndex: number; expOrdinal: number; recordValidUntil: bigint; contentHash: string;
};
type Undo = { tree: 'H'; holder: string } | { tree: 'A'; id: bigint }
  | { tree: 'V'; id: bigint; previous?: bigint };
type Pending = { tx: string; id: bigint; word: bigint };
type Checkpoint = { block: Header; heads: Heads; undo: Undo[] };

const mask32 = (1n << 32n) - 1n;
const expiryMask = (1n << 65n) - 2n;
const bit = (i: number) => 1n << BigInt(i);

// Rewind a single newly inserted leaf without rebuilding unaffected branches.
function erase(tree: SparseTree, index: number) {
  let pos = index;
  tree.layers[0]!.delete(pos);
  for (let level = 0; level < tree.depth; ++level) {
    const child = tree.layers[level]!;
    const parent = tree.layers[level + 1]!;
    pos = Math.floor(pos / 2);
    const left = pos * 2;
    if (!child.has(left) && !child.has(left + 1)) parent.delete(pos);
    else parent.set(pos, tree.parent(tree.at(level, left), tree.at(level, left + 1)));
  }
}

function validateLive(rows: ArchiveRow[], old: bigint | undefined, word: bigint) {
  if (old === undefined) {
    check((word & 1n) === 1n && word >> 65n === 0n, 'InvalidInitialization');
    return;
  }
  const delta = old ^ word;
  check(delta !== 0n, 'RedundantLiveWrite');
  if (delta === 1n) return;
  if ((delta & ~expiryMask) === 0n) {
    const before = old & expiryMask;
    check(before > 0n && (word & expiryMask) > before, 'InvalidExtension');
    return;
  }
  // Outside a pending correction, the only permitted mask update adds one revocation.
  check(delta >> 97n !== 0n && (delta & (delta - 1n)) === 0n && (word & delta) !== 0n, 'InvalidMask');
  const pos = delta.toString(2).length - 1;
  if (pos < 129) check(pos - 97 < rows.length, 'MissingClaim');
  else check(rows[pos - 129]?.expOrdinal === pos - 129, 'MissingExperience');
}

export class Replay {
  readonly #deployment: Deployment;
  readonly #tag: bigint;
  readonly #h = new SparseTree('H');
  readonly #a = new SparseTree('A');
  readonly #v = new SparseTree('V');
  readonly #holders = new Map<string, HolderRow>();
  readonly #records = new Map<bigint, ArchiveRow[]>();
  readonly #words = new Map<bigint, bigint>();
  readonly #journal: Checkpoint[] = [];
  #count = 0;
  #updates = 0n;

  constructor(config: Deployment) {
    this.#deployment = config;
    this.#tag = tagOf(config);
  }

  heads(): Heads {
    return { H: { seq: BigInt(this.#holders.size), root: this.#h.root },
      A: { seq: BigInt(this.#count), root: this.#a.root },
      V: { seq: this.#updates, root: this.#v.root } };
  }

  get tip() { return this.#journal.at(-1)?.block; }
  get length() { return this.#journal.length; }
  checkpoint(index: number) {
    const { block, heads } = this.#journal[index]!;
    return structuredClone({ block, heads });
  }

  #apply(log: RawLog, pending: Pending | undefined, undo: Undo[]): Pending | undefined {
    const event = events.parseLog(log);
    check(event, 'UnknownTopic');
    const encoded = events.encodeEventLog(event.fragment, event.args);
    check(encoded.data === log.data && encoded.topics.length === log.topics.length
      && encoded.topics.every((v, i) => v === log.topics[i]), 'InvalidEventEncoding');
    const s = this.#deployment.source;
    const { name, args: x } = event;
    check(log.address === (name === 'HolderBound' ? s.holderRegistry : s.namespaceState), 'WrongEmitter');
    if (pending) check(name === 'ValidityUpdated' && pending.tx === log.transactionHash, 'MissingCorrection');
    if (name === 'HolderBound') {
      const index = this.#holders.size;
      const holder = x.holder.toLowerCase();
      check(x.index === BigInt(index) && x.seq === x.index + 1n, 'HolderSequence');
      check(!this.#holders.has(holder), 'DuplicateBinding');
      const row = { index, holder, commitment: scalar(x.commitment) };
      const root = this.#h.put(index, row);
      this.#holders.set(holder, row);
      undo.push({ tree: 'H', holder });
      check(root === x.newRoot, 'HolderRootMismatch');
      return;
    }

    check(x.policyTag === this.#tag, 'WrongPolicyTag');
    const id: bigint = x.tokenId;
    const slot = tokenIndex(id);
    const before = this.#words.get(id);
    const rows = this.#records.get(id) ?? [];
    if (name === 'RecordArchived') {
      check(x.index === BigInt(this.#count) && x.seq === x.index + 1n, 'ArchiveSequence');
      check(before !== undefined && (before & 1n) === 1n, 'InactiveArchiveSource');
      const i = Number(uint(x.recordIndex, 5)), e = Number(uint(x.expOrdinal, 5));
      const holder = x.holder.toLowerCase();
      check(i === rows.length && e <= i && (i === 0 || rows[0]!.holder === holder), 'RecordOrder');
      let expected: Pending | undefined;
      if (e !== i) {
        check(rows[e]?.expOrdinal === e, 'MissingOriginal');
        const prior = rows.findLast(row => row.expOrdinal === e)!;
        const replaced = bit(65 + prior.recordIndex);
        check((before & replaced) === 0n, 'AlreadySuperseded');
        expected = { tx: log.transactionHash, id, word: before | replaced };
      }
      const row: ArchiveRow = { index: this.#count, policyTag: this.#tag, tokenId: id, holder,
        recordIndex: i, expOrdinal: e, recordValidUntil: x.recordValidUntil, contentHash: x.contentHash };
      const root = this.#a.put(this.#count, row);
      ++this.#count;
      rows.push(row);
      this.#records.set(id, rows);
      undo.push({ tree: 'A', id });
      check(root === x.newRoot, 'ArchiveRootMismatch');
      return expected;
    }

    check(name === 'ValidityUpdated' && x.seq === this.#updates + 1n, 'ValiditySequence');
    const word = uint(x.statusWord, 161);
    if (pending) check(pending.id === id && pending.word === word, 'CorrectionMismatch');
    else validateLive(rows, before, word);
    const row: LiveRow = { tokenId: id, statusWord: word };
    const root = this.#v.put(slot, row);
    ++this.#updates;
    this.#words.set(id, word);
    undo.push({ tree: 'V', id, previous: before });
    check(root === x.newRoot, 'ValidityRootMismatch');
    return;
  }

  block(block: Header, logs: RawLog[]) {
    const parent = this.tip;
    if (parent) check(block.number === parent.number + 1n && block.parentHash === parent.hash, 'BrokenParent');
    const undo: Undo[] = [];
    let pending: Pending | undefined;
    let txIndex = -1n, index = -1n, tx = '';
    const transactions = new Set<string>();
    try {
      for (const log of logs) {
        check((log.removed === undefined || log.removed === false) && quantity(log.blockNumber) === block.number
          && log.blockHash === block.hash && isHexString(log.transactionHash, 32)
          && log.transactionHash === log.transactionHash.toLowerCase(), 'OrphanLog');
        const nextTx = quantity(log.transactionIndex), next = quantity(log.logIndex);
        check(next > index && nextTx >= txIndex
          && (nextTx === txIndex) === (tx === log.transactionHash), 'LogOrder');
        if (nextTx !== txIndex) {
          check(!transactions.has(log.transactionHash), 'LogOrder');
          transactions.add(log.transactionHash);
        }
        txIndex = nextTx;
        index = next;
        tx = log.transactionHash;
        pending = this.#apply(log, pending, undo);
      }
      check(!pending, 'MissingCorrection');
      this.#journal.push({ block, heads: this.heads(), undo });
    } catch (err) {
      this.#undo(undo);
      throw err;
    }
  }

  #undo(changes: Undo[]) {
    for (let i = changes.length - 1; i >= 0; --i) {
      const c = changes[i]!;
      if (c.tree === 'H') {
        erase(this.#h, this.#holders.get(c.holder)!.index);
        this.#holders.delete(c.holder);
      } else if (c.tree === 'A') {
        erase(this.#a, --this.#count);
        const rows = this.#records.get(c.id)!;
        rows.pop();
        if (!rows.length) this.#records.delete(c.id);
      } else {
        --this.#updates;
        const slot = tokenIndex(c.id);
        if (c.previous === undefined) {
          erase(this.#v, slot);
          this.#words.delete(c.id);
        } else {
          this.#v.put(slot, { tokenId: c.id, statusWord: c.previous });
          this.#words.set(c.id, c.previous);
        }
      }
    }
  }

  rewind(length: number) {
    check(Number.isSafeInteger(length) && length >= 0 && length <= this.length, 'CheckpointBounds');
    while (this.length > length) this.#undo(this.#journal.pop()!.undo);
  }

  // Local, public leaves and authentication paths for the next stage. No network operations.
  material(holder: string, tokenId: bigint) {
    const binding = this.#holders.get(holder);
    const rows = this.#records.get(tokenId) ?? [];
    const word = this.#words.get(tokenId);
    if (!binding || !rows.length || rows[0]!.holder !== holder || word === undefined) return;
    return {
      holder: { ...binding, path: this.#h.path(binding.index) },
      records: rows.map(row => ({ ...row, path: this.#a.path(row.index) })),
      live: { tokenId, statusWord: word, path: this.#v.path(tokenIndex(tokenId)) },
      masks: { superseded: (word >> 65n) & mask32, claims: (word >> 97n) & mask32, experiences: word >> 129n },
    };
  }
}
