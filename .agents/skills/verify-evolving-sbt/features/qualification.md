# F06 — Public contribution qualification and admission

An application deploys `ContributionAdmission` against an activated issuer-operated `ContributionRevocationRegistry` bound to one credential, namespace and policy. The holder obtains recognized records through signed SBT transitions. Anyone may query `eligible(tokenId, indices)`. A holder presents an entrance-specific signed session to `redeem`; the gate checks eligibility during redemption. See [public profile](../../../../docs/v0.2-revocation-and-admission.zh-CN.md).

## Drive and expected results

Run `.agents/skills/verify-evolving-sbt/scripts/verify.py --feature qualification` from the repository. Foundry creates fresh fixtures for `ContributionAdmissionTest` and `ContributionRevocationRegistryTest` and records their structured outcomes and traces.

1. Issue two distinct unexpired records. The selected pair qualifies. Reusing one experience, choosing expired or superseded records, or disabling uses prevents qualification.
2. Withdraw a recognized claim or experience using the configured registry. A delegated claim revoker may withdraw a single accepted version. Only the issuer may withdraw the entire experience, which also covers later corrections. The registry rejects unknown IDs and repeated withdrawals.
3. Withdraw after the update path is paused or all 32 history slots are full. The historical SBT head remains unchanged. The gate checks the withdrawal before admitting anyone.
4. Submit a signed session at the first entrance, then try a second session for the same holder and benefit. The second attempt cannot consume another entitlement. A failed eligibility check preserves the session and entitlement.

Inspect the reports for the exact test names and source hashes. The public transactions disclose the token and selected record indices. F08 addresses private redemption.
