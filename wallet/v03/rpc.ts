// Public inputs only. The caller authenticates the deployment and chain endpoint.
import { AbiCoder, Interface, isHexString, keccak256, sha256, toQuantity, toUtf8Bytes } from 'ethers';
import { scalar, uint } from '../../tools/v03/codec.mjs';

export type Transport = (method: string, params: unknown[]) => Promise<unknown>;
export type Pinning = 'hash' | 'height';
export interface Deployment {
  chain: { chainId: string; startBlock: string; startBlockHash: string };
  source: {
    credential: string; namespace: string; policyId: string; issuer: string; controller: string;
    holderRegistry: string; revocationRegistry: string; namespaceState: string;
  };
  holderVerifier: string;
  holderVerifierSha256: string;
}
export interface Header { number: bigint; hash: string; parentHash: string }
export interface Head { seq: bigint; root: bigint }
export interface Heads { H: Head; A: Head; V: Head }
export interface Observed extends Heads {
  epoch: bigint; usesEnabled: boolean; updatesEnabled: boolean;
}
export interface RawLog {
  blockNumber: string; blockHash: string; transactionIndex: string; logIndex: string;
  transactionHash: string; address: string; topics: string[]; data: string; removed?: boolean;
}

export class StopAndResync extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'StopAndResync';
  }
}
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new StopAndResync(reason);
}

export function quantity(value: string): bigint {
  check(typeof value === 'string' && /^0x(0|[1-9a-f][0-9a-f]*)$/.test(value), 'InvalidQuantity');
  return uint(BigInt(value), 64);
}

function bytes(value: string, size: number) {
  check(isHexString(value, size) && value === value.toLowerCase() && BigInt(value) !== 0n, 'InvalidIdentifier');
}

const abi = AbiCoder.defaultAbiCoder();
export function tagOf(d: Deployment) {
  const { credential, namespace, policyId } = d.source;
  return BigInt(keccak256(abi.encode(['uint256', 'address', 'bytes32', 'bytes32'],
    [d.chain.chainId, credential, namespace, policyId]))) >> 8n;
}

export function validateDeployment(d: Deployment) {
  check(typeof d.chain.chainId === 'string' && /^[1-9][0-9]*$/.test(d.chain.chainId) && uint(d.chain.chainId, 256) > 0n, 'ChainId');
  check(typeof d.chain.startBlock === 'string' && /^(0|[1-9][0-9]*)$/.test(d.chain.startBlock), 'StartBlock');
  uint(d.chain.startBlock, 64);
  const s = d.source;
  for (const id of [d.chain.startBlockHash, s.namespace, s.policyId, d.holderVerifierSha256]) bytes(id, 32);
  const instances = [s.credential, s.holderRegistry, s.revocationRegistry, s.namespaceState, d.holderVerifier];
  for (const address of [...instances, s.issuer, s.controller]) bytes(address, 20);
  check(s.issuer !== s.controller && new Set(instances).size === instances.length, 'SourceCollision');
}

export const events = new Interface([
  'event HolderBound(uint32 index,address indexed holder,uint256 commitment,uint32 seq,uint256 newRoot)',
  'event RecordArchived(uint256 indexed policyTag,uint32 index,uint256 tokenId,address holder,uint8 recordIndex,uint8 expOrdinal,uint64 recordValidUntil,bytes32 contentHash,uint32 seq,uint256 newRoot)',
  'event ValidityUpdated(uint256 indexed policyTag,uint256 indexed tokenId,uint256 statusWord,uint64 seq,uint256 newRoot)',
]);
const topics = ['HolderBound', 'RecordArchived', 'ValidityUpdated'].map(name => events.getEvent(name)!.topicHash);
const readABI = new Interface([
  'function holderHead() view returns (uint32,uint256)',
  'function archiveHead() view returns (uint32,uint256)',
  'function validityHead() view returns (uint64,uint256)',
  'function policyOf(bytes32,bytes32) view returns ((bytes32,bytes32,address,bytes32,bytes32,string),(uint64,bool,bool))',
  'function treesOf(bytes32) view returns (address)',
  'function revocationsOf(bytes32) view returns (address)',
  'function activated() view returns (bool)',
  ...['chainId', 'policyTag'].map(name => 'function ' + name + '() view returns (uint256)'),
  ...['namespace', 'policyId', 'verifierCodeHash'].map(name => 'function ' + name + '() view returns (bytes32)'),
  ...['issuer', 'controller', 'trees', 'credential', 'registry', 'verifier', 'hasher']
    .map(name => 'function ' + name + '() view returns (address)'),
]);

export class PublicReader {
  readonly config: Deployment;
  readonly #send: Transport;
  readonly #pin: Pinning;

  constructor(config: Deployment, send: Transport, pin: Pinning) {
    validateDeployment(config);
    this.config = structuredClone(config);
    Object.freeze(this.config.chain);
    Object.freeze(this.config.source);
    Object.freeze(this.config);
    this.#send = send;
    check(pin === 'hash' || pin === 'height', 'InvalidPinningMode');
    this.#pin = pin;
  }

  async ensureChain() {
    const id = await this.#send('eth_chainId', []);
    check(id === toQuantity(this.config.chain.chainId), 'WrongChain');
  }

