// Reference encoder for public M0 fixtures. No live wallet or key storage.
import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';
import { AbiCoder, TypedDataEncoder, getBytes, hexlify, id, keccak256, toBeHex } from 'ethers';
import { poseidon3, poseidon9 } from 'poseidon-lite';

const abi = AbiCoder.defaultAbiCoder();
export const FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const FP = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
export const DEPTH = { H: 16, A: 21, V: 16 };
export const SESSION = 'Session(bytes32 eventId,bytes32 benefitId,bytes32 entranceId,address relayer,bytes16 nonce,uint64 deadline)';
export const DOMAIN = 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)';
export const SIGNALS = {
  HolderBind: ['C', 'bindingContext'],
  PrivateAdmission: ['nullifier', 'holderRoot', 'archiveRoot', 'validityRoot', 'policyTag',
    'scope', 'threshold', 'deadline', 'sessionDigestField'],
};

export function integer(x, limit, label = 'NonCanonical') {
  assert(typeof x === 'bigint' || Number.isSafeInteger(x) ||
    (typeof x === 'string' && /^(?:0|[1-9][0-9]*|0x[0-9a-f]+)$/.test(x)), label);
  const n = BigInt(x);
  assert(n >= 0n && n < limit, label);
  return n;
}
export const uint = (x, bits) => integer(x, 1n << BigInt(bits), 'uint' + bits);
export const scalar = x => integer(x, FR, 'Fr');
export const field = d => uint(d, 256) >> 8n;
export const TAGS = Object.fromEntries(['COMMIT', 'HOLDER', 'RECORD', 'LIVE', 'NULLIFIER',
  'NODE_H', 'NODE_A', 'NODE_V'].map(k => [k, field(id('ERC8498/v03/' + k))]));

export function hash(name, ...args) {
  const items = [TAGS[name], ...args].map(scalar);
  assert.equal(items.length, name === 'RECORD' ? 9 : 3, 'Poseidon arity');
  return (items.length === 3 ? poseidon3 : poseidon9)(items);
}

export function tokenIndex(tokenId) {
  const n = uint(tokenId, 17);
  assert(n >= 1n && n <= 65536n, 'TokenCapacity');
  return Number(n - 1n);
}

function subject(holder) {
  const address = uint(holder, 160);
  assert(address > 0n, 'ZeroHolder');
  return address;
}

export function leaf(tree, row) {
  if (tree === 'H') return hash('HOLDER', subject(row.holder), row.commitment);
  tokenIndex(row.tokenId);
  if (tree === 'V') return hash('LIVE', row.tokenId, uint(row.statusWord, 161));
  assert.equal(tree, 'A');
  const i = uint(row.recordIndex, 5);
  const e = uint(row.expOrdinal, 5);
  assert(e <= i, 'experience must already exist');
  assert.match(row.contentHash, /^0x[0-9a-f]{64}$/);
  const content = BigInt(row.contentHash);
  assert(content > 0n, 'ZeroContentHash');
  return hash('RECORD', uint(row.policyTag, 248), row.tokenId, subject(row.holder), i, e,
    uint(row.recordValidUntil, 64), content >> 128n, content & ((1n << 128n) - 1n));
}

export function pack(s) {
  return uint(s.active, 1) | (uint(s.namespaceValidUntil, 64) << 1n) |
    (uint(s.supersededMask, 32) << 65n) | (uint(s.revokedClaimMask, 32) << 97n) |
    (uint(s.revokedExpMask, 32) << 129n);
}

export function inWindow(tree, seq, current) {
  assert(tree === 'H' || tree === 'A');
  const s = uint(seq, 32);
  const n = uint(current, 32);
  assert(n <= (1n << BigInt(DEPTH[tree])), 'TreeCapacity');
  return s > 0n && s <= n && n - s < 64n;
}

const roleContext = ({ chainId, registry, holder }) =>
  abi.encode(['uint256', 'address', 'address'], [uint(chainId, 256), registry, holder]);
