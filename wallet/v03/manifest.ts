// Node-side adapter from the authenticated M0 file to the public state reader.
// Only the caller can authenticate the expected digest. No RPC discovery of trust anchors.
import { sha256 } from 'ethers';
import { parseDeployment } from '../../tools/v03/deployment.mjs';
import { check, StopAndResync, validateDeployment } from './rpc.ts';
import type { Deployment } from './rpc.ts';

export function deploymentFromManifest(bytes: Uint8Array, trustedSha256: string): Deployment {
  const copy = Uint8Array.from(bytes);
  check(sha256(copy) === trustedSha256, 'ManifestDigestMismatch');
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(copy);
    const manifest = parseDeployment(text);
    check(manifest.mode === 'deployment', 'FixtureManifest');
    const bind = manifest.circuits.HolderBind;
    const config = {
      chain: manifest.chain,
      source: manifest.source,
      holderVerifier: bind.verifier,
      holderVerifierSha256: bind.artifacts.verifierRuntime,
    };
    validateDeployment(config);
    return config;
  } catch (err) {
    if (err instanceof StopAndResync) throw err;
    throw new StopAndResync('InvalidManifest');
  }
}
