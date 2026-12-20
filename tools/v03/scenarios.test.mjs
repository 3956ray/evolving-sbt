// Offline consistency checks for the synthetic inputs. No proof or receipt is
// synthesized here. D1–D6 require their own end-to-end evidence in M2/M3.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { ERRORS } from './abi.mjs';
import { SIGNALS } from './codec.mjs';
import matrix from '../../spec/v03/acceptance.json' with { type: 'json' };
import data from '../../vectors/v03/admission.json' with { type: 'json' };
import keys from '../../vectors/v03/keys.json' with { type: 'json' };
import baseline from '../../vectors/v03/baseline.json' with { type: 'json' };

const [alice, bob] = data.holders.map(x => x.row);
const [d3, d6] = data.scenarios;
const view = name => data.views.find(x => x.name === name);
const [north, south] = baseline.sessions;
const deadline = BigInt(north.message.deadline);
const policy = north.expected.policyTag;
const differences = (a, b) => a.flatMap((v, i) => v === b[i] ? [] : [i]);

// Decode using bit positions directly, independently of the state word encoder.
function usable({ tokenId, statusWord }, record, until = deadline) {
  const state = BigInt(statusWord);
  const covers = expiry => !BigInt(expiry) || BigInt(expiry) >= until;
  const bit = i => (state >> BigInt(i)) & 1n;
  const namespaceExpiry = BigInt.asUintN(64, state >> 1n);
  return state >= 0n && state < 2n ** 161n && bit(0) === 1n &&
    tokenId === record.tokenId && covers(namespaceExpiry) && covers(record.recordValidUntil) &&
    !bit(65 + record.recordIndex) && !bit(97 + record.recordIndex) && !bit(129 + record.expOrdinal);
}

function qualifies(live, pair, threshold, holder = alice) {
  const [a, b] = pair;
  if (pair.length !== 2 || !pair.every(r => r.holder === holder.holder &&
      r.policyTag === policy && usable(live, r))) return false;
  if (threshold === 1) return isDeepStrictEqual(a, b);
  return threshold === 2 && a.recordIndex !== b.recordIndex && a.expOrdinal !== b.expOrdinal;
}

test('D1 fixture checks require one subject, credential, policy and distinct experiences', () => {
  const pair = d6.records.slice(0, 2).map(x => x.row);
  const live = d6.before.row;
  const [a, b] = pair;
  assert.equal(qualifies(live, pair, 2), true);
  assert.equal(qualifies(live, pair, 2, bob), false);
  const bobPair = pair.map(row => ({ ...row, holder: bob.holder }));
  assert.equal(qualifies(live, bobPair, 2, bob), true);
  assert.equal(qualifies(live, bobPair, 2, alice), false);
  for (const patch of [{ tokenId: 2 }, { policyTag: '1' }, { holder: bob.holder },
    { recordIndex: 0 }, { expOrdinal: 0 }]) {
    assert.equal(qualifies(live, [a, { ...b, ...patch }], 2), false);
  }
  assert.equal(qualifies(live, [a, a], 2), false);
  assert.equal(qualifies(live, [a, a], 1), true);
  assert.equal(qualifies(live, [a, b], 1), false);
  assert.equal(qualifies(live, pair, 3), false);
});

test('D2 / D4 two entrances change only digest, a separate benefit has a distinct N', () => {
  const { signals: first } = view('D3.north');
  const { signals: second } = view('D3.south');
  assert.deepEqual(differences(first, second), [8]);
  assert.equal(first[0], keys.entries[0].N);
  assert.notEqual(first[0], keys.entries.at(-1).N);
  for (const k of ['entranceId', 'nonce', 'relayer']) assert.notEqual(north.message[k], south.message[k]);
  const { signals: workshop } = view('D3.workshop');
  assert.notEqual(first[0], workshop[0]);
  assert.notEqual(first[5], workshop[5]);
  assert.equal(workshop[6], '1');
  assert.equal(first[6], '2');
  assert.equal(first[1], workshop[1]);
  assert.equal(first[2], workshop[2]);
});

test('D3 32 slots preserve e(B)=1, revocation changes only bit 130 and invalidates all B versions', () => {
  const { before, after, records, recordCount, revision } = d3;
  assert.deepEqual([recordCount, revision, before.seq, after.seq], [32, 33, 31, 32]);
  assert.equal(records.length, recordCount);
  assert.equal(BigInt(before.row.statusWord), 1n | (0x7ffffffen << 65n));
  assert.equal(BigInt(before.row.statusWord) ^ BigInt(after.row.statusWord), 1n << 130n);
  assert.notEqual(before.path.root, after.path.root);
  for (const [i, { row }] of records.entries()) {
    assert.equal(row.recordIndex, i);
    assert.equal(row.expOrdinal, i ? 1 : 0);
    assert.equal(usable(before.row, row), i === 0 || i === 31);
    assert.equal(usable(after.row, row), i === 0);
  }
  for (const j of [0, 1, 31]) assert.equal(qualifies(after.row, [records[0].row, records[j].row], 2), false);
  assert.equal(qualifies(after.row, [records[0].row, records[0].row], 1), true);
});

