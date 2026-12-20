# Native vault policy prototype

Phase 1 of the [fork's vault plan](https://github.com/jaehc90/oh-my-openagent/pull/2)
is an executable specification for one interactive operation, `editor.draft`.
The policy and synthetic connector run from this checkout only. They are outside the
published launcher and plugin. No vault command, Keychain access or provider call is enabled.
[Writing routines](ROUTINES.md) still use the offline demo or their existing environment key.

## Exercise the prototype

From the repository root with the locked workspace dependencies installed, run

```sh
node --test packages/omo-native/test/vault*.test.ts
bun test packages/omo-native/test/vault*.test.ts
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

Phase 2 needs a signed macOS broker, authenticated handoff, dedicated device-local Keychain
access, OS-mediated confirmation and tests on a Mac for replacement, lock and reboot.
The host must signal locks, issue fresh session IDs, enforce transport deadlines and serialize
lease changes with authorization. The OmO sign-in helper returns item values to its caller,
so it cannot serve as the agent-facing vault. No signing identity or entitlement is configured
by this change. Live routine integration, audit retention, unattended access and browser
sign-in remain later phases.
