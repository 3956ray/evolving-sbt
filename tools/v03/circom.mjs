// Compile in a disposable workspace. Only the public M0 fixtures enter the WASM.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const compiler = join(import.meta.dirname, 'node_modules/circom2/cli.js');

export const version = '2.2.3';
export const options = ['--wasm', '--sym', '--r1cs', '--O1'];

async function compile(dir, name, fields, outputs = 1) {
  const report = execFileSync(process.execPath, [compiler, name + '.circom', ...options], {
    cwd: dir, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8',
  });
  // Positions alone would miss an extra signal appended after the expected set.
  const count = type => Number(report.match(new RegExp('public ' + type + ': ([0-9]+)'))?.[1]);
  assert.equal(count('outputs'), outputs, name + ' output count');
  assert.equal(count('inputs'), fields.length - outputs, name + ' public input count');
  const symbols = readFileSync(join(dir, name + '.sym'), 'utf8').trim().split(/\r?\n/);
  const byIndex = new Map(symbols.map(line => {
    const [, position, , signal] = line.split(',');
    return [Number(position), signal];
  }));
  for (const [i, field] of fields.entries()) {
    assert.equal(byIndex.get(i + 1), 'main.' + field, name + ' public index ' + i);
  }
  const js = join(dir, name + '_js');
  const build = require(join(js, 'witness_calculator.js'));
  const calc = await build(readFileSync(join(js, name + '.wasm')));
  return async input => (await calc.calculateWitness(input, true)).slice(1, fields.length + 1);
}

export async function withCircom(orders, run) {
  const info = execFileSync(process.execPath, [compiler, '--version'], { encoding: 'utf8' });
  assert(info.trim().split(/\r?\n/).includes('circom compiler ' + version), 'Circom version');
  const dir = mkdtempSync(join(tmpdir(), 'erc8498-m0-'));
  try {
    cpSync(join(import.meta.dirname, 'circom'), dir, { recursive: true });
    cpSync(join(import.meta.dirname, 'node_modules/circomlib/circuits'), join(dir, 'circomlib'),
      { recursive: true });
    const hashes = await compile(dir, 'HashSamples', ['hash3', 'hash9'], 2);
    const binding = await compile(dir, 'BindOrder', orders.HolderBind);
    const admission = await compile(dir, 'AdmissionOrder', orders.PrivateAdmission);
    let count = 0;
    async function hash(...args) {
      assert([3, 9].includes(args.length));
      const short = args.length === 3 ? args : Array(3).fill(0);
      const long = args.length === 9 ? args : Array(9).fill(0);
      count++;
      const result = await hashes({ short: short.map(BigInt), long: long.map(BigInt) });
      return result[args.length === 3 ? 0 : 1];
    }
    await run({ hash, binding, admission });
    return count;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
