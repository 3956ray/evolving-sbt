// Check that the human review record and the executable fixture set identify
// the same candidate. No inference about reviewer approval is made here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import matrix from '../../spec/v03/acceptance.json' with { type: 'json' };
import manifest from '../../vectors/v03/manifest.json' with { type: 'json' };

const spec = new URL('../../spec/v03/', import.meta.url);
const read = file => readFileSync(new URL(file, spec), 'utf8');
const review = read('CHANGELOG.md').split(/^## /m)[1];
const rows = text => text.split('\n').filter(line => line.startsWith('| '))
  .map(line => line.split('|').slice(1, -1).map(x => x.trim()));

test('M0-09 identifies the exact candidate and frozen fixture by file digest', () => {
  assert.equal(review.split(' ')[0], manifest.profileVersion);
  for (const [file, version] of [['baseline', manifest.baseline], ['manifest', manifest.profileVersion]]) {
    const path = '../../vectors/v03/' + file + '.json';
    const digest = createHash('sha256').update(readFileSync(new URL(path, spec))).digest('hex');
    const entry = rows(review).find(row => row[0].endsWith('](' + path + ')'));
    assert.ok(entry?.[1].includes(version) && entry[1].includes(digest), 'Review ' + file + ' SHA-256 in M0-09');
  }
});

test('acceptance table and M0-09 use the same group IDs, tasks, evidence and X01 cases', () => {
  const groups = rows(read('acceptance.md')).filter(r => /^(D|X)\d+$/.test(r[0]));
  assert.deepEqual(groups.map(([id, name, task, count, , evidence]) => [id, name, task, count, evidence]),
    matrix.map(g => [g.id, g.title, g.task, String(g.cases.length), g.evidence]));
  const cases = matrix.filter(g => g.task.startsWith('M0-')).flatMap(g => g.cases);
  assert.ok(cases.every(c => c.delta === '0000'));
  assert.deepEqual(cases.map(c => c.layer), [...Array(5).fill('encoding'), 'config']);
  const recorded = rows(review).map(r => r[0]).filter(id => /^X01\.\d+$/.test(id));
  assert.deepEqual(recorded, cases.map(c => c.id));
  const feedback = rows(review).filter(r => /^[LR]\d+ /.test(r[0]));
  assert.deepEqual(feedback.map(r => r[0].split(' ')[0]), [
    'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'R1',
  ]);
  for (const [source, , , tasks, ids] of feedback) {
    assert.match(tasks, /M0-0[1-9]/, source);
    for (const id of ids.split('、')) assert.ok(matrix.some(g => g.id === id), source + ' / ' + id);
  }
});

test('all nine M0 work items and their local specification links resolve', () => {
  const tasks = rows(read('README.md')).map(r => r[0]).filter(id => /^M0-\d+$/.test(id));
  assert.deepEqual(tasks, Array.from({ length: 9 }, (_, i) => 'M0-0' + (i + 1)));
  for (const file of readdirSync(spec).filter(name => name.endsWith('.md'))) {
    for (const [, link] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
      const url = new URL(link, spec);
      if (url.protocol === 'file:') assert.ok(existsSync(url), file + ' / ' + link);
    }
  }
});
