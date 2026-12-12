# v0.3 private admission contract review

This internal source review covers the Solidity trust boundaries from signed issuance to private redemption, compared with `27b7101`. The execution target is a fresh Cancun Anvil. The generated verifier, Poseidon implementation and proving ceremony are dependencies. Production cryptographic assurance and mobile/network privacy require separate evaluation.

## Review findings

| Boundary | Finding and disposition |
|---|---|
| Namespace registration and revocation | The owner installs the observer during initial namespace registration. The observer creates its canonical revocation registry. Only the credential can supply accepted history or lifecycle changes, and only that registry can supply withdrawals. The inherited registry checks the authorized actor, withdrawal type and historical ID. A failed observer call reverts the source write. |
| Policy availability | Admission previously fetched the full policy definition, including its variable-length URI, to check one boolean. A long URI increased work for every eligible holder. The credential now exposes the live control directly. The gate obtains the trusted current validity check, recent archive check and bound policy tag in one call. The issuer's registry activation, chain and live policy are still checked at execution. A regression compares identical reads with short and 4 KiB URIs. |
| Historical and mutable roots | Ordinary append keeps the validity root. Corrections preserve the experience ordinal, append a new history slot and supersede the prior claim. Claim withdrawal and whole-experience withdrawal use separate masks. Only corrections store an explicit ordinal. The append-only trees now write only the newly completed frontier entry. Tests compare their roots to an independent level-by-level reduction through the 64-root eviction boundary. |
| Current validity | The 16 empty sibling hashes are fixed at deployment from the configured Poseidon function. One read of immutable, STOP-prefixed bytecode supplies the table for updates. Each actual state change still recomputes the complete path in its source transaction. Tests cover paused/full-capacity withdrawal, token isolation, suspend/resume/extend and atomic burn across two namespaces. |
| Holder and gate | Enrollment checks holder authorization, one binding per address, commitment uniqueness and the context-bound knowledge proof. The gate checks the session signer, domain, relayer, deadline, nonce, scoped nullifier, selected public signals, current roots and proof. Successful verification is followed by both spend writes in the same transaction. Race, stale-proof and unchanged-state receipts exercise these properties. |
| Interoperability | The new gate detects the compact reader via ERC-165. Earlier source and observer read interfaces remain available as fallbacks. New tests exercise both mixed-version paths and their rejection behavior. |

The signature verifier follows OpenZeppelin SignatureChecker for EOAs and ERC-1271 signers. The gas model distinguishes first and subsequent accesses to an account or storage slot. [OpenZeppelin cryptography](https://docs.openzeppelin.com/contracts/5.x/api/utils/cryptography) · [EIP-2929](https://eips.ethereum.org/EIPS/eip-2929)

## Receipt measurements

Each column represents one complete Anvil run, with 29 classified receipts, two relayers, a fresh local deployment and real Groth16 proofs. Forge 1.7.1 built both variants. Anvil 1.9.0 and Node 24.21.0 drove both. The candidate includes the revised admission circuit and its matching verifier. The two runs use fresh proofs and signatures, so small calldata-related differences are expected.

| Transaction | Baseline gas | Candidate gas | Reduction |
|---|---:|---:|---:|
| Alice issuance, mint + initialize + two appends | 2,206,713 | 2,149,776 | 2.58% |
| Alice's first append | 471,976 | 469,495 | 0.53% |
| Alice's second append | 460,802 | 438,336 | 4.88% |
| Alice claim withdrawal | 797,268 | 765,498 | 3.98% |
| Bob experience withdrawal | 799,629 | 767,942 | 3.96% |
| Successful redemption in the race | 383,959 | 364,505 | 5.07% |
| Duplicate redemption in the race | 37,746 | 37,698 | Within calldata variation |
| Old proof after Alice's withdrawal | 84,238 | 65,922 | 21.74% |
| Burn with one initialized privacy observer | 669,749 | 637,848 | 4.76% |

Use the Pstack entry point from the repository root to reproduce the current drive. Its evidence directory contains `benchmark-receipts.json`, which records transaction hashes, statuses, targets, block numbers and gas. The measured runs were `27b7101-receipts-baseline-r1` and `v03-opt-final-read-fallback-r1` under the repository parent's `verification-evidence/`. Local CI-toolchain regression evidence is under `solidity-review-27b7101.HRj8Th3P/`. All 99 Solidity tests passed on CI-pinned Forge 1.7.1. On local Forge 1.9.0, the three existing public admission gas-budget assertions failed; the 11 private tree/state tests passed.

```sh
.agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission
```

## Residual risks and limits

- Burn synchronously updates all private namespace observers initialized for that token. Burn gas grows with their count, and a misconfigured observer can block it. Measure the intended namespace fanout and budget before using this design at larger scale.
- Deployments must pin the intended credential, observer, holder registry, Poseidon contracts, verifier and verification key. A separate admission contract creates a separate entitlement scope. Both doors must use the same contract. The local setup is for development.
- A hot holder or record archive can evict a still-pending history root after 64 newer writes. A change to the current validity root forces affected submissions to refresh. The profile bounds enrollment and archive depth, token indices and each credential's history.
- Authorization is scoped to a bound holder, without a universal one-person guarantee. Public historical data, a small eligible cohort, entrance, sender, timing and within-benefit nullifier reuse can support inference. A chain receipt establishes canonical execution at that block; operators must select their own finality policy.
