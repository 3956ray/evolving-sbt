// M1 measurements use individual mined transactions with cold storage access in a fresh local VM.
// The fixture verifier is tested only for wiring. No result here measures Groth16 or gate admission.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { id, getBytes, keccak256 } from 'ethers';
import { deployProfile, withChain, gasLimit, chainId, ns, row, artifact } from './test/local.mjs';
import { StateSync } from './sync.ts';
import { events } from './rpc.ts';

const out = new URL('../../reports/v03/m1.json', import.meta.url);
const show = o => JSON.stringify(o, (_, x) => typeof x === 'bigint' ? x.toString() : x, 2) + '\n';
const word = n => '0x' + n.toString(16);
const names = ['H', 'A', 'V'];
const key = o => keccak256(Buffer.from(show(o)));
const head = ([seq, root]) => ({ seq, root });

async function onChainSizes(p) {
  const addresses = {
    PoseidonBN254: p.hashes.target, RoundConstants: await p.hashes.roundConstants(),
    NamespaceFactory: await p.sbt.factory(), EvolvingSBTV03: p.sbt.target,
    HolderBindingRegistry: p.h.target, ZkNamespaceState: p.av.target,
    ContributionRevocationRegistryV03: p.r.target,
  };
  const codes = {};
  for (const [name, addr] of Object.entries(addresses)) {
    const code = await p.rpc('eth_getCode', [addr, 'latest']);
    const runtime = getBytes(code).length;
    const blob = artifact(name, name === 'RoundConstants' ? 'PoseidonBN254' : name);
    const args = blob.abi.find(x => x.type === 'constructor')?.inputs ?? [];
    assert(args.every(x => ['bytes32', 'address'].includes(x.type)));
    const init = getBytes(blob.bytecode.object).length + args.length * 32;
    if (name === 'RoundConstants') assert.equal(runtime, 1 + 680 * 32);
    else assert.equal(runtime, getBytes(blob.deployedBytecode.object).length);
    assert(init > 0 && init <= 49152 && runtime > 0 && runtime <= 24576, name);
    codes[name] = { initIncludingArguments: init, runtime, margin: 24576 - runtime };
  }
  return codes;
}

