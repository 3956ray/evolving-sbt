import assert from 'node:assert/strict';
import { DEPTH, hash, leaf, scalar, tokenIndex, uint } from './codec.mjs';

// A sparse vector builder. It also supports isolated last-index fixtures, which
// do not imply that a real append-only tree can skip directly to its last leaf.
export class SparseTree {
  constructor(kind) {
    assert(Object.hasOwn(DEPTH, kind));
    this.kind = kind;
    this.depth = DEPTH[kind];
    this.layers = Array.from({ length: this.depth + 1 }, () => new Map());
    this.zeros = [0n];
    for (let level = 0; level < this.depth; level++) {
      this.zeros.push(this.parent(this.zeros[level], this.zeros[level]));
    }
  }

  parent(left, right) {
    return hash('NODE_' + this.kind, left, right);
  }

  at(level, index) {
    return this.layers[level].get(index) ?? this.zeros[level];
  }

  get root() {
    return this.at(this.depth, 0);
  }

  put(index, record) {
    let pos = Number(uint(index, this.depth));
    if (this.kind === 'V') assert.equal(pos, tokenIndex(record.tokenId));
    else assert(!this.layers[0].has(pos), 'Overwrite');
    this.layers[0].set(pos, leaf(this.kind, record));
    for (let level = 0; level < this.depth; level++) {
      pos >>= 1;
      const left = this.at(level, pos * 2);
      const right = this.at(level, pos * 2 + 1);
      this.layers[level + 1].set(pos, this.parent(left, right));
    }
    return this.root;
  }

  path(index) {
    let pos = Number(uint(index, this.depth));
    index = pos;
    assert(this.layers[0].has(pos), 'EmptyLeaf');
    const siblings = [];
    const bits = [];
    for (let level = 0; level < this.depth; level++) {
      siblings.push(this.at(level, pos ^ 1));
      bits.push(pos & 1);
      pos >>= 1;
    }
    return { index, bits, siblings, leaf: this.at(0, index), root: this.root };
  }
}

export function open(kind, record, path) {
  const depth = DEPTH[kind];
  let pos = Number(uint(path.index, depth));
  if (kind === 'V') assert.equal(pos, tokenIndex(record.tokenId), 'WrongLiveIndex');
  assert.equal(path.bits.length, depth);
  assert.equal(path.siblings.length, depth);
  let v = leaf(kind, record);
  assert.equal(v, scalar(path.leaf), 'WrongLeaf');
  for (let k = 0; k < depth; k++) {
    const side = pos & 1;
    assert.equal(path.bits[k], side, 'WrongDirection');
    const peer = scalar(path.siblings[k]);
    v = hash('NODE_' + kind, side ? peer : v, side ? v : peer);
    pos >>= 1;
  }
  assert.equal(v, scalar(path.root), 'WrongRoot');
  return v;
}
