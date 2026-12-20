import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { id, sha256, toQuantity } from 'ethers';
import { FR, TAGS, hash } from '../../tools/v03/codec.mjs';
import { open } from '../../tools/v03/tree.mjs';
import { StateSync, StopAndResync } from './sync.ts';
import { events } from './rpc.ts';
import { deploymentFromManifest } from './manifest.ts';
import { chainId, withChain, deployProfile, row, ns } from './test/local.mjs';

const onChain = run => withChain(async ctx => run(await deployProfile(ctx)));
const reason = name => err => err instanceof StopAndResync && err.message === name;
const head = ([seq, root]) => ({ seq, root });
const onlyHeads = ({ H, A, V }) => ({ H, A, V });
const event = (log, name) => log.topics[0] === events.getEvent(name).topicHash;
const topic = (logs, name) => logs.find(x => event(x, name));

async function start(p, expiry) {
  const { alice } = p.roles;
  await p.bind(alice, 123n);
  await p.mint(alice);
  await p.transition(alice, 1, 0, undefined, 'init', ns, expiry);
  const a = row(alice, 1), b = row(alice, 2);
  await p.transition(alice, 1, 1, a, 'A');
  await p.transition(alice, 1, 1, b, 'B1');
  return { a, b };
}

async function checkAllBlocks(p, s) {
  const end = s.snapshot().block.number;
  for (let i = BigInt(p.config.chain.startBlock); i <= end; ++i) {
    const { block, heads } = s.checkpoint(i);
    const tag = { blockTag: Number(i) };
    const [h, a, v, raw] = await Promise.all([p.h.holderHead(tag), p.av.archiveHead(tag),
      p.av.validityHead(tag), p.rpc('eth_getBlockByNumber', [toQuantity(i), false])]);
    assert.equal(block.hash, raw.hash);
    assert.deepEqual(heads, { H: head(h), A: head(a), V: head(v) }, 'block ' + i);
  }
}

function checkPaths(s, holder, token, ordinals) {
  const m = s.material(holder, token);
  assert(m);
  const { H, A, V } = s.snapshot();
  assert.equal(open('H', m.holder, m.holder.path), H.root);
  for (const record of m.records) assert.equal(open('A', record, record.path), A.root);
  assert.equal(open('V', m.live, m.live.path), V.root);
  assert.deepEqual(m.records.map(x => x.expOrdinal), ordinals);
  return m;
}

