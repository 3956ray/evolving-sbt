// Isolate the src-only build, then check it against both the old profile and the M0 declarations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'erc8498-m1-build-'));
const out = join(work, 'out');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const get = (name, unit = name) => read(join(out, unit + '.sol', name + '.json'));
const contracts = {
  EvolvingSBTV03: ['EvolvingSBT', [
    'MAX_NAMESPACES()', 'chainId()', 'factory()', 'namespaces(uint256)', 'revocationsOf(bytes32)', 'treesOf(bytes32)',
  ]],
  ContributionRevocationRegistryV03: ['ContributionRevocationRegistry', ['trees()']],
  HolderBindingRegistry: ['IHolderTree', ['chainId()', 'hasher()', 'verifier()', 'verifierCodeHash()']],
  ZkNamespaceState: ['INamespaceTrees', [
    'chainId()', 'claimIndexPlusOne(uint256,bytes32)', 'credential()', 'experienceOrdinalPlusOne(uint256,bytes32)',
    'hasher()', 'namespace()', 'policyId()', 'policyTag()', 'registry()', 'statusWord(uint256)',
    'syncBurn(uint256)', 'syncLifecycle(uint256)', 'syncRecord(uint256)', 'syncRevocation(uint256,bool,bytes32)',
  ]],
  NamespaceFactory: [null, ['create(bytes32,bytes32,address,address)', 'hasher()']],
  PoseidonBN254: [null, ['hash3(uint256[3])', 'hash9(uint256[9])', 'roundConstants()']],
  RoundConstants: [null, []],
  Parameters: [null, []],
  StateTrees: [null, []],
};
const normalize = val => JSON.stringify(val, (k, v) => ['internalType', 'name'].includes(k) ? undefined : v);
function checkAbi(name, artifact) {
  const [ref, extra] = contracts[name];
  const base = !ref ? { methodIdentifiers: {}, abi: [] } :
    get(ref, ref.startsWith('I') ? 'IPrivateAdmission' : ref);
  const want = [...Object.keys(base.methodIdentifiers), ...extra].sort();
  const ids = artifact.methodIdentifiers;
  assert.deepEqual(Object.keys(ids).sort(), want, name + ' public surface changed');
  for (const [signature, selector] of Object.entries(base.methodIdentifiers)) {
    assert.equal(ids[signature], selector, signature);
  }
  for (const desc of base.abi.filter(a => ['function', 'event', 'error'].includes(a.type))) {
    assert(artifact.abi.some(x => x.name === desc.name && normalize(x) === normalize(desc)),
      name + ' changed return type, mutability or field layout in ' + desc.name);
  }
  assert(!artifact.abi.some(x => ['fallback', 'receive'].includes(x.type)));
  const events = base.abi.filter(x => x.type === 'event').map(x => x.name);
  if (name === 'EvolvingSBTV03') events.push('NamespaceConnected');
  assert.deepEqual(artifact.abi.filter(x => x.type === 'event').map(x => x.name).sort(), events.sort());
  const stateful = artifact.abi.filter(x => x.type === 'function' && !['pure', 'view'].includes(x.stateMutability));
  const allowedWrites = [
    ...base.abi.filter(x => x.type === 'function' && !['pure', 'view'].includes(x.stateMutability)).map(x => x.name),
    ...extra.filter(x => x.startsWith('sync') || x.startsWith('create(')).map(x => x.split('(')[0]),
  ];
  assert.deepEqual(stateful.map(x => x.name).sort(), allowedWrites.sort());
  return want.length;
}

try {
  execFileSync('forge', ['build', 'src', '--sizes', '--out', out, '--cache-path', join(work, 'cache')],
    { cwd: project, stdio: 'pipe' });
  const seen = new Set();
  for (const unit of readdirSync(out).filter(path => path.endsWith('.sol')).sort()) {
    for (const file of readdirSync(join(out, unit)).filter(f => f.endsWith('.json'))) {
      const a = read(join(out, unit, file)), meta = a.metadata;
      const [[path, name]] = Object.entries(meta.settings.compilationTarget);
      for (const imported of Object.keys(meta.sources)) {
        assert(/^(src\/|spec\/v03\/IPrivateAdmission\.sol$|lib\/openzeppelin-contracts\/contracts\/)/.test(imported),
          'unexpected dependency ' + imported);
      }
      if (!path.startsWith('src/v03/') || a.bytecode.object === '0x') continue;
      assert(Object.hasOwn(contracts, name) && !seen.has(name), 'unexpected module ' + name);
      seen.add(name);
      assert.equal(meta.compiler.version.split('+')[0], '0.8.30');
      assert.equal(meta.settings.evmVersion, 'cancun');
      assert.deepEqual(meta.settings.optimizer, { enabled: true, runs: 200 });
      const count = checkAbi(name, a);
      // Compare actual constructor bytes. RoundConstants returns raw data, checked on Anvil.
      const tested = read(join(project, 'out', unit, file));
      assert(a.bytecode.object === tested.bytecode.object, name + ' differs from the tested build');
      console.log('src only · %s · %d selectors · same creation bytes', name, count);
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(contracts).sort());
  const core = get('IEvolvingSBT').methodIdentifiers;
  assert.equal(Object.keys(core).length, 3);
  const interfaceId = Object.values(core).reduce((n, sel) => (n ^ Number.parseInt(sel, 16)) >>> 0, 0);
  assert.equal(interfaceId, 0x86ebb4d4);
  console.log('M1 · 0x86ebb4d4 · v0.2 ABI + M0 tree interfaces · no test imports or extra selectors');
} finally {
  rmSync(work, { recursive: true, force: true });
}
