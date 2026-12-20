import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateDeployment, parseDeployment, validateCatalog, compareSnapshot } from './deployment.mjs';

const raw = readFileSync(new URL('../../vectors/v03/deployment.example.json', import.meta.url), 'utf8');
const cfg = parseDeployment(raw);
const { source: s, chain, encoding, circuits, admission: { confirmation, ...gate } } = cfg;
const snapshot = {
  canonical: true, chain, source: s, encoding, circuits, gate, confirmations: [confirmation],
  revocationActive: true, tree: {
    namespace: s.namespace, policyId: s.policyId, archiveWriters: [s.credential],
    validityWriters: [s.credential, s.revocationRegistry], holderRegistry: s.holderRegistry,
  },
};

test('one ledger, two entrances, fixture only', () => {
  assert.equal(gate.entrances.length, 2);
  validateCatalog([cfg]);
  compareSnapshot(cfg, snapshot, { fixture: true });
  assert.throws(() => compareSnapshot(cfg, snapshot), /WrongMode/);
  assert.throws(() => parseDeployment(raw.replace('"mode":', '"mod\\u0065":"deployment","mode":')),
    /DuplicateKey/);
});

test('a deployment requires all six nonzero fingerprints per circuit', () => {
  const c = structuredClone(cfg);
  c.mode = 'deployment';
  const observations = structuredClone(snapshot);
  for (const [i, circuit] of Object.values(c.circuits).entries()) {
    assert.throws(() => validateDeployment(c), /Schema/);
    const keys = ['r1cs', 'wasm', 'zkey', 'verificationKey', 'verifierSource', 'verifierRuntime'];
    circuit.artifacts = Object.fromEntries(keys.map((k, j) =>
      [k, '0x' + (1 + j + 6 * i).toString(16).repeat(64)]));
  }
  assert.throws(() => validateDeployment(c), /FixtureSigner/);
  c.admission.gateSigner = '0x' + '77'.repeat(20);
  observations.gate.gateSigner = c.admission.gateSigner;
  observations.circuits = structuredClone(c.circuits);
  compareSnapshot(c, observations);
  observations.circuits.PrivateAdmission.artifacts.wasm = c.circuits.HolderBind.artifacts.wasm;
  assert.throws(() => compareSnapshot(c, observations), /CircuitMismatch/);
  c.circuits.PrivateAdmission.artifacts.zkey = '0x' + '0'.repeat(64);
  assert.throws(() => validateDeployment(c), /Schema/);
});

for (const [name, mutate, reason = /Schema/] of [
  ['draft fingerprints', c => c.mode = 'deployment'],
  ['missing contract', c => delete c.source.credential],
  ['missing entrance relayer', c => delete c.admission.entrances[0].relayer],
  ['missing root window', c => delete c.encoding.rootWindow],
  ['no entrances', c => c.admission.entrances = []],
  ['confirmation downgrade', c => c.admission.confirmation = 'unconfirmed'],
  ['empty block hash', c => c.chain.startBlockHash = '0x' + '00'.repeat(32)],
  ['wrong chain type', c => c.chain.chainId = 31337],
  ['unexpected artifacts', c => c.circuits.HolderBind.artifacts = {}],
  ['unknown flag', c => c.disabledVerifier = true],
  ['user threshold', c => c.admission.threshold = 3],
  ['unknown frame', c => c.encoding.frameVersion = 'short'],
  ['KDF version', c => c.encoding.derivationVersion = '2'],
  ['wrong domain', c => c.admission.domainVersion = '2'],
  ['signal order', c => c.circuits.PrivateAdmission.publicSignals.reverse()],
  ['zero signer', c => c.admission.gateSigner = '0x' + '0'.repeat(40)],
  ['zero duration', c => c.admission.maxSessionSeconds = 0],
  ['separate ledger', c => c.admission.entrances[1].ledger = s.credential],
  ['chain overflow', c => c.chain.chainId = String(2n ** 256n), /ChainRange/],
  ['zero chain', c => c.chain.chainId = '0', /ChainRange/],
  ['ambiguous block', c => c.chain.startBlock = '0100'],
  ['block overflow', c => c.chain.startBlock = String(2n ** 64n), /ChainRange/],
  ['role collision', c => c.source.controller = s.issuer, /AuthorityCollision/],
  ['shared verifier', c => c.circuits.HolderBind.verifier = circuits.PrivateAdmission.verifier, /ContractCollision/],
  ['duplicate entrance', c => c.admission.entrances[1].entranceId = gate.entrances[0].entranceId, /DuplicateEntrance/],
]) test('reject config / ' + name, () => {
  const c = structuredClone(cfg);
  mutate(c);
  assert.throws(() => validateDeployment(c), reason);
});

test('catalog rejects split ledgers and gates assigned to two benefits', () => {
  const other = structuredClone(cfg);
  other.admission.admissionContract = '0x' + '7'.repeat(40);
  assert.throws(() => validateCatalog([cfg, other]), /DuplicateEntitlement/);
  other.admission.benefitId = gate.eventId;
  validateCatalog([cfg, other]);
  other.admission.admissionContract = gate.admissionContract;
  assert.throws(() => validateCatalog([cfg, other]), /GateReuse/);
});

for (const [reason, mutate] of [
  ['ChainMismatch', o => o.canonical = false],
  ['ChainMismatch', o => o.chain.startBlockHash = s.policyId],
  ['SourceMismatch', o => o.source.issuer = s.controller],
  ['RevocationInactive', o => o.revocationActive = false],
  ['TreeMismatch', o => o.tree.policyId = s.namespace],
  ['TreeMismatch', o => o.tree.validityWriters.pop()],
  ['EncodingMismatch', o => o.encoding.rootWindow++],
  ['CircuitMismatch', o => o.circuits.HolderBind.verifier = circuits.PrivateAdmission.verifier],
  ['AdmissionMismatch', o => o.gate.entrances.pop()],
  ['AdmissionMismatch', o => o.gate.threshold = 1],
  ['ConfirmationUnsupported', o => o.confirmations = ['latest']],
]) test('reject observation / ' + reason + ' / ' + mutate.toString(), () => {
  const o = structuredClone(snapshot);
  mutate(o);
  assert.throws(() => compareSnapshot(cfg, o, { fixture: true }), new RegExp(reason));
});

test('the catalog CLI requires explicit fixture mode and checks the full file set', () => {
  const path = s => fileURLToPath(new URL(s, import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [path('check-config.mjs'), ...args], { encoding: 'utf8' });
  const file = path('../../vectors/v03/deployment.example.json');
  assert.equal(run().status, 1);
  assert.match(run(file).stderr, /WrongMode/);
  const sample = run('--fixture', file);
  assert.equal(sample.status, 0);
  assert.match(sample.stdout, /2 entrances \/ SHA-256 [a-f0-9]{64}/);
  const duplicate = run('--fixture', file, file);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /DuplicateEntitlement/);
});
