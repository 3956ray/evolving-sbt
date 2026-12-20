// Offline only. A successful result is never authorization to use a gate.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseDeployment, validateCatalog } from './deployment.mjs';

const files = process.argv.slice(2);
const mode = files[0] === '--fixture' ? 'fixture' : 'deployment';
if (mode === 'fixture') files.shift();

try {
  if (!files.length) throw new Error('usage: node tools/v03/check-config.mjs [--fixture] FILE [FILE ...]');
  const entries = files.map(file => {
    const bytes = readFileSync(file);
    const config = parseDeployment(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
    if (config.mode !== mode) throw new Error('WrongMode');
    return { config, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  validateCatalog(entries.map(x => x.config));
  console.log('Offline ' + mode + ' catalog only. Source trust, artifacts and live chain not verified.');
  entries.forEach(({ config, sha256 }, i) =>
    console.log(i + 1, config.profileVersion, config.admission.entrances.length, 'entrances / SHA-256', sha256));
} catch (error) {
  console.error('Rejected:', error instanceof SyntaxError ? 'InvalidJSON' : error.message);
  process.exitCode = 1;
}
