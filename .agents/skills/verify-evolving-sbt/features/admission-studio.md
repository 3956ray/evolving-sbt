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
