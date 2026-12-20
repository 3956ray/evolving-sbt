import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEPTH, FR, FP, SIGNALS, encodePoints, field, fixtureKeys, hash, inWindow, leaf, pack,
  restoreFixture, scalar, signalValues, tokenIndex, uint } from './codec.mjs';
import { SparseTree, open } from './tree.mjs';
import base from '../../vectors/v03/baseline.json' with { type: 'json' };
import trees from '../../vectors/v03/trees.json' with { type: 'json' };
import keys from '../../vectors/v03/keys.json' with { type: 'json' };
import abi from '../../vectors/v03/abi.json' with { type: 'json' };

test('canonical inputs distinguish Fr, Fp and high 248-bit encodings', () => {
  assert.equal(field(2n ** 256n - 1n), 2n ** 248n - 1n);
  assert.equal(field('0x0100'), 1n);
  assert.equal(field('0x01ff'), 1n);
  assert.equal(scalar(FR - 1n), FR - 1n);
  for (const n of [FR, -1, '1e10', '01', '1.5', 2 ** 53, true, null]) assert.throws(() => scalar(n));
  assert.throws(() => hash('COMMIT', FR, 1), /Fr/);
  assert.throws(() => hash('RECORD', 1, 2), /arity/);
  const points = structuredClone(abi.source);
  points.pi_a[0] = String(FP - 1n);
  assert.equal(encodePoints(points).a[0], FP - 1n);
  points.pi_b[1][0] = String(FP);
  assert.throws(() => encodePoints(points), /Fp/);
  assert.deepEqual(encodePoints(abi.source).b, [[4n, 3n], [6n, 5n]]);
});

test('one-at-a-time ABI signal changes touch only the requested index', () => {
  for (const [circuit, names] of Object.entries(SIGNALS)) {
    const values = (circuit === 'HolderBind' ? abi.holder : abi.signals).map(BigInt);
    const input = Object.fromEntries(names.map((name, i) => [name, values[i]]));
    assert.deepEqual(signalValues(circuit, input), values);
    for (const [i, k] of names.entries()) {
      const replacement = k === 'threshold' ? 1n : values[i] + 1n;
      const changed = signalValues(circuit, { ...input, [k]: replacement });
      assert.deepEqual(changed, values.with(i, replacement));
      let bound = FR;
      if (['policyTag', 'scope', 'bindingContext', 'sessionDigestField'].includes(k)) bound = 2n ** 248n;
      if (k === 'threshold') bound = 3n;
      if (k === 'deadline') bound = 2n ** 64n;
      assert.throws(() => signalValues(circuit, { ...input, [k]: bound }));
    }
    assert.throws(() => signalValues(circuit, { ...input, tokenId: 1 }), /SignalSet/);
    delete input[names[0]];
    assert.throws(() => signalValues(circuit, input), /SignalSet/);
  }
});

test('unwritten, future, over-window and overflow sequences fail independently', () => {
  for (const k of ['H', 'A']) {
    const max = 2 ** DEPTH[k];
    assert.equal(inWindow(k, 0, 0), false);
    assert.equal(inWindow(k, 2, 1), false);
    assert.equal(inWindow(k, 1, 64), true);
    assert.equal(inWindow(k, 1, 65), false);
    assert.equal(inWindow(k, max, max), true);
    assert.throws(() => inWindow(k, max + 1, max + 1), /TreeCapacity/);
  }
  assert.throws(() => inWindow('V', 1, 1));
  assert.equal(tokenIndex(1), 0);
  assert.equal(tokenIndex(65536), 65535);
  for (const n of [0, 65537]) assert.throws(() => tokenIndex(n), /TokenCapacity/);
});

for (const t of trees.instances) test('tree ' + t.kind + ' / edge paths, bad directions, bad siblings and capacity', () => {
  const kind = t.kind;
  const empty = new SparseTree(kind);
  assert.equal(empty.root, BigInt(t.emptyRoot));
  assert.throws(() => empty.path(0), /EmptyLeaf/);
  for (const [i, { row, path }] of t.paths.entries()) {
    assert.equal(path.index, i ? 2 ** t.depth - 1 : 0);
    assert.equal(open(kind, row, path), BigInt(path.root));
    const mutated = structuredClone(path);
    mutated.bits[0] ^= 1;
    assert.throws(() => open(kind, row, mutated), /WrongDirection/);
    mutated.bits[0] = path.bits[0];
    mutated.siblings[0] = String(BigInt(mutated.siblings[0]) + 1n);
    assert.throws(() => open(kind, row, mutated), /WrongRoot/);
    mutated.siblings.pop();
    assert.throws(() => open(kind, row, mutated));
    assert.throws(() => empty.put(t.firstInvalidIndex, row), /uint/);
    assert.equal(empty.root, BigInt(t.emptyRoot));
  }
  const { row } = t.paths[0];
  empty.put(0, row);
  if (kind === 'V') {
    assert.throws(() => empty.put(1, row));
    assert.throws(() => empty.put(0, { ...row, statusWord: 2n ** 161n }), /uint161/);
    assert.notEqual(empty.root, BigInt(t.emptyRoot), 'inactive leaf is still present');
  } else assert.throws(() => empty.put(0, row), /Overwrite/);
});

