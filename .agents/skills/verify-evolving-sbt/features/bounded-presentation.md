# F07 — Bounded private qualification

A reviewer asks the holder to prove two current contributions from a fixed two-holder fixture. This deployment accepts another presentation for a fresh challenge. The one-time entitlement ledger is covered by [F08](private-admission.md).

## Entry and drive

From the repository root run `python3 script/demo-v03.py`. It starts a fresh local Anvil, provisions Alice and Bob, deploys a generated Groth16 verifier, and submits through the reviewer account. The [user guide](../../../../demo/v03/README.md) also documents the optional pairing and browser demonstration.

1. Alice proves two valid records; Bob selects a different pair. A matching `Verified(challenge)` event is mined for each successful submission.
2. Expiry, an altered public response and a spent challenge reject. Bob's secret cannot open Alice's registration.
3. An unrelated withdrawal makes Alice's existing proof stale. Alice can refresh her proof and complete the same pending request. Withdrawal of Alice's own required record prevents a fresh proof using that pair.

The evidence directory printed by the CLI contains `result.json`, public calldata, proof inputs and receipts. Verify the node stopped and the build scratch was removed. These local fixtures demonstrate the two-holder, first-three-position, threshold-two circuit. The test wallet in the optional browser workflow is provisioned by the service.
