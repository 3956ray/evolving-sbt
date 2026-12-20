import { Replay } from './replay.ts';
import { PublicReader, StopAndResync, check, quantity, sameHeads } from './rpc.ts';
import type { Deployment, Header, Observed, Pinning, Transport } from './rpc.ts';

export { StopAndResync };
export type { Deployment, Header, Observed, Transport };
export interface Snapshot extends Observed {
  block: Header;
  rolledBack: number;
  replayed: number;
}

/// In-memory chain journal. A caller can reuse an instance for incremental sync or rebuild
/// using just a trusted deployment and the public chain. Materials are locked while syncing.
export class StateSync {
  readonly #reader: PublicReader;
  readonly #state: Replay;
  readonly #batch: number;
  readonly #start: bigint;
  #busy = false;
  #verified?: Snapshot;

  constructor(config: Deployment, send: Transport, options: { batch?: number; pin?: Pinning } = {}) {
    this.#reader = new PublicReader(config, send, options.pin ?? 'hash');
    this.#state = new Replay(this.#reader.config);
    this.#batch = options.batch ?? 64;
    this.#start = BigInt(config.chain.startBlock);
    check(Number.isSafeInteger(this.#batch) && this.#batch > 0 && this.#batch <= 1024, 'InvalidBatch');
  }

  get ready() { return !this.#busy && this.#verified !== undefined; }

  snapshot(): Snapshot {
    check(this.ready && this.#verified, 'NoCurrentSnapshot');
    return structuredClone(this.#verified);
  }

  checkpoint(height: bigint) {
    check(this.ready && height >= this.#start && height <= this.#state.tip!.number, 'CheckpointUnavailable');
    return this.#state.checkpoint(Number(height - this.#start));
  }

  material(holder: string, tokenId: bigint) {
    check(this.ready && this.#verified?.usesEnabled, 'MaterialsUnavailable');
    return this.#state.material(holder.toLowerCase(), tokenId);
  }

  async #commonAncestor(target: Header) {
    const old = this.#state;
    // Prefix equality is monotonic on a canonical parent chain. Probe only public heights.
    let lo = 0, hi = Math.min(old.length, Number(target.number - this.#start + 1n));
    const same = async (len: number) => {
      const cached = old.checkpoint(len - 1).block;
      return (await this.#reader.header(cached.number)).hash === cached.hash;
    };
    if (!hi || await same(hi)) return hi;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (await same(mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  async #batchAt(from: bigint, to: bigint) {
    const reader = this.#reader;
    const heights = Array.from({ length: Number(to - from + 1n) }, (_, i) => from + BigInt(i));
    const [logs, headers] = await Promise.all([
      reader.logs(from, to), Promise.all(heights.map(height => reader.header(height))),
    ]);
    let cursor = 0;
    for (const block of headers) {
      if (block.number === this.#start) check(block.hash === reader.config.chain.startBlockHash, 'StartBlockChanged');
      const first = cursor;
      while (cursor < logs.length && quantity(logs[cursor]!.blockNumber) === block.number) ++cursor;
      this.#state.block(block, logs.slice(first, cursor));
    }
    check(cursor === logs.length, 'UnexpectedLogOrderOrRange');
  }

  async sync(): Promise<Snapshot> {
    check(!this.#busy, 'SyncInProgress');
    this.#busy = true;
    this.#verified = undefined;
    const state = this.#state;
    let keep = state.length;
    try {
      const r = this.#reader;
      await r.ensureChain();
      const target = await r.header('latest');
      check(target.number >= this.#start, 'BeforeStart');
      check((await r.header(this.#start)).hash === r.config.chain.startBlockHash, 'StartBlockChanged');
      keep = await this.#commonAncestor(target);
      const rolledBack = state.length - keep;
      state.rewind(keep);
      for (let from = this.#start + BigInt(keep); from <= target.number; from += BigInt(this.#batch)) {
        const end = from + BigInt(this.#batch - 1);
        await this.#batchAt(from, end > target.number ? target.number : end);
      }
      check(state.tip?.hash === target.hash, 'ChangedTip');
      const actual = await r.observe(target);
      check(sameHeads(actual, state.heads()), 'HeadsMismatch');
      await r.ensureChain();
      this.#verified = { ...actual, block: target, rolledBack, replayed: state.length - keep };
      return structuredClone(this.#verified);
    } catch (error) {
      // Keep only the previously checked, still-common prefix. A later retry re-fetches the rest.
      state.rewind(keep);
      if (error instanceof StopAndResync) throw error;
      throw new StopAndResync('UnreadablePublicState');
    } finally {
      this.#busy = false;
    }
  }
}