async function measure(ctx, version) {
  const p = await deployProfile(ctx, version);
  const { sbt, av, h, r, send, transition, mint, roles: { issuer, alice, bob, controller } } = p;
  const v3 = version === 3;
  const sizes = v3 ? await onChainSizes(p) : undefined;
  const pub = await p.deploy('ContributionAdmission', [r.target, id('M1-event'), id('M1-benefit'), 1, issuer.address]);
  const outcomes = [], writes = [], rollback = [];
  const wallet = v3 ? new StateSync(p.config, p.rpc, { batch: 48 }) : undefined;
  const heads = async () => ({
    H: head(await h.holderHead()), A: head(await av.archiveHead()), V: head(await av.validityHead()),
  });
  let previous = v3 && await heads();
  const checked = async (task, expected) => {
    const receipt = await task;
    if (!v3) return;
    const after = await heads();
    const changed = names.filter(t => after[t].root !== previous[t].root).join('');
    const { name } = p.txs.at(-1);
    assert.equal(changed, expected, name);
    for (const t of names) assert.equal(after[t].seq - previous[t].seq, expected.includes(t) ? 1n : 0n);
    const emitted = receipt.logs.flatMap(log => {
      if (log.address !== p.config.source.holderRegistry && log.address !== p.config.source.namespaceState) return [];
      return [events.parseLog(log).name[0]];
    });
    assert.equal(emitted.join(''), expected.replace('A', 'R'), name + ' event order');
    writes.push({ name, changed, sequenceHAV: names.map(t => Number(after[t].seq)) });
    previous = after;
  };
  async function check(label, slots, expected) {
    const old = await pub.eligible(1, slots);
    assert.equal(old, expected, label);
    const head = await sbt.stateOf(1, ns);
    const account = { label, slots, eligible: old, revision: Number(head.revision),
      status: Number(head.status), count: Number(await sbt.recordCount(1, ns)) };
    outcomes.push(account);
    if (!v3) return;
    // Re-evaluate the same selection from the replayed logs without calling any per-token RPC.
    const snap = await wallet.sync();
    for (const t of names) assert.deepEqual(snap[t], previous[t]);
    const m = snap.usesEnabled && wallet.material(alice.address, 1n);
    const seen = new Set();
    const fromState = !!m && (m.live.statusWord & 1n) === 1n && slots.every(i => {
      const item = m.records[i];
      if (!item || seen.has(item.expOrdinal)) return false;
      seen.add(item.expOrdinal);
      assert.equal(item.recordValidUntil, 0n, 'expiry comparison has its own StateParity cases');
      return (((m.masks.superseded | m.masks.claims) >> BigInt(i)) & 1n) === 0n &&
        ((m.masks.experiences >> BigInt(item.expOrdinal)) & 1n) === 0n;
    });
    assert.equal(fromState, expected, label + ' replay');
  }

  if (v3) await checked(p.bind(alice, 123n), 'H');
  await checked(mint(alice), '');
  await checked(transition(alice, 1, 0, undefined, 'initialize'), 'V');
  const a = row(alice, 1), b = row(alice, 2);
  await checked(transition(alice, 1, 1, a, 'append.A'), 'A');
  await checked(transition(alice, 1, 1, b, 'append.B1'), 'A');
  await check('A+B1', [0, 1], true);
  const b2 = row(alice, 3, b);
  const signed = await p.transitionArgs(1, 2, b2);
  if (v3) {
    const snapshot = async () => ({
      ...await heads(), signedHead: (await sbt.stateOf(1, ns)).toArray(),
      records: await sbt.recordCount(1, ns), statusWord: await av.statusWord(1),
      nextIndex: await av.claimIndexPlusOne(1, b2[0]), originalCurrent: (await sbt.recordAt(1, ns, 1))[1],
      nextArchive: (await av.archiveRootAt(3)).toArray(),
    });
    const before = await snapshot();
    await checked(send(alice, sbt, 'applyTransition', signed, 'rollback.correct', 3_100_000n, false), '');
    const after = await snapshot();
    assert.deepEqual(before, after);
    rollback.push({ name: 'rollback.correct', before: key(before), after: key(after), logs: p.txs.at(-1).logs });
  }
  await checked(send(alice, sbt, 'applyTransition', signed, 'correct.B2'), 'AV');
  await check('superseded', [0, 1], false);
  await check('A+B2', [0, 2], true);
  await check('duplicate', [0, 0], false);

  if (v3) await checked(p.bind(bob, 456n, 'other.bind.fixture'), 'H');
  await checked(mint(bob, 'other.mint'), '');
  await checked(transition(bob, 2, 0, undefined, 'other.initialize'), 'V');
  const c = row(bob, 1001), c2 = row(bob, 1002, c);
  await checked(transition(bob, 2, 1, c, 'other.append'), 'A');
  await checked(transition(bob, 2, 2, c2, 'other.correct'), 'AV');
  await checked(send(issuer, r, 'revoke', [2, 1, 0, c2[0]], 'other.revoke.claim'), 'V');
  await checked(send(issuer, r, 'revoke', [2, 0, 1, c[1]], 'other.revoke.experience'), 'V');
  await check('other account changed V', [0, 2], true);

  await checked(send(issuer, r, 'revoke', [1, 2, 0, b2[0]], 'revoke.claim'), 'V');
  await check('single version withdrawn', [0, 2], false);
  await checked(transition(alice, 1, 2, row(alice, 4, b2), 'correct.B3'), 'AV');
  await check('new version', [0, 3], true);
  await checked(transition(alice, 1, 3, undefined, 'suspend'), 'V');
  await check('suspended', [0], false);
  await checked(transition(alice, 1, 4, undefined, 'resume'), 'V');
  await check('resumed', [0], true);
  for (let i = 5; i <= 32; ++i) {
    await transition(alice, 1, 1, row(alice, i), 'fill.0.' + i);
  }
  if (v3) previous = await heads();
  await checked(send(controller, sbt, 'setPolicyControls', [ns, false, true], 'freeze'), '');
  await check('frozen at 32', [0, 3], true);
  const signedRoot = (await sbt.stateOf(1, ns)).stateRoot;
  await checked(send(issuer, r, 'revoke', [1, 1, 1, b[1]], 'revoke.experience'), 'V');
  await check('via B1, replacement excluded', [0, 3], false);
  await check('A alone', [0], true);
  assert.equal((await sbt.stateOf(1, ns)).stateRoot, signedRoot);
  await checked(send(controller, sbt, 'setPolicyControls', [ns, false, false], 'disableUses'), '');
  await check('uses disabled', [0], false);
  await checked(send(controller, sbt, 'setPolicyControls', [ns, false, true], 'enableUses'), '');
  await check('uses restored', [0], true);

  const spaces = [ns];
  for (let i = 1; i < 4; ++i) {
    const extra = id('community.extra.' + i);
    spaces.push(extra);
    await p.register(extra, 'fill.' + i + '.');
    await transition(alice, 1, 0, undefined, 'fill.' + i + '.init', extra, 1_900_000_000n);
    for (let j = 1; j <= 32; ++j) {
      await transition(alice, 1, 1, row(alice, j), 'fill.' + i + '.' + j, extra);
    }
  }
  const beforeBurn = [];
  for (const space of spaces) {
    assert.equal(await sbt.recordCount(1, space), 32n);
    assert.equal((await sbt.stateOf(1, space)).status, 1n);
    if (v3) {
      const { av: trees } = p.spaces.get(space);
      const status = await trees.statusWord(1);
      assert.equal(status & 1n, 1n);
      assert(status > 1n, 'retain nonzero words after burn');
      beforeBurn.push({ trees, status, a: head(await trees.archiveHead()), v: head(await trees.validityHead()) });
    }
  }
  const receipt = await send(alice, sbt, 'burn', [1], 'burn.4x32');
  const burned = [];
  assert.equal(await sbt.balanceOf(alice.address), 0n);
  assert.equal(await pub.eligible(1, [0]), false);
  if (v3) {
    assert.equal(receipt.logs.length, 5);
    assert.deepEqual(head(await h.holderHead()), previous.H);
    for (const [i, { trees, status, a, v }] of beforeBurn.entries()) {
      const after = await trees.statusWord(1);
      const next = head(await trees.validityHead());
      assert.deepEqual(head(await trees.archiveHead()), a);
      assert.equal(next.seq, v.seq + 1n);
      assert.notEqual(next.root, v.root);
      assert.equal(after ^ status, 1n);
      assert.equal(receipt.logs[i].address, trees.target.toLowerCase());
      assert.equal(events.parseLog(receipt.logs[i]).args.statusWord, after);
      burned.push({ space: i, slots: 32, before: word(status), after: word(after), archiveUnchanged: true });
    }
    const snapshot = await wallet.sync();
    assert.equal(snapshot.V.root, (await av.validityHead())[1]);
    assert.equal(wallet.material(alice.address, 1n).live.statusWord & 1n, 0n);
  }
  for (const tx of p.txs) assert(BigInt(tx.gas) <= gasLimit);
  return { txs: p.txs, outcomes, writes, sizes, burned, rollback };
}

