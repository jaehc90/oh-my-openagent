# Native vault prototypes

**Phase 2 is experimental.** The [macOS owner app](vault/macos/README.md) encrypts items inside
OmO Vault. The Keychain holds the current device unlock key. Owner authentication and permission
to use a credential are independent. Only synthetic offline trials are supported.

## Phase 1 policy reference

Phase 1 of the [fork's vault plan](https://github.com/jaehc90/oh-my-openagent/pull/2)
is an executable specification for one interactive operation, `editor.draft`.
The policy and synthetic connector run from this checkout only. They are outside the
published launcher and plugin. The routine client can park a manual request locally.
It has no live broker transport, vault Keychain access or vault provider connection.

## Phase 3 manual draft preview

[Writing routines](ROUTINES.md#try-a-manual-vault-request) can opt into a new skill
(`brief-vault-1`) with a paired model marker and versioned binding. Older launchers reject
these versions. The binding carries opaque IDs. Routine SQLite still contains private inputs
and drafts. Keep its directory private. Its contents cannot establish authority.

Both Native entry points use the same [client](bin/lib/routines/vault-client.js).
The [reference handler](vault/handoff.ts) accepts only a proposal or a dispatch request.
Each frame has a version and a fresh correlation ID. Only the trusted host supplies identity,
session, approval and transport. The runner retains a digest, frozen inputs and an optional
request reference across invocations. The broker independently checks the exact request.
The runner records dispatch before delivery and validates the returned packet again.
An interrupted dispatch becomes unknown on lease expiry. Local activity cannot confirm spend.

The [integration test](test/vault-routine.test.ts) runs the launcher in child processes with
a test-only pipe. The parent owns the synthetic connector and handles approval separately.
The Bun test also invokes the compiled entry function from source. It exercises denial,
revocation, a killed launcher after delivery, one reviewed export and duplicate suppression.
The canary scan covers test frames, launch environment, model inputs, output, diagnostics
and temporary files. OS crash reports, production telemetry and a signed binary are untested.
The shipped launcher has no flag, address or environment setting for a broker.

## Exercise the prototype

From the repository root with the locked workspace dependencies installed, run

```sh
node --test packages/omo-native/test/vault*.test.ts packages/omo-native/test/routine*.test.js
bun test packages/omo-native/test/vault*.test.ts packages/omo-native/test/routine*.test.js
bun check --no-script --all -p packages/omo-native/tsconfig.json
```

The tests generate a disposable credential in the simulated transport. They require no sign-in.
The [race test](test/vault-race.test.ts) starts two processes against a temporary ledger,
waits for both to be ready, releases one approval and checks both send counts and the remaining
budget. It reopens the database to check replay and scans the test artifacts for the credential
and private input. The [policy tests](test/vault-policy.test.ts) show the owner and runner flows.

## What approval covers

1. The trusted host enrolls an opaque item with a finite call budget and a binding to an
   owner, client, profile, account, routine version and skill. Access starts at **Never**.
   **Ask every time** permits a review. Scheduled execution cannot use the approval.
   There is no implicit unlock or named-routine grant.
2. The runner proposes [bounded JSON](test/vault-input.ts). The [request parser](vault/request.ts)
   rebuilds the call in schema order. Only audience, guide and source fields enter the model input.
   Instructions, model, endpoint, method, redirect policy, output cap and timeout are fixed.
   Source text cannot set headers, select tools, change policy or authorize publication.
3. The owner reviews the frozen call. The grant binds its digest to the session, item
   generation, policy revision, run and attempt. A missing decision returns to waiting.
   The five-minute window begins at proposal and does not extend on review. Cancellation,
   revocation, rotation or lock invalidates pending use. Rotation resets access to Never.
4. The [policy engine](vault/policy.ts) repeats the checks, including the host's lease and
   storage checks, before reserving a call. The [ledger](vault/ledger.ts) serializes writers
   and commits the debit, an unknown outcome and an audit event together before dispatch.
   A failed reservation sends nothing. The reservation is the point of no return.
5. A validated packet and bounded token count confirm the call. Lost replies, invalid output
   and failed receipt writes leave the reservation unknown. Neither an attempt change nor
   a restart authorizes a repeat of that logical run. This prototype has no reconciliation
   or refund path. Audit rows carry timestamps, opaque references, outcomes, reason codes
   and usage. They omit prompts, provider errors and credentials.

## Release boundary

The injected session, lease, approval and transport are trusted test doubles. Keep the owner
interface and database private. An interpreter, a copied database and a process with access
to the same files establish no authenticated identity. The database contains digests and
metadata in plaintext. It is neither a credential store nor tamper resistant.

The native prototype uses a separate encrypted store. It does not trust the Phase 1 SQLite
ledger or the routine directory. The macOS app originates its own offline test request.
It has no inbound client protocol or network entitlement. Connecting a real routine requires
the signed-Mac checks in the app guide, authenticated IPC, trusted lease validation,
broker-side cancellation on pause or purge and a fixed provider connector. Verify redaction
in production telemetry and crash reporting before enabling live access. Keep OmO account
sign-in separate. No vault routine imports or falls back to an environment key.