const scopeHash = (...items) =>
  keccak256(abi.encode(['uint256', 'address', 'bytes32', 'bytes32'], items));

export function encodeSession(base, { domain, message }) {
  const encoder = TypedDataEncoder.from({
    Session: SESSION.slice(8, -1).split(',').map(pair => {
      const [type, name] = pair.split(' ');
      return { type, name };
    }),
  });
  const { chainId, verifyingContract } = domain;
  const bind = keccak256(roleContext({ ...base, chainId }));
  const policy = scopeHash(chainId, base.credential, base.namespace, base.policyId);
  const scope = scopeHash(chainId, verifyingContract, message.eventId, message.benefitId);
  const digest = TypedDataEncoder.hash(domain, encoder.types, message);
  return {
    bindContextHash: bind, bindingContext: field(bind),
    policyHash: policy, policyTag: field(policy), scopeHash: scope, scope: field(scope),
    domainSeparator: TypedDataEncoder.hashDomain(domain), structHash: encoder.hash(message),
    sessionDigest: digest, sessionDigestField: field(digest),
  };
}

// The seed and the serialized bytes in the vectors are public deterministic test data.
export function fixtureKeys(seed, context) {
  const ikm = getBytes(seed);
  assert(ikm.length === 32 && ikm.some(Boolean), 'SeedLengthOrZero');
  const salt = Buffer.from('ERC8498/v03/hkdf-sha256-1');
  const ctx = getBytes(roleContext(context));
  const derive = role => {
    const info = Buffer.concat([Buffer.of(role), ctx]);
    const bytes = Buffer.from(hkdfSync('sha256', ikm, salt, info, 31));
    const value = uint(hexlify(bytes), 248);
    assert(value > 0n, 'ZeroKey');
    return { info: hexlify(info), okm: hexlify(bytes), value };
  };
  const nk = derive(1);
  const trap = derive(2);
  const commitment = hash('COMMIT', nk.value, trap.value);
  const payload = Buffer.concat([Buffer.from('E849'), Buffer.of(1),
    ...[toBeHex(context.chainId, 32), context.registry, context.holder,
      toBeHex(commitment, 32), seed].map(x => getBytes(x))]);
  assert.equal(payload.length, 141);
  return { salt: hexlify(salt), nk, trap, commitment, payload: hexlify(payload) };
}

export function restoreFixture(payload, trustedContext, registeredC) {
  const raw = getBytes(payload);
  assert.equal(raw.length, 141, 'BackupLength');
  assert.equal(hexlify(raw.subarray(0, 5)), '0x4538343901', 'BackupVersion');
  const keys = fixtureKeys(hexlify(raw.subarray(109)), trustedContext);
  assert(keys.payload === hexlify(raw) && keys.commitment === scalar(registeredC), 'BindingMismatch');
  return keys;
}

export function signalValues(name, values) {
  assert.deepEqual(Object.keys(values).sort(), [...SIGNALS[name]].sort(), 'SignalSet');
  return SIGNALS[name].map(k => {
    const n = scalar(values[k]);
    if (['policyTag', 'bindingContext', 'scope', 'sessionDigestField'].includes(k)) uint(n, 248);
    if (k === 'deadline') uint(n, 64);
    if (k === 'threshold') assert(n === 1n || n === 2n, 'Threshold');
    return n;
  });
}

// Layout-only sentinel points. These samples must never be used to verify a proof.
export function encodePoints({ pi_a, pi_b, pi_c }) {
  const coord = n => integer(n, FP, 'Fp');
  function point(x) {
    assert(Array.isArray(x) && x.length === 2);
    return x.map(coord);
  }
  assert.deepEqual(pi_b[2], ['1', '0']);
  assert.equal(pi_b.length, 3);
  for (const p of [pi_a, pi_c]) assert(p.length === 3 && p[2] === '1');
  return { a: point(pi_a.slice(0, 2)), b: pi_b.slice(0, 2).map(x => point(x).reverse()),
    c: point(pi_c.slice(0, 2)) };
}
