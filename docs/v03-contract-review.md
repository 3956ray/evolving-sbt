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

## First receipt comparison against `27b7101`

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

## Redemption profile against `17fb89d`

Both runs used the same Solidity 0.8.30 optimizer settings, Cancun Anvil 1.9.0, Node 24.21.0 and development proving parameters. The baseline used the contracts and circuit from commit `17fb89d`. Both runs mined the south entrance first. Different proof bytes, signatures and nonces cause small variations in intrinsic gas. The current circuit has the same nine public inputs.

| Mined operation | Baseline gas | Candidate gas | Reduction |
|---|---:|---:|---:|
| Successful south entrance | 364,529 | 333,796 | 8.43% |
| Duplicate north entrance in the same block | 37,722 | 36,249 | 3.90% |
| Rejected old proof after own contribution withdrawal | 65,874 | 51,276 | 22.16% |
| Rejected old proof after another holder's withdrawal | 65,946 | 51,264 | 22.26% |
| Claim withdrawal | 765,498 | 765,498 | 0% |
| Experience withdrawal | 767,942 | 767,942 | 0% |

The following components add up to the successful receipt. The namespace reader still checks the policy, activation, recent archive root and current validity root. The holder archive is checked separately. On the compact entry point the gate reconstructs policy, scope, threshold, deadline and challenge. The original full-input entry point remains callable and shares the same two spend mappings.

| Transaction component | Baseline gas | Candidate gas |
|---|---:|---:|
| Intrinsic charge, including 836 and 676 bytes of calldata respectively | 32,036 | 30,220 |
| ECDSA signer recovery | 3,000 | 3,000 |
| Namespace checks | 22,213 | 6,948 |
| Holder archive check | 2,501 | 2,501 |
| Groth16 verifier | 242,302 | 227,588 |
| Gate storage reads and writes | 44,400 | 44,400 |
| Admission event | 1,875 | 1,875 |
| Remaining gate execution, including call overhead | 16,202 | 17,264 |

The verifier prepares the three fixed event scalars from the original verification key. The successful verifier call issued six BN254 scalar multiplications and six additions, previously nine each. Both versions paid 181,000 gas for the four-pair pairing check. Preparing a specific context cost 103,172 gas, equivalent to eight successful checks at the measured 14,714 gas verifier saving. The generic path still verifies unprepared contexts.

During namespace registration the bound observer can subscribe to the authenticated source's use-control changes. Its canonical registry reports the issuer's one-time activation. If either notification fails, the source transaction reverts. The current deployment stores these flags in the unused high bits of its 248-bit policy tag and masks them out when returning the tag or hashing a record. New observers on earlier sources use their live narrow or full getter. Earlier observers on the new source keep polling. Solidity tests exercise both mixed versions, source authorization, chain changes, failed notifications and re-enabling a paused policy.

| Setup or policy transaction | Baseline gas | Candidate gas |
|---|---:|---:|
| Deploy proof verifier | 540,160 | 1,131,273 |
| Deploy SBT | 4,487,066 | 4,550,016 |
| Deploy namespace state | 3,234,851 | 3,336,695 |
| Register namespace and deploy canonical registry | 1,160,316 | 1,206,713 |
| Activate registry | 44,705 | 54,926 |
| Deploy one admission contract | 1,124,829 | 1,242,579 |
| Prepare one event context | 0 | 103,172 |
| Disable / enable policy use | 35,165 / 35,177 | 45,773 / 45,778 |

For one fresh namespace and one event, these deployment, registration, activation and preparation changes add 1,033,447 gas. At 30,733 gas saved per successful admission this amortizes after roughly 34 admissions, excluding subsequent policy changes. Successful redemption remains above the target of 291,623 gas for a 20% reduction from `17fb89d`.

In the candidate's sampled successful transaction, the pairing, six scalar multiplications, two spend writes, intrinsic charge, signature recovery and admission event alone consumed 292,095 gas. The 20% target therefore requires a change to at least one of these costs or the encoded transaction, beyond optimizing the remaining root checks and gate instructions.

The corresponding evidence directories are `17fb89d-redemption-profile-r4` and `17fb89d-optimized-redemption-profile-r2` under the repository parent's `verification-evidence/`. Read `redemption-profile.json` for the successful transaction hash and opcode/call trace, `deployment-receipts.json` for setup costs, and `benchmark-receipts.json` for withdrawals and gate operations. Both Pstack runs retained their evidence after cleanup. The candidate also passed all 103 Solidity tests with the project's pinned Forge 1.7.1.

## Residual risks and limits

- Burn synchronously updates all private namespace observers initialized for that token. Burn gas grows with their count, and a misconfigured observer can block it. Measure the intended namespace fanout and budget before using this design at larger scale.
- Deployments must pin the intended credential, observer, holder registry, Poseidon contracts, verifier and verification key. A separate admission contract creates a separate entitlement scope. Both doors must use the same contract. The local setup is for development.
- A hot holder or record archive can evict a still-pending history root after 64 newer writes. A change to the current validity root forces affected submissions to refresh. The profile bounds enrollment and archive depth, token indices and each credential's history.
- Authorization is scoped to a bound holder, without a universal one-person guarantee. Public historical data, a small eligible cohort, entrance, sender, timing and within-benefit nullifier reuse can support inference. A chain receipt establishes canonical execution at that block; operators must select their own finality policy.