  async header(height: bigint | 'latest'): Promise<Header> {
    const tag = height === 'latest' ? height : toQuantity(height);
    const raw = await this.#send('eth_getBlockByNumber', [tag, false]) as
      { number: string; hash: string; parentHash: string } | null;
    check(raw && isHexString(raw.parentHash, 32), 'BlockUnavailable');
    bytes(raw.hash, 32);
    const number = quantity(raw.number);
    check(height === 'latest' || number === height, 'WrongHeight');
    return { number, hash: raw.hash, parentHash: raw.parentHash };
  }

  async logs(first: bigint, last: bigint): Promise<RawLog[]> {
    const s = this.config.source;
    const logs = await this.#send('eth_getLogs', [{
      fromBlock: toQuantity(first), toBlock: toQuantity(last),
      address: [s.holderRegistry, s.namespaceState], topics: [[...topics]],
    }]);
    check(Array.isArray(logs), 'LogsUnavailable');
    return logs;
  }

  async #observe(ref: string | { blockHash: string; requireCanonical: true }): Promise<Observed> {
    const { chain, source: s, holderVerifier, holderVerifierSha256 } = this.config;
    const ham = s.holderRegistry, av = s.namespaceState, r = s.revocationRegistry, c = s.credential;
    const read = async (to: string, method: string, args: unknown[] = []) => {
      const data = readABI.encodeFunctionData(method, args);
      const raw = await this.#send('eth_call', [{ to, data }, ref]);
      check(isHexString(raw), 'UnreadableSource');
      const decoded = readABI.decodeFunctionResult(method, raw);
      check(raw === readABI.encodeFunctionResult(method, decoded), 'NonCanonicalResponse');
      return decoded;
    };
    const expect = async (to: string, method: string, wanted: unknown, args: unknown[] = []) => {
      const [value] = await read(to, method, args);
      check((typeof value === 'string' ? value.toLowerCase() : value) === wanted, 'WrongSource:' + method);
    };
    const code = await this.#send('eth_getCode', [holderVerifier, ref]);
    check(isHexString(code) && code !== '0x' && sha256(code) === holderVerifierSha256, 'VerifierMismatch');
    const [hashes] = await read(ham, 'hasher');
    bytes(hashes.toLowerCase(), 20);
    await Promise.all([
      ...[ham, av, r, c].map(addr => expect(addr, 'chainId', BigInt(chain.chainId))),
      ...[av, r].flatMap(addr => [expect(addr, 'credential', c), expect(addr, 'namespace', s.namespace),
        expect(addr, 'policyId', s.policyId)]),
      expect(ham, 'verifier', holderVerifier), expect(ham, 'verifierCodeHash', keccak256(code)),
      expect(av, 'hasher', hashes.toLowerCase()), expect(av, 'policyTag', tagOf(this.config)), expect(av, 'registry', r),
      expect(r, 'trees', av), expect(r, 'activated', true),
      expect(r, 'issuer', s.issuer), expect(r, 'controller', s.controller),
      expect(c, 'treesOf', av, [s.namespace]), expect(c, 'revocationsOf', r, [s.namespace]),
    ]);
    const [holder, archive, validity, [definition, controls]] = await Promise.all([
      read(ham, 'holderHead'), read(av, 'archiveHead'), read(av, 'validityHead'),
      read(c, 'policyOf', [s.namespace, s.policyId]),
    ]);
    const auth = keccak256(abi.encode(['address', 'address'], [s.issuer, s.controller]));
    check(definition[2].toLowerCase() === c && definition[4] === auth && controls[0] > 0n, 'WrongPolicy');
    const policy = keccak256(abi.encode(
      ['bytes32', 'bytes32', 'bytes32', 'address', 'bytes32', 'bytes32', 'bytes32'],
      [s.namespace, definition[0], definition[1], c, definition[3], auth, keccak256(toUtf8Bytes(definition[5]))],
    ));
    check(policy === s.policyId, 'PolicyDigestMismatch');
    const head = ([seq, root]: readonly bigint[]) => ({ seq: seq!, root: scalar(root) });
    return { H: head(holder), A: head(archive), V: head(validity),
      epoch: controls[0], updatesEnabled: controls[1], usesEnabled: controls[2] };
  }

  async observe(header: Header): Promise<Observed> {
    const confirm = async () => check((await this.header(header.number)).hash === header.hash, 'BlockChanged');
    await confirm();
    if (this.#pin === 'hash') {
      const observed = await this.#observe({ blockHash: header.hash, requireCanonical: true });
      await confirm();
      return observed;
    }
    // Explicit fallback only. Repeat the entire fixed-height read, including wiring and controls.
    const ref = toQuantity(header.number);
    const first = await this.#observe(ref);
    await confirm();
    const second = await this.#observe(ref);
    await confirm();
    check(sameHeads(first, second) && first.epoch === second.epoch && first.usesEnabled === second.usesEnabled
      && first.updatesEnabled === second.updatesEnabled, 'InconsistentRead');
    return second;
  }
}

export function sameHeads(a: Heads, b: Heads) {
  return (['H', 'A', 'V'] as const).every(t => a[t].seq === b[t].seq && a[t].root === b[t].root);
}
