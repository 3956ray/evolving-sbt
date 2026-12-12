# F08 — Local anonymous admission at two entrances

The same holder proves that a single SBT has the required distinct, currently valid contributions for an event benefit. North and south share its consumption ledger and submit with different relayers. The public proof statement binds its session, roots, policy and entitlement. Accepted issuance and published state updates are public.

## Launch and drive

From the repository root:

```sh
.agents/skills/verify-evolving-sbt/scripts/verify.py --feature private-admission
```

The runner starts a fresh Anvil, creates fixture accounts, deploys the issuer, three-tree state and verifier, and drives the actual credential, wallet and gate entry points. Use a fresh evidence directory for every run. No connected wallet or phone is required. F09 drives the same three-tree profile through the browser. F07 covers the earlier bounded presentation.

| Operation | Observable acceptance criterion |
|---|---|
| Present two eligible contributions | The holder generates a real Groth16 proof. The verifier accepts it and the matching receipt contains the admission event. |
| Append an unrelated signed record after proving | The current validity root is unchanged and the earlier archive root still passes at redemption. |
| Enter through both gates with different signed sessions | Both proofs derive the same event-benefit nullifier. At most one transaction succeeds; the rejected transaction emits no admission event and leaves its nonce unconsumed. |
| Select a different valid pair, or burn and reissue under the same holder | A fresh proof under the original benefit yields the spent nullifier and the new transaction fails without consuming its session. |
| Withdraw a required contribution after proof generation | The validity root changes in the withdrawal transaction. A previously valid proof is rejected, with no session or entitlement consumed. Historical records remain available. |
| Refresh after an unrelated withdrawal | A still-qualified holder generates a proof against the new current root and may use the original unexpired, unconsumed session. |
| Inspect the successful submission | Decode the executable call, public signals, transaction sender and event. Neither holder address, token ID nor selected records are explicit admission inputs. The entrance, transaction timing, scope, roots and within-benefit linkability are public. |

The acceptance result must distinguish on-chain rejection with a mined status-zero receipt from a simulated revert or a constraint failure before submission. Record which was actually observed. Compare any still-eligible and now-ineligible cases with public state. Independent predicates such as record supersession, expiry or repeated experiences need their own named check before claiming coverage.

## Evidence and cleanup

Inspect `circuit-vectors.log` for the witness-only boundary cases. Read `result.json`, the public receipt files named in its manifest, and `pstack-checks.json`. The skill independently rereads and hashes the saved files after shutdown. It compares transaction senders, signed session digests, nullifiers, receipt status and block numbers for both entries. Inspect `benchmark-receipts.json` for mined `gasUsed` at each issuance, withdrawal and entrance, including failed transactions. Aggregate mint, initialization and both appends when measuring a new two-record SBT. Report one-time holder registration separately. Record source revision, local modifications, proving parameters, timings and gas. A transaction hash without a matching receipt and unambiguous event does not establish admission. Verify cleanup of the owned Anvil and disposable build directory. Development setup, desktop timings and local block inclusion do not establish production setup security, mobile latency or public-network finality.

The successful race transaction is profiled in `redemption-profile.json`. Reconcile its hash and gas with the status-one receipt, verify that top-level categories sum to the receipt, and treat precompile costs as nested detail. `deployment-receipts.json` records deployment and setup separately. Report a one-time preparation transaction alongside the marginal cost of each successful redemption.

`verifier-profile.json` uses valid public proofs from the same run. Distinguish Node CPU verification with snarkjs, an ordinary loopback `eth_call`, and an `eth_call` against a prepared verifier. All have separate sampled elapsed times; only successful mined transactions supply actual gas. The skill recalculates median and nearest-rank p95 from recorded samples after shutdown.

Pass `--native-verifier /absolute/path/to/erc8498-admission-verifier` to include a persistent, local gnark verifier. Build the repository module as described in the [studio guide](../../../../demo/v03/studio/README.md). Inspect the binary and source hashes, the cold-start time, warm samples and independent rejections of changed public signals. The native process receives only public proof material. The gate always performs its own current-state and proof checks.
