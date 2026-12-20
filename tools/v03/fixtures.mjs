import assert from 'node:assert/strict';
import { id, toBeHex } from 'ethers';
import { DEPTH, DOMAIN, SESSION, SIGNALS, TAGS, encodeSession, fixtureKeys, hash, inWindow,
  pack, restoreFixture, signalValues } from './codec.mjs';
import { SparseTree, open } from './tree.mjs';

export const asJSON = value => JSON.stringify(value,
  (_, x) => typeof x === 'bigint' ? x.toString() : x, 2) + '\n';

function historicalSamples(base, cfg) {
  const { baseContext: b, eip712, publicSignalOrder, sessions, statusWords, historicalWindows } = base;
  assert.equal(base.version, 'v0.3-M0-candidate.1');
  assert.deepEqual(publicSignalOrder, SIGNALS);
  assert.deepEqual(eip712.typeStrings, { domain: DOMAIN, session: SESSION });
  assert.deepEqual(eip712.hashes, { EIP712Domain: id(DOMAIN), Session: id(SESSION),
    name: id(cfg.admission.domainName), version: id(cfg.admission.domainVersion) });
  assert.equal(b.credential, cfg.source.credential);
  assert.equal(b.registry, cfg.source.holderRegistry);
  assert.equal(b.policyId, cfg.source.policyId);
  assert.equal(b.namespace, cfg.source.namespace);
  assert.equal(b.admissionContract, cfg.admission.admissionContract);
  assert.equal(String(b.chainId), cfg.chain.chainId);
  for (const [k, order] of Object.entries(SIGNALS)) assert.deepEqual(cfg.circuits[k].publicSignals, order);
  assert.equal(cfg.admission.threshold, 2);
  for (const [i, { entranceId, relayer }] of cfg.admission.entrances.entries()) {
    const { domain, message } = sessions[i];
    assert.deepEqual(domain, { name: cfg.admission.domainName, version: cfg.admission.domainVersion,
      chainId: b.chainId, verifyingContract: b.admissionContract });
    assert.deepEqual({ entranceId, relayer, eventId: cfg.admission.eventId, benefitId: cfg.admission.benefitId,
      deadline: 2000000000 + cfg.admission.maxSessionSeconds, nonce: message.nonce }, message);
  }
  assert.deepEqual([sessions.length, statusWords.length, historicalWindows.length], [9, 7, 4]);
  for (const s of sessions) {
    assert.deepEqual(JSON.parse(asJSON(encodeSession(b, s))), s.expected, s.id);
  }
  for (const w of statusWords) {
    assert.equal(String(pack(w)), w.statusWordDecimal, w.id);
    assert.equal(toBeHex(pack(w), 32), w.statusWordHex, w.id);
  }
  for (const x of historicalWindows) {
    const h = inWindow('H', 5, 5 + x.holderFurtherWrites);
    const a = inWindow('A', 5, 5 + x.archiveFurtherWrites);
    assert.equal(h, x.holderAccepted);
    assert.equal(a, x.archiveAccepted);
    assert.equal(!h ? 'UnknownHolderRoot' : !a ? 'UnknownArchiveRoot' : 'acceptHistoricalRoots',
      x.expectedFirstResult);
  }
}

function keySamples({ baseContext, sessions }) {
  const { chainId, registry, holder } = baseContext;
  const seed = '0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const other = '0x' + '42'.repeat(20);
  const context = { chainId, registry, holder };
  const variants = [
    ['primary', context, seed],
    ['otherAccount', { ...context, holder: other }, seed],
    ['otherRegistry', { ...context, registry: other }, seed],
    ['otherChain', { ...context, chainId: chainId + 1 }, seed],
    ['bob', { ...context, holder: other }, '0x' + '7d'.repeat(32)],
  ];
  const entries = variants.map(([name, ctx, material]) => {
    const keys = fixtureKeys(material, ctx);
    const recovered = restoreFixture(keys.payload, ctx, keys.commitment);
    assert.deepEqual(keys, recovered);
    const { bindingContext, scope } = encodeSession({ ...baseContext, ...ctx },
      { ...sessions[0], domain: { ...sessions[0].domain, chainId: ctx.chainId } });
    return { name, context: ctx, seed: material, ...keys, scope,
      N: hash('NULLIFIER', recovered.nk.value, scope),
      signals: signalValues('HolderBind', { C: keys.commitment, bindingContext }) };
  });
  assert.equal(new Set(entries.map(x => x.commitment)).size, variants.length);
  const fixedKey = sessions.map(s => {
    const n = hash('NULLIFIER', entries[0].nk.value, s.expected.scope);
    const same = n === entries[0].N;
    assert.equal(same, s.sameNullifierExpectedWithSameKey);
    assert.equal(same, s.sameScopeAsNorth);
    return { id: s.id, scope: s.expected.scope, N: n, sameAsNorth: same };
  });
  return { purpose: 'PUBLIC deterministic fixtures. Never import as real keys. fixedKey isolates scope changes.',
    entries, fixedKey };
}