test('X05.01 cold replay matches all three contract heads at every block and uses only public ranges', t =>
  onChain(async p => {
    const { alice, bob, issuer, controller } = p.roles;
    const { b } = await start(p, 1_800_000_100n);
    await p.bind(bob, 456n);
    await p.mint(bob);
    await p.transition(bob, 2, 0, undefined, 'other.init');
    await p.transition(bob, 2, 1, row(bob, 10), 'other.append');
    await p.transition(alice, 1, 2, row(alice, 3, b), 'B2');
    await p.transition(alice, 1, 3, undefined, 'suspend');
    await p.transition(alice, 1, 6, undefined, 'extend', ns, 1_800_000_500n);
    await p.transition(alice, 1, 4, undefined, 'resume');
    await p.send(issuer, p.r, 'revoke', [1, 1, 0, b[0]]);
    await p.send(controller, p.sbt, 'setPolicyControls', [ns, false, true]);
    await p.send(issuer, p.r, 'revoke', [1, 1, 1, b[1]]);
    const calls = [];
    const s = new StateSync(p.config, (method, params) => {
      calls.push([method, structuredClone(params)]);
      return p.rpc(method, params);
    }, { batch: 3 });
    assert.throws(() => s.snapshot(), reason('NoCurrentSnapshot'));
    const snap = await s.sync();
    assert.deepEqual([snap.epoch, snap.updatesEnabled, snap.usesEnabled], [2n, false, true]);
    assert.deepEqual([snap.H.seq, snap.A.seq, snap.V.seq], [2n, 4n, 8n]);
    await checkAllBlocks(p, s);
    t.diagnostic('H/A/V matched every block from ' + p.config.chain.startBlock + ' through ' +
      snap.block.number + ', sequences ' + [snap.H.seq, snap.A.seq, snap.V.seq].join('/'));
    let first = BigInt(p.config.chain.startBlock);
    for (const [method, params] of calls) {
      assert(['eth_getBlockByNumber', 'eth_chainId', 'eth_call', 'eth_getCode', 'eth_getLogs'].includes(method));
      if (method === 'eth_getLogs') {
        const [q] = params;
        assert.deepEqual(q.address, [p.config.source.holderRegistry, p.config.source.namespaceState]);
        assert.equal(q.topics.length, 1);
        assert.equal(q.topics[0].length, 3);
        assert.equal(BigInt(q.fromBlock), first);
        first = BigInt(q.toBlock) + 1n;
        assert(first - BigInt(q.fromBlock) <= 3n);
      }
      if (method === 'eth_call' || method === 'eth_getCode') {
        assert.deepEqual(params[1], { blockHash: snap.block.hash, requireCanonical: true });
        if (method === 'eth_call') assert([10, 74, 138].includes(params[0].data.length));
      }
      assert(!JSON.stringify(params).includes(alice.address.toLowerCase()));
    }
    assert.equal(first, snap.block.number + 1n);
    const total = calls.length;
    const m = checkPaths(s, alice.address, 1n, [0, 1, 1]);
    assert.deepEqual(m.masks, { superseded: 2n, claims: 2n, experiences: 2n });
    assert.equal(m.live.statusWord, await p.av.statusWord(1));
    assert.equal(s.material(alice.address, 2n), undefined);
    assert.equal(s.material(bob.address, 1n), undefined);
    checkPaths(s, bob.address, 2n, [0]);
    m.records[0].path.siblings[0] = 0n;
    snap.V.root = 0n;
    checkPaths(s, alice.address, 1n, [0, 1, 1]);
    assert.equal(calls.length, total, 'local selection cannot initiate any RPC');
    assert.equal((await s.sync()).replayed, 0);
    await p.send(alice, p.sbt, 'burn', [1]);
    await s.sync();
    assert.equal(s.material(alice.address, 1n).live.statusWord & 1n, 0n);
    await p.send(controller, p.sbt, 'setPolicyControls', [ns, false, false]);
    const disabled = await s.sync();
    assert.equal(disabled.usesEnabled, false);
    assert.throws(() => s.material(bob.address, 2n), reason('MaterialsUnavailable'));
    await p.send(controller, p.sbt, 'setPolicyControls', [ns, true, true]);
    assert.deepEqual(onlyHeads(await s.sync()), onlyHeads(disabled));
    checkPaths(s, bob.address, 2n, [0]);
  }));

test('X05.02 same-height fork rewinds H/A/V to their common ancestor, then agrees with a cold replay', t =>
  onChain(async p => {
    const { alice, bob, carol, issuer } = p.roles;
    const { b } = await start(p);
    const s = new StateSync(p.config, p.rpc, { batch: 2 });
    const before = await s.sync();
    const point = await p.rpc('evm_snapshot');
    await p.bind(bob, 2n);
    await p.transition(alice, 1, 2, row(alice, 3, b), 'orphan.B2');
    await p.send(issuer, p.r, 'revoke', [1, 1, 1, b[1]]);
    const old = await s.sync();
    assert.equal(old.replayed, 3);
    assert.equal(checkPaths(s, alice.address, 1n, [0, 1, 1]).masks.experiences, 2n);
    assert.equal(await p.rpc('evm_revert', [point]), true);
    await p.bind(carol, 3n);
    await p.transition(alice, 1, 1, row(alice, 4), 'C');
    await p.transition(alice, 1, 3, undefined, 'suspend');
    const fresh = await s.sync();
    assert.equal(fresh.block.number, old.block.number);
    assert.notEqual(fresh.block.hash, old.block.hash);
    assert.deepEqual([fresh.rolledBack, fresh.replayed], [3, 3]);
    assert.deepEqual(s.checkpoint(before.block.number).heads, onlyHeads(before));
    for (const tree of ['H', 'A', 'V']) assert.notEqual(old[tree].root, fresh[tree].root);
    assert.equal(checkPaths(s, alice.address, 1n, [0, 1, 2]).live.statusWord, 0n);
    await checkAllBlocks(p, s);
    const cold = new StateSync(p.config, p.rpc);
    assert.deepEqual(onlyHeads(fresh), onlyHeads(await cold.sync()));
    assert.deepEqual(s.material(alice.address, 1n), cold.material(alice.address, 1n));
    t.diagnostic('Common block ' + before.block.number + ', branch heads at ' + fresh.block.number +
      ', rolled back ' + fresh.rolledBack + ', replayed ' + fresh.replayed + ', H/A/V match cold rebuild');
    await p.bind(bob, 55n);
    await p.transition(alice, 1, 4, undefined, 'resume');
    assert.deepEqual(onlyHeads(await s.sync()), onlyHeads(await cold.sync()));
    checkPaths(s, alice.address, 1n, [0, 1, 2]);
  }));