test('holders and archived content must match source nonzero constraints', () => {
  for (const t of trees.instances.slice(0, 2)) {
    const row = t.paths[0].row;
    assert.throws(() => leaf(t.kind, { ...row, holder: 0 }), /ZeroHolder/);
    assert.throws(() => leaf(t.kind, { ...row, holder: 1n << 160n }), /uint160/);
  }
  assert.throws(() => leaf('A', { ...trees.instances[1].paths[0].row, contentHash: '0x' + '00'.repeat(32) }),
    /ZeroContentHash/);
});

test('non-palindromic sparse path and both sibling directions', () => {
  const t = new SparseTree('A');
  const sample = trees.instances[1].paths[0].row;
  t.put(5, sample);
  t.put(4, { ...sample, recordIndex: 1, expOrdinal: 1 });
  const path = t.path(5);
  assert.deepEqual(t.path(5n), path);
  assert.deepEqual(t.path('5'), path);
  assert.deepEqual(path.bits.slice(0, 5), [1, 0, 1, 0, 0]);
  assert.equal(open('A', sample, path), t.root);
  assert.throws(() => open('A', sample, { ...path, index: 4 }), /WrongDirection/);
  assert.throws(() => leaf('A', { ...sample, recordIndex: 32 }), /uint5/);
  assert.throws(() => leaf('A', { ...sample, expOrdinal: 1 }), /experience/);
  assert.throws(() => leaf('A', { ...sample, recordValidUntil: 2n ** 64n }), /uint64/);
});

test('all 161 bits are accounted for without overlap or high-bit truncation', () => {
  const all = base.statusWords.find(w => w.id === 'allBits');
  assert.equal(pack(all), 2n ** 161n - 1n);
  const empty = { ...base.statusWords[0], active: 0 };
  for (const [key, width, start] of [['active', 1, 0], ['namespaceValidUntil', 64, 1],
    ['supersededMask', 32, 65], ['revokedClaimMask', 32, 97], ['revokedExpMask', 32, 129]]) {
    for (let i = 0; i < width; i++) {
      assert.equal(pack({ ...empty, [key]: 1n << BigInt(i) }), 1n << BigInt(start + i));
    }
    assert.throws(() => pack({ ...empty, [key]: 1n << BigInt(width) }));
  }
  assert.throws(() => uint(1n << 161n, 161));
});

test('recovery preserves original binding, all fixed-key scope comparisons are explicit', () => {
  const [k] = keys.entries;
  assert.equal((k.payload.length - 2) / 2, 141);
  const recovered = restoreFixture(k.payload, k.context, k.commitment);
  assert.equal(hash('NULLIFIER', recovered.nk.value, k.scope), BigInt(k.N));
  assert.deepEqual(keys.fixedKey.map(x => x.sameAsNorth),
    [true, true, true, true, true, false, false, false, false]);
  assert.ok(keys.fixedKey.every(x => (x.N === k.N) === x.sameAsNorth));
  for (const other of keys.entries.slice(1)) {
    assert.notEqual(k.nk.value, other.nk.value);
    assert.notEqual(k.trap.value, other.trap.value);
    assert.throws(() => restoreFixture(k.payload, other.context, k.commitment), /BindingMismatch/);
  }
  assert.notEqual(k.nk.value, k.trap.value);
  assert.throws(() => restoreFixture(k.payload, k.context, 0), /BindingMismatch/);
  assert.throws(() => fixtureKeys('0x' + '00'.repeat(32), k.context), /SeedLengthOrZero/);
  assert.throws(() => restoreFixture(k.payload.slice(0, -2), k.context, k.commitment), /BackupLength/);
  for (const pos of [0, 4, 5, 37, 57, 77, 109, 140]) {
    const data = Buffer.from(k.payload.slice(2), 'hex');
    data[pos] ^= 1;
    assert.throws(() => restoreFixture('0x' + data.toString('hex'), k.context, k.commitment),
      /BackupVersion|BindingMismatch/);
  }
});
