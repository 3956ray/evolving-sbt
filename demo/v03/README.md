# v0.3 · Private presentation of current SBT qualifications

[中文说明](README.zh-CN.md)

For the three-tree profile with one-time redemption, run `python3 script/demo-private-admission.py`. [Dual-gate acceptance guide](private-admission.md)

The following guide covers the earlier bounded qualification and browser demonstration.

A reviewer asks an SBT holder to prove two distinct contributions are currently valid. The holder generates a Groth16 proof. The reviewer submits it to a contract on local Anvil and can inspect the public inputs and the matching receipt. The same contract and circuit serve the command-line and browser demos.

## Run from the repository root

Use Python 3, Node.js 22+ with npm, and Foundry with Forge and Anvil on PATH. Initialize the pinned Git submodules once. The core demo dependency versions are recorded in the checked-in `package-lock.json`. It then compiles the circuit and generates local development parameters. Subsequent runs reuse the parameters. Both launchers start a disposable chain.

```sh
git submodule update --init --recursive
python3 script/demo-v03.py
```

**A · Automated acceptance.** The script exercises successful presentations and negative cases. Expected circuit errors appear during negative tests. Look for the final PASS and a zero exit status. The printed evidence directory survives cleanup. Open `result.json` for timings, gas and failed-transaction status, or `alice-qualified.json` for calldata, sender, public inputs and the event.

**B · Browser demo.** Run `python3 script/proof-studio.py`, open the printed address and create a request. Open its wallet link in a second window, confirm the presentation, then inspect the receipt in either window. For a phone on a trusted Wi-Fi network, use `python3 script/proof-studio.py --lan <computer-private-IPv4>` and open the reviewer page on the computer via loopback. Scan the QR code on the phone and enter the separately displayed demo pairing code. Stop the launcher with Ctrl+C.

## What to check

| Action | Expected result |
|---|---|
| Alice presents two current contributions. Bob presents a different pair from his three records. | Both pass. The presentation calldata omits the holder address, token ID and selected record indices. |
| Change the challenge, alter the public response, reuse an accepted request, or submit after expiry. | Verification rejects the submission. |
| Try to open Alice's registered binding with Bob's secret. | The circuit rejects the witness. |
| Revoke Bob's contribution after Alice generates her proof. | The verifier rejects the stale root. Alice can refresh and complete the same pending request. |
| Revoke Alice's B after she generates her proof. | Her old proof transaction reverts. The request remains unused, her SBT retains its history and the withdrawn pair cannot satisfy the circuit. |

## How verification works

1. The [fixture](fixture.mjs) issues real SBT records and deploys the v0.2 qualification policy. Each holder registers a commitment derived from their address and secret.
2. The [presentation contract](../../src/demo/LocalPresentation.sol) reads the same two holders and three possible pairs per holder for every request. It computes the holder binding tree once during enrollment. Each use reads current pair validity and commits the two three-bit masks, in token order, together with that binding root. The verifier can skip a redundant pair read because only one version of an experience can be current.
3. The [circuit](Presentation.circom) proves that the presenter knows the bound secret, that their chosen pair is valid in the snapshot, and that their response matches this request. Its public inputs are the shared root, challenge and response.
4. When the reviewer submits the proof, the contract recomputes the root from current chain state, checks the request and verifies Groth16. A successful receipt records the challenge as accepted. A fresh request can verify the same holder again.

## Cost and privacy boundaries

The CLI measures local Node/WASM proof generation and whole-transaction gas. Gas includes reading the candidate set, checking the root, verifying Groth16 and writing the accepted request. Use the output as a baseline for future changes. See the [local performance comparison](performance.md) for the measurement boundaries, enrollment costs and reproduction commands.

This prototype has two candidate holders, up to three record positions per credential and a threshold of two. Issuance, bindings and candidate records are public. A small eligible population can identify a presenter by inference. The browser service provisions Alice's test secret and LAN mode uses HTTP. Production wallet enrollment, a large-cohort state design, audited setup and mobile benchmarks are outside the demonstrated scope.