const old = await withChain(ctx => measure(ctx, 2));
const now = await withChain(ctx => measure(ctx, 3));
assert.deepEqual(now.outcomes, old.outcomes);
const measured = [
  'mint', 'initialize', 'append.A', 'append.B1', 'correct.B2', 'revoke.claim', 'correct.B3',
  'suspend', 'resume', 'freeze', 'revoke.experience', 'disableUses', 'enableUses', 'burn.4x32',
  'other.mint', 'other.initialize', 'other.append', 'other.correct', 'other.revoke.claim', 'other.revoke.experience',
];
const gas = (run, name) => {
  const rows = run.txs.filter(t => t.name === name);
  assert.equal(rows.length, 1);
  return rows[0].gas;
};
const comparison = measured.map(name => {
  const v02 = gas(old, name), v03 = gas(now, name);
  return { name, v02, v03, delta: v03 - v02 };
});
const separate = run => run.txs.filter(tx => !measured.includes(tx.name) && !tx.name.startsWith('fill.'))
  .map(({ name, gas, logs, success }) => ({ name, gas, logs, success }));
const report = {
  profile: 'ERC-8498 v0.3 M1 local state only',
  environment: { chainId, hardfork: 'cancun', solc: '0.8.30', optimizerRuns: 200, gasLimit,
    transactions: { v02: old.txs.length, v03: now.txs.length }, metric: 'receipt.gasUsed',
    verifier: 'BindingFixtureVerifier (test only)', admission: 'legacy eligibility reads only' },
  comparison, separate: { v02: separate(old), v03: separate(now) },
  sizes: now.sizes, burn: now.burned, rollback: now.rollback, writes: now.writes, parity: now.outcomes,
};
if (process.argv.length === 3 && process.argv[2] === '--write') {
  mkdirSync(new URL('.', out), { recursive: true });
  writeFileSync(out, show(report));
} else {
  assert.equal(process.argv.length, 2);
  const ref = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(JSON.parse(show(report)), ref, 'M1 results changed. Inspect before regenerating.');
}
console.table(comparison);
console.log('M1 · %d v0.2 and %d v0.3 mined transactions · %d parity checks · 4 × 32 records · burn %d gas',
  old.txs.length, now.txs.length, now.outcomes.length, gas(now, 'burn.4x32'));
