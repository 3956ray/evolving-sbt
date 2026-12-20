import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';

const schema = JSON.parse(readFileSync(new URL('../../spec/v03/deployment.schema.json', import.meta.url)));
const valid = new Ajv2020({ strict: true }).compile(schema);

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

// Parse syntax first. JSON.parse collapses duplicate keys, so count key separators
// outside strings before and after serialization, including escaped spellings.
export function parseDeployment(text) {
  const object = JSON.parse(text);
  const count = raw => raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length;
  check(count(text) === count(JSON.stringify(object)), 'DuplicateKey');
  return validateDeployment(object);
}

export function validateDeployment(config) {
  if (!valid(config)) {
    const e = valid.errors[0];
    throw new Error('Schema ' + e.instancePath + ' ' + e.message);
  }
  const { chain, source, admission, circuits } = config;
  const chainId = BigInt(chain.chainId);
  check(chainId > 0n && chainId < 2n ** 256n && BigInt(chain.startBlock) < 2n ** 64n, 'ChainRange');
  check(source.issuer !== source.controller, 'AuthorityCollision');
  // This address has a public signing key in the test fixture.
  check(config.mode === 'fixture' || admission.gateSigner !== '0xf7ccd7823083b23b166d829c7dd496b04036472a',
    'FixtureSigner');
  const contracts = [source.credential, source.holderRegistry, source.revocationRegistry,
    source.namespaceState, admission.admissionContract, ...Object.values(circuits).map(c => c.verifier)];
  check(new Set(contracts).size === contracts.length, 'ContractCollision');
  const ids = admission.entrances.map(e => e.entranceId);
  check(new Set(ids).size === ids.length, 'DuplicateEntrance');
  return config;
}

export function validateCatalog(configs) {
  const rights = new Set();
  const gates = new Set();
  for (const cfg of configs) {
    const { chain: { chainId }, admission: a } = validateDeployment(cfg);
    const scope = [chainId, a.eventId, a.benefitId].join('/');
    const gate = chainId + '/' + a.admissionContract;
    check(!rights.has(scope), 'DuplicateEntitlement');
    check(!gates.has(gate), 'GateReuse');
    rights.add(scope);
    gates.add(gate);
  }
}

// Compare values already obtained by the caller. No RPC, trust bootstrap or
// production authorization in the M0 tool. Fixture mode is explicit, never inferred.
export function compareSnapshot(config, snapshot, { fixture = false } = {}) {
  const { mode, source, chain, admission, circuits, encoding } = validateDeployment(config);
  check(mode === (fixture ? 'fixture' : 'deployment'), 'WrongMode');
  check(isDeepStrictEqual(snapshot?.chain, chain) && snapshot.canonical === true, 'ChainMismatch');
  check(isDeepStrictEqual(snapshot.source, source), 'SourceMismatch');
  check(snapshot.revocationActive === true, 'RevocationInactive');
  const writers = [source.credential, source.revocationRegistry];
  check(isDeepStrictEqual(snapshot.tree, {
    policyId: source.policyId, namespace: source.namespace, archiveWriters: [writers[0]],
    validityWriters: writers, holderRegistry: source.holderRegistry,
  }), 'TreeMismatch');
  check(isDeepStrictEqual(snapshot.encoding, encoding), 'EncodingMismatch');
  check(isDeepStrictEqual(snapshot.circuits, circuits), 'CircuitMismatch');
  const { confirmation, ...gate } = admission;
  check(isDeepStrictEqual(snapshot.gate, gate), 'AdmissionMismatch');
  check(Array.isArray(snapshot.confirmations) && snapshot.confirmations.includes(confirmation),
    'ConfirmationUnsupported');
}