test('X05.03–05 invalid log streams stop material access, exact replay repairs the same instance', async t =>
  onChain(async p => {
    const { alice, issuer } = p.roles;
    const { b } = await start(p);
    await p.transition(alice, 1, 2, row(alice, 3, b), 'B2');
    await p.send(issuer, p.r, 'revoke', [1, 1, 1, b[1]]);
    const cases = [
      ['X05.03 missing middle', 'ArchiveSequence', logs => logs.splice(logs.indexOf(topic(logs, 'RecordArchived')), 1)],
      ['X05.04 contradictory canonical order', 'LogOrder', logs => {
        logs.at(-2).logIndex = logs.at(-3).logIndex;
      }],
      ['X05.05 emitter', 'WrongEmitter', logs => { topic(logs, 'RecordArchived').address = p.config.source.holderRegistry; }],
      ['duplicate', 'LogOrder', logs => logs.splice(1, 0, logs[0])],
      ['truncated tail', 'HeadsMismatch', logs => logs.pop()],
      ['policy', 'WrongPolicyTag', logs => { topic(logs, 'RecordArchived').topics[1] = id('different'); }],
      ['root', 'HolderRootMismatch', logs => {
        const first = topic(logs, 'HolderBound');
        first.data = first.data.slice(0, -64) + '0'.repeat(64);
      }],
      ['block', 'OrphanLog', logs => { logs[0].blockHash = id('orphan'); }],
      ['removed', 'OrphanLog', logs => { logs[0].removed = true; }],
      ['incomplete correction', 'MissingCorrection', logs => logs.splice(-2, 1)],
      ['unrelated transaction', 'MissingCorrection', logs => {
        logs.at(-2).transactionHash = id('other');
        logs.at(-2).transactionIndex = '0x1';
      }],
      ['trailing event word', 'InvalidEventEncoding', logs => { logs[0].data += '0'.repeat(64); }],
    ];
    for (const [label, error, change] of cases) {
      await t.test(label, async () => {
        let corrupt = true;
        const s = new StateSync(p.config, async (method, params) => {
          const value = await p.rpc(method, params);
          if (method === 'eth_getLogs' && corrupt) change(value);
          return value;
        });
        await assert.rejects(s.sync(), reason(error));
        assert(!s.ready);
        assert.throws(() => s.material(alice.address, 1n), reason('MaterialsUnavailable'));
        corrupt = false;
        assert.equal((await s.sync()).V.seq, 3n);
        checkPaths(s, alice.address, 1n, [0, 1, 1]);
      });
    }
  }));

