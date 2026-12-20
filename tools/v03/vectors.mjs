import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { abiExamples } from './abi.mjs';
import { FR, FP } from './codec.mjs';
import { version, options } from './circom.mjs';
import { crossCheck } from './cross-check.mjs';
import { parseDeployment } from './deployment.mjs';
import { asJSON, samples } from './fixtures.mjs';

const root = resolve(import.meta.dirname, '../..');
const dir = join(root, 'vectors/v03');
const read = file => readFileSync(join(dir, file), 'utf8');
const sha = content => createHash('sha256').update(content).digest('hex');
const args = process.argv.slice(2);
const write = args.length === 1 && args[0] === '--write';
assert(write || !args.length, 'usage: node tools/v03/vectors.mjs [--write]');

const inputs = ['baseline.json', 'deployment.example.json'];
const baseline = read(inputs[0]);
assert.equal(sha(baseline), '921cab089638e1e120c9d79fed0e1eb96208e708008954d8c180392f837fe637',
  'candidate.1 regression data must remain unchanged');
const base = JSON.parse(baseline);
const cfg = parseDeployment(read(inputs[1]));
assert.equal(cfg.mode, 'fixture');
const { keys, trees, admission } = samples(base, cfg);
const abi = abiExamples(base, keys, admission, cfg);
const files = new Map(Object.entries({ keys, trees, admission, abi }).map(([k, v]) => [k + '.json', asJSON(v)]));
const serialized = file => JSON.parse(files.get(file));
const checks = await crossCheck({ base, keys: serialized('keys.json'), trees: serialized('trees.json'),
  admission: serialized('admission.json') });
const lock = JSON.parse(readFileSync(join(import.meta.dirname, 'package-lock.json')));
const deps = lock.packages[''].devDependencies;
const parameters = ['circom2/circom.wasm', 'circomlib/circuits/poseidon.circom',
  'circomlib/circuits/poseidon_constants.circom', 'circomlib/circuits/bitify.circom',
  'circomlib/circuits/comparators.circom', 'circomlib/circuits/aliascheck.circom',
  'circomlib/circuits/binsum.circom', 'circomlib/circuits/compconstant.circom',
  'poseidon-lite/constants/3.js', 'poseidon-lite/constants/9.js'];
const hashes = (baseDir, names) => Object.fromEntries(
  names.map(name => [name, sha(readFileSync(join(baseDir, name)))]));
const manifest = {
  profileVersion: cfg.profileVersion, baseline: base.version, mode: 'fixture',
  format: 'UTF-8 JSON with LF. Unsigned large integers use decimal strings. Digests below use SHA-256.',
  scope: 'Encoding and WASM witness layout checks only. No Groth16 proof, live key or deployed verifier.',
  compiler: { circom: version, options, solc: '0.8.30' },
  encoding: cfg.encoding, fields: { Fr: FR, Fp: FP },
  poseidon: { initialState: 0, outputs: 1, full: 8, partialByArity: { 3: 56, 9: 60 } },
  dependencies: deps, parameterSha256: hashes(join(import.meta.dirname, 'node_modules'), parameters),
  sourceSha256: hashes(root, [
    'spec/v03/profile.md', 'spec/v03/state.md', 'spec/v03/session.md', 'spec/v03/proofs.md',
    'spec/v03/privacy.md', 'spec/v03/wallet.md', 'spec/v03/acceptance.md',
    'spec/v03/deployment.schema.json', 'spec/v03/IPrivateAdmission.sol', 'spec/v03/acceptance.json',
    'tools/v03/package.json', 'tools/v03/package-lock.json', 'tools/v03/codec.mjs', 'tools/v03/tree.mjs',
    'tools/v03/fixtures.mjs', 'tools/v03/abi.mjs', 'tools/v03/deployment.mjs', 'tools/v03/cross-check.mjs',
    'tools/v03/circom.mjs', 'tools/v03/circom/BindOrder.circom', 'tools/v03/circom/AdmissionOrder.circom',
    'tools/v03/circom/HashSamples.circom', 'tools/v03/vectors.mjs', 'tools/v03/codec.test.mjs',
    'tools/v03/check-config.mjs', 'tools/v03/deployment.test.mjs', 'tools/v03/scenarios.test.mjs',
    'tools/v03/review.test.mjs', 'test/v03/M0Vectors.t.sol',
  ]),
  vectorSha256: { ...hashes(dir, inputs), ...Object.fromEntries([...files].map(([k, v]) => [k, sha(v)])) },
  checks,
};
files.set('manifest.json', asJSON(manifest));
if (write) {
  // Never regenerate the frozen legacy file or the deployment input.
  for (const [name, data] of files) writeFileSync(join(dir, name), data);
}
assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.json')).sort(),
  [...inputs, ...files.keys()].sort(), 'unexpected vector file set');
for (const [name, data] of files) {
  if (read(name) !== data) throw new Error('vector drift in ' + name + ' (review before make v03-regenerate)');
}
console.log('M0 X01 /', cfg.profileVersion, '/ 9 sessions, 7 words, 4 window pairs, 8 tags');
console.log('circomlib WASM /', checks.hashes, 'hashes,', checks.paths, 'paths,',
  checks.bindings, 'bindings,', checks.presentations, 'presentations');
console.log('manifest SHA-256', sha(read('manifest.json')));
