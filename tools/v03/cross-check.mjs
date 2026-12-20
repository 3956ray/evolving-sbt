// Independent encoder. Uses raw big-endian bytes, noble HKDF/Keccak and
// circomlib WASM. No calls into codec.mjs, tree.mjs or the fixture builder.
import assert from 'node:assert/strict';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { withCircom } from './circom.mjs';

const hex = bytes => '0x' + Buffer.from(bytes).toString('hex');
const bin = string => Buffer.from(string.slice(2), 'hex');
const word = x => Buffer.from(BigInt(x).toString(16).padStart(64, '0'), 'hex');
const digest = bytes => Buffer.from(keccak_256(bytes));
const upper = bytes => BigInt(hex(bytes.subarray(0, 31)));
const join = (...items) => Buffer.concat(items);
const tuple = (...items) => digest(Buffer.concat(items.map(word)));
const equal = (actual, expected, label) => assert.equal(String(actual), String(expected), label);

async function checkKeys(keys, tags, { binding, hash }) {
  for (const k of keys.entries) {
    const { chainId, holder, registry } = k.context;
    const ctx = join(word(chainId), word(registry), word(holder));
    const salt = Buffer.from('ERC8498/v03/hkdf-sha256-1');
    assert.equal(k.salt, hex(salt));
    for (const [role, out] of [[1, k.nk], [2, k.trap]]) {
      const info = join(Buffer.of(role), ctx);
      const data = hkdf(sha256, bin(k.seed), salt, info, 31);
      assert.equal(out.info, hex(info));
      assert.equal(out.okm, hex(data));
      equal(BigInt(hex(data)), out.value, k.name);
    }
    const signals = await binding({ tag: tags.COMMIT, nk: k.nk.value, trapdoor: k.trap.value,
      bindingContext: upper(digest(ctx)) });
    assert.deepEqual(signals.map(String), k.signals);
    equal(signals[0], k.commitment, k.name);
    equal(await hash(tags.NULLIFIER, k.nk.value, k.scope), k.N, k.name);
    const backup = join(Buffer.from('4538343901', 'hex'), word(chainId), bin(registry), bin(holder),
      word(signals[0]), bin(k.seed));
    assert.equal(hex(backup), k.payload);
  }
  for (const s of keys.fixedKey) {
    equal(await hash(tags.NULLIFIER, keys.entries[0].nk.value, s.scope), s.N, s.id);
  }
}

async function checkTrees(trees, admissions, tags, hash) {
  const depths = { H: 16, A: 21, V: 16 };
  const defaults = {};
  let paths = 0;
  const node = (kind, left, right) => hash(tags['NODE_' + kind], left, right);
  async function leaf(kind, row) {
    if (kind === 'H') return hash(tags.HOLDER, BigInt(row.holder), row.commitment);
    if (kind === 'V') return hash(tags.LIVE, row.tokenId, row.statusWord);
    const raw = bin(row.contentHash);
    assert.equal(raw.length, 32);
    return hash(tags.RECORD, row.policyTag, row.tokenId, BigInt(row.holder), row.recordIndex,
      row.expOrdinal, row.recordValidUntil, BigInt(hex(raw.subarray(0, 16))), BigInt(hex(raw.subarray(16))));
  }
  async function checkPath(kind, { path: p, row }) {
    assert.equal(p.siblings.length, depths[kind]);
    assert.equal(p.bits.length, depths[kind]);
    const index = p.bits.reduceRight((x, bit) => {
      assert(bit === 0 || bit === 1);
      return x * 2 + bit;
    }, 0);
    assert.equal(index, p.index);
    if (kind === 'V') assert.equal(index + 1, row.tokenId);
    let current = await leaf(kind, row);
    equal(current, p.leaf, 'leaf ' + kind);
    for (const [level, sibling] of p.siblings.entries()) {
      current = p.bits[level] ? await node(kind, sibling, current) : await node(kind, current, sibling);
    }
    equal(current, p.root, 'root ' + kind);
    paths++;
  }
  for (const t of trees.instances) {
    const k = t.kind;
    assert.equal(t.depth, depths[k]);
    const empty = [0n];
    for (let i = 0; i < t.depth; i++) empty.push(await node(k, empty[i], empty[i]));
    equal(empty.at(-1), t.emptyRoot, k);
    assert.deepEqual(empty.map(String), t.emptyLevels);
    defaults[k] = empty;
    for (const sample of t.paths) await checkPath(k, sample);
  }
  for (const holder of admissions.holders) await checkPath('H', holder);
  for (const s of admissions.scenarios) {
    await checkPath('V', s.before);
    await checkPath('V', s.after);
    for (const entry of s.archived) await checkPath('A', entry);
    // Append via a frontier, independent of the sparse level maps.
    const frontier = [];
    for (const [i, { row, newRoot }] of s.records.entries()) {
      let current = await leaf('A', row);
      for (let d = 0; d < depths.A; d++) {
        if (Math.floor(i / 2 ** d) % 2) {
          current = await node('A', frontier[d], current);
        } else {
          frontier[d] = current;
          current = await node('A', current, defaults.A[d]);
        }
      }
      equal(current, newRoot, 'append ' + i);
    }
    equal(s.records.at(-1).newRoot, s.archiveRoot, s.name);
  }
  return paths;
}

async function checkViews(base, a, keys, tags, run) {
  for (const v of a.views) {
    const source = a.scenarios.find(x => x.name === v.scenario);
    const session = [...base.sessions, a.workshop].find(s => s.id === v.session);
    const { chainId, verifyingContract, name, version } = session.domain;
    const m = session.message;
    const hashedText = text => hex(digest(Buffer.from(text)));
    const domain = tuple(hashedText(base.eip712.typeStrings.domain), hashedText(name), hashedText(version),
      chainId, verifyingContract);
    const message = tuple(hashedText(base.eip712.typeStrings.session), m.eventId, m.benefitId, m.entranceId,
      m.relayer, m.nonce.padEnd(66, '0'), m.deadline);
    const eip712 = digest(join(Buffer.from('1901', 'hex'), domain, message));
    assert.equal(hex(eip712), session.expected.sessionDigest);
    const b = base.baseContext;
    const result = await run({
      nk: keys.entries[0].nk.value, tag: tags.NULLIFIER, holderRoot: a.holders[0].path.root,
      archiveRoot: source.archiveRoot, validityRoot: source[v.phase].path.root,
      policyTag: upper(tuple(chainId, b.credential, b.namespace, b.policyId)),
      scope: upper(tuple(chainId, verifyingContract, m.eventId, m.benefitId)),
      threshold: session.id === 'workshop' ? 1 : 2, deadline: m.deadline, sessionDigestField: upper(eip712),
    });
    assert.deepEqual(result.map(String), v.signals, v.name);
  }
}

export async function crossCheck({ base, keys, trees, admission }) {
  const tags = {};
  for (const [name, value] of Object.entries(trees.tags)) {
    tags[name] = upper(digest(Buffer.from('ERC8498/v03/' + name)));
    equal(tags[name], value, name);
  }
  let paths;
  const hashes = await withCircom(base.publicSignalOrder, async api => {
    await checkKeys(keys, tags, api);
    paths = await checkTrees(trees, admission, tags, api.hash);
    await checkViews(base, admission, keys, tags, api.admission);
  });
  return { hashes, paths, bindings: keys.entries.length, presentations: admission.views.length };
}