test('locked source, coherent block reads, explicit height fallback and incremental retry', () =>
  onChain(async p => {
    const { alice } = p.roles;
    await start(p);
    for (const [key, message] of [['startBlock', 'StartBlock'], ['chainId', 'ChainId']]) {
      const wrong = structuredClone(p.config);
      wrong.chain[key] = Number(wrong.chain[key]);
      assert.throws(() => new StateSync(wrong, p.rpc), reason(message));
    }
    const config = structuredClone(p.config);
    config.chain.startBlockHash = id('wrong');
    await assert.rejects(new StateSync(config, p.rpc).sync(), reason('StartBlockChanged'));
    await assert.rejects(new StateSync({ ...p.config, holderVerifierSha256: id('wrong') }, p.rpc).sync(),
      reason('VerifierMismatch'));
    const bad = structuredClone(p.config);
    bad.source.issuer = p.roles.bob.address.toLowerCase();
    await assert.rejects(new StateSync(bad, p.rpc).sync(), reason('WrongSource:issuer'));
    let reads = 0, mode = 'ok', target;
    const rpc = async (method, params) => {
      if (method === 'eth_chainId' && mode === 'chain') return '0x1';
      if (method === 'eth_getCode' && mode === 'unsupported') throw Error('No EIP-1898');
      const result = await p.rpc(method, params);
      if (method === 'eth_getBlockByNumber' && params[0] === 'latest') target = result.number;
      if (method === 'eth_getBlockByNumber' && params[0] === target && mode === 'fork' && reads > 0) {
        result.hash = id('fork');
      }
      if (method === 'eth_getBlockByNumber' && mode === 'broken' && params[0] === target) {
        result.parentHash = id('broken parent');
      }
      if (method === 'eth_call' && params[0].data.startsWith(p.sbt.interface.getFunction('policyOf').selector)
          && mode === 'policy') {
        const [def, controls] = p.sbt.interface.decodeFunctionResult('policyOf', result);
        const changed = def.toArray();
        changed[5] = 'ipfs://different-policy';
        return p.sbt.interface.encodeFunctionResult('policyOf', [changed, controls]);
      }
      if (method === 'eth_getCode' && mode !== 'unsupported') {
        assert.equal(params[1], target);
        ++reads;
      }
      if (method === 'eth_call' && mode === 'mixed' && reads === 2 &&
        params[0].data === p.h.interface.encodeFunctionData('holderHead')) {
        return p.h.interface.encodeFunctionResult('holderHead', [1, 123]);
      }
      if (method === 'eth_getLogs' && mode === 'lost') return [];
      return result;
    };
    mode = 'unsupported';
    await assert.rejects(new StateSync(p.config, rpc).sync(), reason('UnreadablePublicState'));
    const s = new StateSync(p.config, rpc, { pin: 'height' });
    for (const [testMode, expected] of [
      ['chain', 'WrongChain'], ['mixed', 'InconsistentRead'], ['fork', 'BlockChanged'],
      ['broken', 'BrokenParent'], ['policy', 'PolicyDigestMismatch'],
    ]) {
      mode = testMode;
      reads = 0;
      await assert.rejects(s.sync(), reason(expected));
      assert(!s.ready);
    }
    mode = 'ok';
    reads = 0;
    const initial = s.sync();
    await assert.rejects(s.sync(), reason('SyncInProgress'));
    await initial;
    assert.equal(reads, 2);
    await p.transition(alice, 1, 1, row(alice, 3), 'C');
    mode = 'lost';
    await assert.rejects(s.sync(), reason('HeadsMismatch'));
    assert.throws(() => s.snapshot(), reason('NoCurrentSnapshot'));
    mode = 'ok';
    assert.equal((await s.sync()).replayed, 1);
    checkPaths(s, alice.address, 1n, [0, 1, 2]);
  }));

test('M1-05 full history A + B1…B31, frozen updates and B1 whole-experience withdrawal', t =>
  onChain(async p => {
    const { alice, issuer, controller } = p.roles;
    const { b } = await start(p);
    let current = b;
    for (let version = 2; version <= 31; ++version) {
      current = row(alice, version + 1, current);
      await p.transition(alice, 1, 2, current, 'B' + version);
    }
    await p.send(controller, p.sbt, 'setPolicyControls', [ns, false, true]);
    const s = new StateSync(p.config, p.rpc, { batch: 7 });
    const before = await s.sync();
    const expected = [0, ...Array(31).fill(1)];
    const m = checkPaths(s, alice.address, 1n, expected);
    assert.deepEqual([before.H.seq, before.A.seq, before.V.seq], [1n, 32n, 31n]);
    assert(!before.updatesEnabled && before.usesEnabled);
    assert.deepEqual(m.masks, { superseded: 0x7ffffffen, claims: 0n, experiences: 0n });
    const headBefore = await p.sbt.stateOf(1, ns);
    assert.equal(headBefore.revision, 33n);
    assert.equal(await p.sbt.recordCount(1, ns), 32n);
    await p.send(issuer, p.r, 'revoke', [1, 1, 1, b[1]]);
    const after = await s.sync();
    const post = checkPaths(s, alice.address, 1n, expected);
    assert.deepEqual([before.H, before.A], [after.H, after.A]);
    assert.equal(after.V.seq, 32n);
    assert.notEqual(before.V.root, after.V.root);
    assert.equal(post.live.statusWord ^ m.live.statusWord, 1n << 130n);
    assert.equal(post.live.statusWord, await p.av.statusWord(1));
    assert.deepEqual(post.masks, { ...m.masks, experiences: 2n });
    assert.deepEqual(m.records, post.records);
    assert.equal(await p.sbt.recordCount(1, ns), 32n);
    assert.deepEqual((await p.sbt.stateOf(1, ns)).toArray(), headBefore.toArray());
    assert.equal(post.masks.experiences & (1n << BigInt(post.records[0].expOrdinal)), 0n);
    assert.notEqual(post.masks.experiences & (1n << BigInt(post.records[31].expOrdinal)), 0n);
    const cold = new StateSync(p.config, p.rpc);
    assert.deepEqual(onlyHeads(after), onlyHeads(await cold.sync()));
    assert.deepEqual(cold.material(alice.address, 1n), post);
    t.diagnostic('H/A/V 1/32/31 → 1/32/32, revision 33, 32 records, only bit 130 changed, A retained');
  }));

