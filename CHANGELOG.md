# Changelog

## Unreleased — v0.3 M1 public state

- Preserve the signed-growth and revocation interfaces on a separate deployment. Update holder, archive and live trees with the source actions.
- Add account binding through a pinned verifier interface. The verifier fixture lives under tests only.
- Replay canonical public event ranges, check the deployment and policy at a single block, and roll back to the common ancestor on a fork.
- Exercise the [M1 boundaries](docs/v0.3-m1-state.zh-CN.md) and compare [local transaction receipts](reports/v03/m1.json) with v0.2 using `make v03-state`. Run `make v03-all` for all stages through M1.

## Unreleased — v0.3 M0 private admission candidate

- Define the [optional profile and compatibility rules](spec/v03/README.md) while retaining the existing core and v0.2 contracts.
- Add the deployment schema, Solidity interface declarations, six scenario specifications and thirteen boundary groups.
- Cross-check public fixtures for session signatures, state words, Merkle paths, key derivation, public signal layout and ABI encoding with `make v03-vectors`.
- Specify the acceptance boundaries for M1 through M4.

## Unreleased — v0.2 public contribution admission

- Add an issuer-activated registry for permanent claim and experience revocation, with grant and removal of claim-only delegates.
- Add a public eligibility check and atomic account-scoped redemption shared by an event's entrances.
- Demonstrate two qualifying experiences reduced to one after withdrawal at full SBT capacity, including a failed replay at a second entrance.
- Add a finalized receipt checker and benchmark qualification and redemption at 1, 2 and 32 distinct contributions.
- Batch record validity checks, skip per-record identifier reads on credentials with no revocations, and retain exact revocation checks and support for older deployments.

## 0.1.0 — Initial experimental reference implementation

- Preserve the candidate three-method, one-event interface from the pre-ERC discussion.
- Implement a permanently locked credential with independent namespace state.
- Add a concrete signed growth profile with accepted history, linked corrections, and duplicate accounting checks.
- Check exact predecessor state, sequential revision, policy epochs, operation authority, and deadlines.
- Separate policy operational controls from immutable definitions and enforce namespace lifecycle rules.
- Include a local demonstration, executable tests, implementation documentation, and explicit trust assumptions.

At this milestone the team deferred per-claim revocation, qualification and consumption applications, policy migration, account recovery, protocol adapters and private presentations.
