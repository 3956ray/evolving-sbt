# Evolving SBT Feature Map

The public ABI is the entry point for credential and public admission operations. The v0.3 private admission CLI additionally drives local proof generation and two gate submissions. All verification routes use disposable local data.

| ID | Feature and user action | Executable route | Evidence |
|---|---|---|---|
| F01 | [Holder mints and burns a soulbound credential](lifecycle.md) | `verify.py --feature lifecycle` | Local Anvil receipts, ownership and balance |
| F02 | [Holder and authority initialize a namespace](initialization.md) | `verify.py --feature initialization` | Signed Foundry simulations |
| F03 | [Issuer appends or corrects an experience](growth.md) | `verify.py --feature growth` | History, revisions and distinct experience checks in simulation |
| F04 | [Application checks current usability](validity.md) | `verify.py --feature validity` | Time, lifecycle and policy checks in simulation |
| F05 | [Authorities authorize updates with replay protection](authorization.md) | `verify.py --feature authorization` | Predecessor, domain, epoch and signature checks in simulation |
| F06 | [Application qualifies and redeems public contributions](qualification.md) | `verify.py --feature qualification` | Public admission and issuer registry suites in simulation |
| F07 | [Holder demonstrates private current qualification](bounded-presentation.md) | `python3 script/demo-v03.py` | Local two-holder shared snapshot, challenge and receipt; optional paired browser walkthrough |
| F08 | [Holder proves and redeems anonymous admission across two gates](private-admission.md) | `verify.py --feature private-admission` | Three-tree witness, Groth16 verification, competing receipts, withdrawal and current chain state |
| F09 | [Holder presents a signed gate QR from a browser wallet](admission-studio.md) | `verify.py --feature admission-studio` | Rendered QR decode, local browser WASM, two wallets, both entrance receipts, issuer withdrawal, gate screenshots and comparable browser latency samples |

Run `verify.py` as `.agents/skills/verify-evolving-sbt/scripts/verify.py` from the repository root. F07 allows another presentation under a new challenge. F08 intentionally links a holder's attempts within one event benefit and admits it once. If the public candidate set has only one eligible holder, a chain observer may infer the presenter. Test results establish only the features exercised against the recorded source and toolchain.
