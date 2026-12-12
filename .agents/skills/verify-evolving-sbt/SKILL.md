---
name: verify-evolving-sbt
description: Exercise ERC-8498 credential and admission behavior on an owned Anvil, with real Groth16 proofs and transaction receipts for private admission. Maintain the project Feature Map and use pinned Foundry simulations for regression coverage.
---

# Verify Evolving SBT

Read the [Feature Map](features/README.md) and the recipe for the feature under review. Use the user-approved admission requirements, `docs/specification.md`, `docs/v0.2-revocation-and-admission.zh-CN.md` and `SECURITY.md` for expectations. Record a discrepancy when a run differs from a requirement; retain failed evidence.

## Launch

From the repository root, run the feature through the normal local product entry point:

```sh
.agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission
```

The private-admission route delegates to `python3 script/demo-private-admission.py`. Supply `--evidence /absolute/new/directory` to preserve evidence at a chosen location. The default evidence location is the sibling `verification-evidence` directory. Dependencies include Python 3, Node 22+, npm, Forge, Anvil, Solidity 0.8.30 and pinned Git submodules. Check `git submodule status`. Initialize missing ones with `git submodule update --init --recursive`. Dependency bootstrap can need network access. Use the tool versions recorded by the runner. CI pins Forge 1.7.1 for its gas assertions. No external wallets, login, public RPC or faucet are required.

## Doctor

Use the CLI's freshly spawned loopback node and its funded disposable accounts. Check chain ID 31337, fresh starting state, successful deployments and bytecode. Record the exact circuit/parameter identity used for the on-chain verifier. An HTTP response alone does not identify the right deployment. A stale proof is an expected rejection only after confirming the new validity root, the exact failure and transaction outcome. After unexpected failures, preserve the evidence and restart with a fresh chain.

## Drive

| Command option | Real user operation or simulation |
|---|---|
| `--feature private-admission` | Holder proves locally, two gate relayers compete to submit, issuer withdraws, verifier reads current state on Anvil |
| `--feature admission-studio` | Holder opens rendered gate QR in Chromium, enrolls, proves locally, submits to two entrances, and sees the issuer revoke a pending proof. [Browser prerequisites and recipe](features/admission-studio.md) |
| `--feature lifecycle` | Holder mints, attempts transfer and burns through the public ABI on Anvil |
| `--feature initialization`, `growth`, `validity`, `authorization` | Foundry simulations with signed transitions, dedicated sender/time controls and the repository's tests |
| `--feature qualification` | Foundry public registry and admission suites, including current qualification, correction and redemption |

The simulation routes verify named results in the structured suite output against `scripts/required-tests.json`. The full contract regression command is `forge test -vv`. Run `python3 -B -m unittest discover -s test -p 'test_check_admission.py'` for the terminal-side public receipt checker. The previous bounded presentation demo has its own [CLI and browser instructions](../../../demo/v03/README.md).

## Evidence and cleanup

Private admission requires real Groth16 proofs, mined success and failure receipts, state read-back, decoded public fields and a matching admission event before reporting an open gate. Use the [private admission recipe](features/private-admission.md) to interpret exactly what passed. `benchmark-receipts.json` ties the measured gas for enrollment, per-record issuance, withdrawal and gate transactions to their mined receipts. Compare the same operation, success status, fixture position, compiler and hardfork across builds.

Browser verification preserves `browser-actions.json` with public submissions, timings and screenshots, plus a post-cleanup hash manifest. For performance comparisons, select the same browser and chain toolchain, record page-first and repeat proof samples, and compare the successful transaction receipts. Use the [F09 measurement procedure](features/admission-studio.md#compare-browser-latency) and retain its raw observations. Name the wallet and device actually exercised. The local wallet and mobile viewport can both run on a desktop.

Keep wallet openings, signing keys and private witness inputs out of the evidence. Inspect the saved result after the node exits. Deployment or a proof file alone is insufficient.

For the lifecycle and simulation harness, inspect `actions.jsonl`, `report.json`, and the checksums in `sha256.json`. The lifecycle run also preserves its Anvil log. The helper stops its own subprocess, removes its temporary build and cache, and records closure. Leave the evidence and reusable local development setup cache intact. Results on Anvil describe this deployment, circuit, setup and toolchain.

## Maintain

When a feature changes, reconcile its recipe against the intended behavior, drive the documented route, record failures and re-run after harness fixes. Keep feature identifiers and normal entry points current. Include the actual execution mode whenever reporting coverage, especially for the earlier bounded demo, the three-tree flow, and simulated tests. [Pstack workflow sources](sources.md)
