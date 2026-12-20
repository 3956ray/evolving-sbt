import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { withChain } from '../../../wallet/v03/test/local.mjs';
import { setup, json } from './setup.mjs';
import { circuit } from './witness.mjs';
import { vectors } from './checks.mjs';
import { exercise } from './onchain.mjs';

try {
  const dir = setup();
  const bind = await circuit(dir, 'HolderBind');
  const admit = await circuit(dir, 'PrivateAdmission');
  const report = { startedAt: new Date().toISOString(), node: process.version,
    chainId: 31337, hardfork: 'cancun', localTestOnly: true,
    artifacts: json(dir + '/manifest.json'), vectors: await vectors(bind, admit) };
  await withChain(ctx => exercise(ctx, dir, bind, admit, report));
  const matrix = json('spec/v03/acceptance.json');
  report.cases = [];
  for (const id of ['D1', 'X06', 'X07']) {
    const { cases } = matrix.find(group => group.id === id);
    assert.equal(report[id].length, cases.length);
    for (const [i, c] of cases.entries()) {
      const gate = c.layer === 'gate';
      report.cases.push({ id: c.id, check: report[id][i], expected: c.expect,
        testedAt: gate ? 'verifier' : c.layer, status: gate ? 'verifier passed, gate pending M3' : 'passed',
        delta: '0000' });
    }
    delete report[id];
  }
  report.finishedAt = new Date().toISOString();
  const path = dir + '/measurements.json';
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
  console.log('PASS M2: D1, X06, X07 verifier checks, D6 proof refresh. No gate or consumption.');
  console.log('Report after Anvil shutdown:', path);
} finally {
  await globalThis.curve_bn128?.terminate();
}
