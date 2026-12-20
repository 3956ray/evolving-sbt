import assert from 'node:assert/strict';
import { Interface, SigningKey, computeAddress, id, keccak256, recoverAddress } from 'ethers';
import { encodePoints } from './codec.mjs';

const session = '(bytes32 eventId,bytes32 benefitId,bytes32 entranceId,address relayer,bytes16 nonce,uint64 deadline)';
const proof = '(uint256[2] a,uint256[2][2] b,uint256[2] c)';
const presentation = '(uint256 holderRoot,uint256 archiveRoot,uint256 validityRoot,uint256 nullifier,' + proof + ' proof)';
const types = [
  'function bind(uint256,' + proof + ')',
  'function sessionDigest(' + session + ') view returns (bytes32)',
  'function usedSessions(bytes16) view returns (bool)',
  'function consumed(uint256) view returns (bool)',
  'function redeem(' + session + ',bytes,' + presentation + ')',
  'event HolderBound(uint32,address indexed,uint256,uint32,uint256)',
  'event RecordArchived(uint256 indexed,uint32,uint256,address,uint8,uint8,uint64,bytes32,uint32,uint256)',
  'event ValidityUpdated(uint256 indexed,uint256 indexed,uint256,uint64,uint256)',
  'event PrivateAdmitted(bytes32 indexed,bytes32 indexed,uint256 indexed)',
];
export const ERRORS = ['InvalidSession', 'WrongRelayer', 'InvalidGateSignature', 'InvalidField',
  'SessionAlreadyUsed', 'AlreadyConsumed', 'InvalidConfiguration', 'UsesDisabled', 'UnknownHolderRoot',
  'UnknownArchiveRoot', 'InvalidValidityRoot', 'InvalidProof'];

// Public, fixed test key. Use only for the frozen synthetic sessions on chain 31337.
function gateSignatures(base, cfg) {
  assert.equal(cfg.mode, 'fixture');
  const key = new SigningKey(id('ERC8498/v03/PUBLIC/fixture/gateSigner/never-fund'));
  const signer = computeAddress(key);
  assert.equal(signer.toLowerCase(), cfg.admission.gateSigner);
  const signed = {};
  for (const { id, domain, expected } of base.sessions.slice(0, 3)) {
    assert.equal(domain.chainId, 31337);
    const signature = key.sign(expected.sessionDigest).serialized;
    assert.equal(recoverAddress(expected.sessionDigest, signature), signer);
    signed[id] = signature;
  }
  return signed;
}

export function abiExamples(base, keys, admission, cfg) {
  const source = { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']],
    pi_c: ['7', '8', '1'] };
  const points = encodePoints(source);
  const gate = new Interface([...types, ...ERRORS.map(k => 'error ' + k + '()')]);
  const holder = keys.entries[0].signals;
  const signals = admission.views[0].signals;
  const verify = values => {
    const verifier = new Interface(['function verifyProof(uint256[2],uint256[2][2],uint256[2],uint256['
      + values.length + ']) view returns (bool)']);
    return verifier.encodeFunctionData('verifyProof', [points.a, points.b, points.c, values]);
  };
  const [nullifier, holderRoot, archiveRoot, validityRoot] = signals;
  const signatures = gateSignatures(base, cfg);
  const calls = {
    bind: gate.encodeFunctionData('bind', [holder[0], points]),
    verifyBind: verify(holder),
    verifyAdmission: verify(signals),
    redeem: gate.encodeFunctionData('redeem', [base.sessions[0].message, signatures.north,
      { holderRoot, archiveRoot, validityRoot, nullifier, proof: points }]),
  };
  const events = {};
  function emit(name, fields) {
    const { data, topics } = gate.encodeEventLog(gate.getEvent(name), fields);
    events[name] = { topics, data };
  }
  // Distinct sentinels in every slot expose ordering and indexing differences.
  emit('HolderBound', [1, base.baseContext.holder, 3, 4, 5]);
  emit('RecordArchived', [1, 2, 3, base.baseContext.holder, 5, 6, 7, base.baseContext.namespace, 9, 10]);
  emit('ValidityUpdated', [1, 2, 3, 4, 5]);
  emit('PrivateAdmitted', [base.sessions[0].message.entranceId, base.sessions[0].expected.sessionDigest, nullifier]);
  return {
    purpose: 'Public fixture signatures. The sentinel points and event fields are for ABI checks only.',
    source, points, signatures, holder, signals, calls: Object.fromEntries(
      Object.entries(calls).map(([k, data]) => [k, { selector: data.slice(0, 10), keccak256: keccak256(data) }])),
    errors: Object.fromEntries(ERRORS.map(name => [name, gate.getError(name).selector])),
    events,
  };
}
