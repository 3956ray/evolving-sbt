# F09 — Present a private admission proof from a browser wallet

The holder opens a signed north or south gate session, enrolls a disposable credential, proves two current contributions and submits through that entrance's relayer. The issuer can withdraw B while the proof is pending. Both entrances use the same admission contract.

## Preconditions and entry points

Use the pinned submodules, local proving dependencies, Forge, Anvil and Node specified in the skill. The interactive launcher is `python3 script/admission-studio.py`. It serves `/north`, `/south`, `/wallet` and `/issuer` on a fresh chain. The automated check runs the same launcher on a free loopback port. It uses isolated disposable Chromium browser contexts and the **local wallet** option.

Install the verification-only browser dependencies from the repository root:

```sh
npm ci --prefix .agents/skills/verify-evolving-sbt/scripts/browser --ignore-scripts
node .agents/skills/verify-evolving-sbt/scripts/browser/node_modules/playwright-core/cli.js install chromium
.agents/skills/verify-evolving-sbt/scripts/verify.py --feature admission-studio
```

Set `PSTACK_CHROME` to an installed Chromium executable to select that binary. Pass a new absolute `--evidence` directory to preserve the run at a chosen location.

## Drive and observe

| Action | User-visible and independently verifiable result |
|---|---|
| Open `/north` and read its QR pixels | The QR decodes to the displayed wallet link, containing a fresh nonce and a signed binary envelope. The harness independently decodes the fields and recovers the expected EIP-712 gate signer. The local chain reports ID 31337 and deployed gate bytecode. |
| Enter using wallet one, register, prove and redeem | The UI reports two contributions and a locally generated proof. The browser loads the WASM and zkey and reads the shared snapshot. The gate receives the proof and nine public inputs. A status-one receipt contains the matching `PrivateAdmitted` event. |
| Submit again under the accepted north session | The retry is mined with `NonceUsed`. The gate keeps the first accepted receipt and green status. The audit window shows the latest rejected attempt. |
| Open `/south` and present a fresh proof from the same wallet | The second URL has a different session. The same holder and benefit produce the same nullifier. A mined `AlreadyConsumed` rejection leaves the new nonce unused. |
| Open another fresh session with a second disposable wallet, then click `生成证明` | An independent mobile-sized Chromium context produces its proof. The issuer selects that wallet’s credential on `/issuer` and withdraws B while the proof is pending. |
| Submit the already-generated proof | The wallet and gate display `StaleValidityRoot`. The receipt follows the successful withdrawal, has status zero and contains no admission event. |
| Refresh the proof after withdrawal | The wallet reports insufficient valid contributions and clears the earlier proof. Pressing submit sends no new admission request. |

## Evidence and limits

Open `browser-actions.json` for QR decodes, proving-resource requests, browser-reported times, request field names, mined receipts and displayed results. Screenshots show each gate disposition. `result.json` hashes the files after the launcher and Chromium exit. The temporary browser profile contains disposable secrets and is destroyed. Persistent evidence contains public proof submissions and receipts. These tests use real Chromium and Anvil, with QR image decoding and a mobile viewport. Physical cameras, phone hardware, MetaMask approval screens and LAN/TLS pairing require separate explicitly recorded runs. The CLI route F08 independently covers simultaneous same-block competition.

## Compare browser latency

Run matching F09 scenarios against the baseline and the candidate. The verification driver can target an isolated project checkout with `PSTACK_BROWSER_PROJECT=/absolute/checkout`. Both checkouts need their own pinned dependencies and local proving parameters. Select the same Chromium build, Forge, Anvil, Node, compiler, machine and viewport sizes. Take timing measurements sequentially. The result records the target project's revision and source hashes along with the verification driver's hashes.

Use `PSTACK_REQUIRE_STAGES=1` for a build with prover telemetry. The skill reads duration, cache and worker-mode fields from the wallet status and verifies warm parameter-cache hits. Historical builds can expose only a combined prover time.

Set `PSTACK_WARM_PROOFS=4` to generate four additional presentations on the first wallet page before submitting. Every repetition yields new randomized proof points for identical public signals. A new full F09 run creates two new browser wallet contexts and a fresh chain. Keep page-first proofs and same-page repeats in separate groups. Page-first describes a new page and may include an existing context's HTTP cache. Only the first north submission in each full run contributes to the successful-redemption sample.

After both groups finish, summarize the post-cleanup evidence, for example:

```sh
python3 .agents/skills/verify-evolving-sbt/scripts/browser/compare.py \
  --before /evidence/baseline-1 /evidence/baseline-2 /evidence/baseline-3 \
  --after /evidence/candidate-1 /evidence/candidate-2 /evidence/candidate-3
```

`clickToProofMs` spans the browser's prove click through its proof-ready status. `clickToReceiptMs` spans the submit click through the wallet's mined receipt status. The first successful wallet's `proveClickToReceiptMs` also includes the driver's interval between presentation and submit. `gasUsed` comes from a canonical mined receipt. Keep local Groth16 CPU verification time and the cost of preparing a parameter set separate from these wallet timings. The CLI counterpart F08 preserves receipt gas and its own proof timings.

Report sample counts, medians and p95. This recipe uses nearest-rank p95, which equals the slowest observation for fewer than twenty samples. Browser Resource Timing distinguishes HTTP transfer size and elapsed resource time; overlapping loads cannot be added to recover elapsed user time. Record absent historical stage measurements explicitly.