test('D6 previously AB, previously AC and fresh AC share all nine final public values', () => {
  const oldAB = view('D6.AB');
  const oldAC = view('D6.AC');
  assert.deepEqual(oldAB.slots, [0, 1]);
  assert.deepEqual(oldAC.slots, [0, 2]);
  assert.deepEqual(oldAB.signals, oldAC.signals);
  assert.equal(qualifies(d6.after.row, oldAB.slots.map(i => d6.records[i].row), 2), false);
  assert.equal(qualifies(d6.after.row, oldAC.slots.map(i => d6.records[i].row), 2), true);
  for (const name of ['AB', 'AC', 'fresh']) {
    const current = view('D6.after.' + name);
    assert.deepEqual(current.slots, [0, 2]);
    assert.deepEqual(differences(oldAB.signals, current.signals), [3]);
    assert.deepEqual(current.signals, view('D6.after.fresh').signals);
    assert.equal(current.signals[0], keys.entries[0].N);
  }
});

test('all eight views refer to matching, usable, reconstructible witnesses', () => {
  assert.equal(data.views.length, 8);
  assert.equal(new Set(data.views.map(x => x.name)).size, 8);
  assert.equal(alice.commitment, keys.entries[0].commitment);
  assert.equal(bob.commitment, keys.entries.at(-1).commitment);
  for (const { name, scenario, slots, phase, signals } of data.views) {
    const s = data.scenarios.find(x => x.name === scenario);
    assert.equal(signals.length, 9);
    assert.deepEqual(signals.slice(1, 5), [data.holders[0].path.root, s.archiveRoot, s[phase].path.root, policy]);
    assert.equal(signals[7], String(deadline));
    const paths = slots.map(i => s.archived.find(x => x.row.recordIndex === i));
    for (const [idx, { row, path }] of paths.entries()) {
      assert.deepEqual(row, s.records[slots[idx]].row);
      assert.equal(path.root, s.archiveRoot);
    }
    if (signals[6] === '1') assert.deepEqual(paths[0], paths[1]);
    assert.equal(qualifies(s[phase].row, paths.map(x => x.row), Number(signals[6])), true, name);
  }
});

test('X03 / X08 distinguish claim, experience, activity and both deadline boundaries', () => {
  const b = d3.records.at(-1).row;
  const check = (bits, record = b) => usable({ tokenId: 1, statusWord: bits }, record);
  assert.equal(check(1n | (1n << 98n)), true); // B1 withdrawn, B31 valid
  for (const bit of [96n, 128n, 130n, 161n]) assert.equal(check(1n | (1n << bit)), false);
  assert.equal(check(0n), false);
  for (const expiry of [0n, deadline - 1n, deadline, deadline + 1n]) {
    assert.equal(check(1n | (expiry << 1n)), expiry !== deadline - 1n);
    assert.equal(check(1n, { ...b, recordValidUntil: expiry }), expiry !== deadline - 1n);
  }
});

test('the matrix maps 118 distinct expectations to owners and covers the gate error vocabulary', () => {
  const groups = [...Array.from({ length: 6 }, (_, i) => 'D' + (i + 1)),
    ...Array.from({ length: 13 }, (_, i) => 'X' + String(i + 1).padStart(2, '0'))];
  assert.deepEqual(matrix.map(x => x.id), groups);
  const cases = matrix.flatMap(g => g.cases);
  assert.equal(new Set(cases.map(c => c.id)).size, 118);
  const errors = new Set();
  for (const group of matrix) {
    assert.match(group.task, /^M[0-4]-\d\d$/);
    assert.ok(group.snapshot && group.title && group.evidence);
    for (const [i, c] of group.cases.entries()) {
      assert.equal(c.id, group.id + '.' + String(i + 1).padStart(2, '0'));
      assert.ok(c.label && c.change && c.layer && c.expect);
      assert.match(c.delta, /^(0000|1111)$/);
      if (c.layer === 'gate') assert.ok(ERRORS.includes(c.expect), c.id);
      if (ERRORS.includes(c.expect)) {
        assert.equal(c.delta, '0000', c.id);
        errors.add(c.expect);
      }
    }
  }
  assert.deepEqual(errors, new Set(ERRORS));
  assert.deepEqual(matrix.filter(x => x.task.startsWith('M0')).map(x => x.id), ['X01']);
  assert.deepEqual(matrix.find(x => x.id === 'X07').cases.slice(0, 9).map(x => x.label), SIGNALS.PrivateAdmission);
  assert.deepEqual(matrix.find(x => x.id === 'X06').cases.slice(2).map(x => x.label), ['账户', '登记表', '链', 'C']);
});