function boundaries(keys, policyTag) {
  const { commitment, context: { holder } } = keys.entries[0];
  const instances = Object.keys(DEPTH).map(kind => {
    const depth = DEPTH[kind];
    const zeroTree = new SparseTree(kind);
    const paths = [0, 2 ** depth - 1].map(index => {
      const t = new SparseTree(kind);
      const row = {
        H: { holder, commitment },
        A: { policyTag, tokenId: index ? 65536 : 1, holder, recordIndex: index ? 31 : 0,
          expOrdinal: index ? 1 : 0, recordValidUntil: index ? 2n ** 64n - 1n : 0n,
          contentHash: id('ERC8498/v03/fixture/boundary/' + index) },
        V: { tokenId: index + 1, statusWord: index ? 2n ** 161n - 1n : 0n },
      }[kind];
      t.put(index, row);
      const path = t.path(index);
      assert.equal(open(kind, row, path), t.root);
      return { row, path };
    });
    return { kind, depth, emptyLevels: zeroTree.zeros, emptyRoot: zeroTree.root, paths,
      firstInvalidIndex: 2 ** depth };
  });
  return { purpose: 'Independent sparse index fixtures, all other leaves empty. Not insertion histories.',
    tags: TAGS, instances };
}

function checkedPath(t, index, row) {
  const path = t.path(index);
  assert.equal(open(t.kind, row, path), t.root);
  return { row, path };
}

// Produce only Merkle witnesses. Real authorized transitions and their receipts
// are M1/M3 tests. In D3 all corrected versions keep B's original ordinal.
function scenario(name, owner, policyTag, deadline) {
  const count = name === 'D3' ? 32 : 3;
  const a = new SparseTree('A');
  const v = new SparseTree('V');
  const records = [];
  let superseded = 0n;
  let liveWrites = 0;
  const status = revoked => pack({ active: 1, namespaceValidUntil: 0, supersededMask: superseded,
    revokedClaimMask: 0, revokedExpMask: revoked ? 2 : 0 });
  function writeLive(revoked) {
    const row = { tokenId: 1, statusWord: status(revoked) };
    v.put(0, row);
    liveWrites++;
    return row;
  }
  let current = writeLive(false);
  for (let i = 0; i < count; ++i) {
    const e = name === 'D3' && i > 0 ? 1 : i;
    const label = name === 'D3' && i > 0 ? 'B' + i : 'ABC'[i];
    const row = { policyTag, tokenId: 1, holder: owner, recordIndex: i, expOrdinal: e,
      recordValidUntil: i ? 0 : deadline, contentHash: id('ERC8498/v03/fixture/' + label) };
    records.push({ label, row, newRoot: a.put(i, row) });
    if (i !== e) {
      superseded |= 1n << BigInt(i - 1);
      current = writeLive(false);
    }
  }
  const before = { ...checkedPath(v, 0, current), seq: liveWrites };
  const withdrawn = writeLive(true);
  const after = { ...checkedPath(v, 0, withdrawn), seq: liveWrites };
  assert.notEqual(after.path.root, before.path.root);
  assert.equal(after.row.statusWord ^ before.row.statusWord, 2n << 129n);
  const archived = [0, 1, count - 1].map(i => checkedPath(a, i, records[i].row));
  return { name, revision: count + 1, recordCount: count, archiveRoot: a.root,
    records, archived, before, after };
}

function admissionSamples(base, keys) {
  const { sessions, baseContext, statusWords } = base;
  const [north, south] = sessions;
  const { policyTag } = north.expected;
  const primary = keys.entries[0];
  const h = new SparseTree('H');
  const people = [primary, keys.entries.at(-1)].map(k => ({ holder: k.context.holder, commitment: k.commitment }));
  people.forEach((row, i) => h.put(i, row));
  const holders = people.map((row, i) => checkedPath(h, i, row));
  const scenarios = ['D3', 'D6'].map(kind =>
    scenario(kind, primary.context.holder, policyTag, north.message.deadline));
  assert.equal(scenarios[0].before.row.statusWord, pack(statusWords[2]));
  assert.equal(scenarios[0].after.row.statusWord, pack(statusWords[3]));
  const workshop = { id: 'workshop', domain: sessions.find(s => s.id === 'newContract').domain,
    message: { ...sessions.find(s => s.id === 'newBenefit').message, nonce: toBeHex(116, 16) } };
  workshop.expected = encodeSession(baseContext, workshop);
  const views = [];
  function view(name, scenarioId, phase, slots, session) {
    const state = scenarios.find(s => s.name === scenarioId);
    const { scope, sessionDigestField } = session.expected;
    const threshold = session.id === 'workshop' ? 1 : 2;
    const signals = signalValues('PrivateAdmission', {
      nullifier: hash('NULLIFIER', primary.nk.value, scope), holderRoot: h.root,
      archiveRoot: state.archiveRoot, validityRoot: state[phase].path.root,
      policyTag, scope, threshold, deadline: session.message.deadline, sessionDigestField,
    });
    views.push({ name, scenario: scenarioId, phase, session: session.id, slots, signals });
  }
  view('D3.north', 'D3', 'before', [0, 31], north);
  view('D3.south', 'D3', 'before', [0, 31], south);
  view('D3.workshop', 'D3', 'after', [0, 0], workshop);
  view('D6.AB', 'D6', 'before', [0, 1], north);
  view('D6.AC', 'D6', 'before', [0, 2], north);
  for (const from of ['AB', 'AC', 'fresh']) view('D6.after.' + from, 'D6', 'after', [0, 2], north);
  return { purpose: 'Synthetic private witness inputs for encoding only. Never send scenarios or slots to a gate.',
    holders, scenarios, workshop, views };
}

export function samples(base, cfg) {
  historicalSamples(base, cfg);
  const keys = keySamples(base);
  const trees = boundaries(keys, base.sessions[0].expected.policyTag);
  const admission = admissionSamples(base, keys);
  return { keys, trees, admission };
}