test('same-block registration order and a shorter branch restore the exact previous checkpoints', () =>
  onChain(async p => {
    const { alice, bob, carol } = p.roles;
    const s = new StateSync(p.config, p.rpc);
    const original = await s.sync();
    const anchor = await p.rpc('evm_snapshot');
    const txs = [];
    await p.rpc('evm_setAutomine', [false]);
    try {
      for (const [who, value] of [[alice, 321n], [bob, 654n], [carol, 987n]]) {
        const data = p.h.interface.encodeFunctionData('bind', p.bindArgs(who, value));
        const raw = await who.signTransaction({ chainId, nonce: 0, data, to: p.h.target, type: 2,
          gasLimit: 3_000_000n, maxFeePerGas: 5_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n });
        txs.push(await p.rpc('eth_sendRawTransaction', [raw]));
      }
      await p.rpc('evm_mine');
    } finally {
      await p.rpc('evm_setAutomine', [true]);
    }
    const receipts = await Promise.all(txs.map(x => p.rpc('eth_getTransactionReceipt', [x])));
    assert(receipts.every(r => r.status === '0x1' && r.blockHash === receipts[0].blockHash));
    assert.deepEqual(receipts.map(r => r.transactionIndex).sort(), ['0x0', '0x1', '0x2']);
    const corrupt = new StateSync(p.config, async (method, params) => {
      const result = await p.rpc(method, params);
      if (method === 'eth_getLogs') result[2].transactionHash = result[0].transactionHash;
      return result;
    });
    await assert.rejects(corrupt.sync(), reason('LogOrder'));
    const sameBlock = await s.sync();
    assert.equal(sameBlock.replayed, 1);
    assert.equal(sameBlock.H.seq, 3n);
    await p.mint(alice);
    await p.transition(alice, 1, 0, undefined, 'init');
    await p.transition(alice, 1, 1, row(alice, 40), 'A');
    await s.sync();
    checkPaths(s, alice.address, 1n, [0]);
    assert.equal(await p.rpc('evm_revert', [anchor]), true);
    const shorter = await s.sync();
    assert.deepEqual([shorter.rolledBack, shorter.replayed], [4, 0]);
    assert.deepEqual(onlyHeads(shorter), onlyHeads(original));
    assert.throws(() => s.checkpoint(sameBlock.block.number), reason('CheckpointUnavailable'));
    assert.equal(s.material(alice.address, 1n), undefined);
    await start(p);
    await s.sync();
    checkPaths(s, alice.address, 1n, [0, 1]);
  }));

test('deployed Poseidon agrees with M0 on all supported domains and canonical field boundaries', () =>
  onChain(async p => {
    for (const domain of Object.keys(TAGS)) {
      const n = domain === 'RECORD' ? 8 : 2;
      for (const value of [0n, 1n, FR - 1n]) {
        const args = Array(n).fill(value);
        const input = [TAGS[domain], ...args];
        const actual = n === 2 ? await p.hashes.hash3(input) : await p.hashes.hash9(input);
        assert.equal(actual, hash(domain, ...args));
      }
    }
  }));

test('M0 manifest bytes are authenticated before resolving any state addresses', () =>
  onChain(async p => {
    const sample = readFileSync(new URL('../../vectors/v03/deployment.example.json', import.meta.url));
    assert.throws(() => deploymentFromManifest(sample, sha256(sample)), reason('FixtureManifest'));
    const manifest = JSON.parse(sample);
    manifest.mode = 'deployment';
    manifest.chain = p.config.chain;
    manifest.source = p.config.source;
    manifest.admission.gateSigner = p.roles.bob.address.toLowerCase();
    // Synthetic digests fill the future circuit fields strictly for the parser test.
    const files = ['r1cs', 'wasm', 'zkey', 'verificationKey', 'verifierSource', 'verifierRuntime'];
    for (const c of Object.values(manifest.circuits)) {
      c.artifacts = Object.fromEntries(files.map(k => [k, id('test/' + c.circuitId + '/' + k)]));
    }
    manifest.circuits.HolderBind.verifier = p.config.holderVerifier;
    manifest.circuits.HolderBind.artifacts.verifierRuntime = p.config.holderVerifierSha256;
    const bytes = Buffer.from(JSON.stringify(manifest));
    const digest = sha256(bytes);
    const approved = deploymentFromManifest(bytes, digest);
    assert.deepEqual(approved, p.config);
    const duplicate = Buffer.from('{"chain":{},' + bytes.subarray(1).toString());
    assert.throws(() => deploymentFromManifest(duplicate, sha256(duplicate)), reason('InvalidManifest'));
    assert.throws(() => deploymentFromManifest(Buffer.concat([bytes, Buffer.from(' ')]), digest),
      reason('ManifestDigestMismatch'));
    const s = new StateSync(approved, p.rpc);
    await start(p);
    const snapshot = await s.sync();
    assert.deepEqual([snapshot.H.seq, snapshot.A.seq, snapshot.V.seq], [1n, 2n, 1n]);
    checkPaths(s, p.roles.alice.address, 1n, [0, 1]);
  }));

test('independent namespaces share only H, delegate scope and multi-space rollback survive replay', async t =>
  onChain(async p => {
    const { alice, issuer, delegate } = p.roles;
    const { a, b } = await start(p);
    const other = id('community.independent');
    const second = await p.register(other, 'second.');
    const config = structuredClone(p.config);
    Object.assign(config.source, { namespace: other, policyId: second.policy,
      revocationRegistry: second.r.target.toLowerCase(), namespaceState: second.av.target.toLowerCase() });
    const left = new StateSync(p.config, p.rpc), right = new StateSync(config, p.rpc);
    const snapshots = () => Promise.all([left.sync(), right.sync()]);
    await p.transition(alice, 1, 0, undefined, 'second.init', other, 1_900_000_000n);
    await p.transition(alice, 1, 1, b, 'second.B', other);
    const [l, r] = await snapshots();
    assert.deepEqual(l.H, r.H);
    assert.notEqual(l.A.root, r.A.root);
    assert.notEqual(l.V.root, r.V.root);
    const before = await p.sbt.stateOf(1, ns);
    const snapshot = async () => ({
      heads: (await snapshots()).map(onlyHeads), owner: await p.sbt.ownerOf(1),
      masks: [checkPaths(left, alice.address, 1n, [0, 1]).masks, checkPaths(right, alice.address, 1n, [0]).masks],
      flags: await Promise.all([p.r.hasRevocations(1), second.r.hasRevocations(1)]),
    });
    const unchanged = await snapshot();
    await p.send(issuer, p.r, 'setClaimRevoker', [delegate.address, true]);
    const claim = [1, 1, 0, b[0]];
    const fail = async (who, target, method, args, label, gas) => {
      const receipt = await p.send(who, target, method, args, label, gas, false);
      assert.equal(receipt.logs.length, 0);
    };
    await fail(delegate, second.r, 'revoke', [1, 0, 0, b[0]], 'wrong namespace');
    await fail(delegate, p.r, 'revoke', [1, 1, 1, b[1]], 'wrong scope');
    await fail(delegate, p.r, 'revoke', claim, 'incomplete V', 800_000n);
    assert.deepEqual(await snapshot(), unchanged);
    await p.send(delegate, p.r, 'revoke', claim);
    await p.send(issuer, p.r, 'setClaimRevoker', [delegate.address, false]);
    await fail(delegate, p.r, 'revoke', [1, 0, 0, a[0]], 'revoked delegate');
    const changed = await snapshot();
    assert.deepEqual(changed.flags, [true, false]);
    assert.deepEqual(changed.masks.map(x => x.claims), [2n, 0n]);
    assert.deepEqual(changed.heads[1], unchanged.heads[1]);
    assert.deepEqual((await p.sbt.stateOf(1, ns)).toArray(), before.toArray());
    await fail(alice, p.sbt, 'burn', [1], 'incomplete second namespace', 2_050_000n);
    assert.deepEqual(await snapshot(), changed);
    await p.send(alice, p.sbt, 'burn', [1]);
    const after = await snapshots();
    for (const [i, s] of [left, right].entries()) {
      assert.deepEqual(after[i].H, changed.heads[i].H);
      assert.deepEqual(after[i].A, changed.heads[i].A);
      assert.equal(after[i].V.seq, changed.heads[i].V.seq + 1n);
      assert.equal(s.material(alice.address, 1n).live.statusWord & 1n, 0n);
    }
    t.diagnostic('Reverted withdrawal and partial burn retained zero logs and identical heads in both namespaces');
  }));
