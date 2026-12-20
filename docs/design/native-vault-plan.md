# OmO Native Vault implementation plan

**Proposed · 2026-12-20 · Based on fork revision `a3fabc72`**

Give an OmO routine permission to perform one operation with an account while keeping the
credential out of the agent. Start with a Mac owner using one API key to draft a post. The first
release succeeds when the author can remove `OMO_ROUTINE_API_KEY` from the launch environment,
approve one draft, see the result in the inbox and revoke future access.

This is a design for review. All vault commands, interfaces and defaults below are proposals.

## What exists today

| Existing component | What it provides | Gap to close |
| --- | --- | --- |
| [Account store](../../packages/omo-native/account-store.ts) and [keystore](../../packages/account-core/src/keystore.ts) | OmO sign-in storage, Keychain handling and locked-store behavior | Keep third-party items in a separate namespace with their own lifecycle. Never give agents the store's general read interface. |
| [Routine model](../../packages/omo-native/bin/lib/routines/model.js) | A tool-free editor with a fixed model, endpoint and request budget | The launcher reads a key from the environment. Move the authenticated request behind a separate process boundary. |
| [Proposals](../../packages/omo-native/bin/lib/routines/proposal.js) and [runs](../../packages/omo-native/bin/lib/routines/run.js) | Versioned settings, training, feedback, drafting and a lease check before sending | Each use needs its own authorization. Teaching and learning can disclose private writing even when drafting only uses public sources. |
| [Routine store](../../packages/omo-native/bin/lib/routines/store.js) and [action ledger](../../packages/omo-native/bin/lib/routines/actions.js) | Local history, cancellation, and a prototype for single-use approvals and uncertain delivery | Routine SQLite is plaintext. The ledger has simulated connectors and accepts caller-supplied identity. Neither is a vault. |

**Decision requested.** Approve a macOS-only, local pilot with one interactive operation,
`editor.draft`. Keep the offline demo available. Defer unattended grants until the interactive
path passes isolation and revocation tests. Browser access comes after that safety review.

## First user journey

1. The owner opens a signed local vault app. They name a work profile and add a dedicated,
   limited API key in a protected input. The owner sees the provider, destination, operation,
   data categories and possible cost. Initial access is **Never**. Secret entry stays outside
   shell arguments, environment variables, agent chat, clipboard automation and routine files.
2. The owner selects **Ask every time** for drafting. The app binds the item to the exact
   routine version. A preview shows its audience, guide, fields sent, model and budget.
   `omo routine prepare morning` still collects evidence without a credential.
3. `omo routine run morning` requests a draft. A trusted local prompt shows the actual frozen
   payload, account label, destination and expiry. Approve once or deny. A missing person,
   locked store or unavailable prompt leaves the run waiting. No background prompt loop.
4. On approval, the vault performs one bounded request. The inbox receives validated draft
   data and usage. The owner can inspect the decision in the vault activity view.
   Accepting the draft still means local export. Publishing requires a separate decision.
5. The owner locks the vault, revokes a binding or removes an item. The next attempt stops
   before dispatch. Removing local access does not revoke a provider-issued key at its source.

## Trust boundary

```mermaid
flowchart TD
  R[Routine runner] -->|Frozen draft inputs and run reference| B[Local vault broker]
  B -->|Exact request preview| U[Trusted approval window]
  U -->|Decision bound to this request| B
  B -->|Check item policy and reserve one use| G[Private grant and audit store]
  B -->|Perform approved operation| C[Fixed provider connector inside broker]
  K[macOS Keychain] -->|Credential inside broker only| C
  C -->|Authenticated request| P[Allowed provider]
  P -->|Response| C
  C -->|Validated content and usage| R
```

Treat model output, feed text, browser pages, plugins, mutable routine files and CLI flags as
untrusted. A terminal process can **propose** an operation. It cannot assert owner identity,
approve itself or grant another process access. Keep the policy database and approval UI under
the signed app's control, outside the selectable OmO home. A copied database, matching user ID
or a familiar process name gives no authority.

- **Local broker.** Use a signed macOS helper and authenticated local IPC. Validate the calling
  and serving application identities, entitlements and OS session. Establish the authorization
  path for the compiled app first. A general Node or Bun interpreter cannot identify an approved
  script. Without an authenticated client, allow offline work only or require an explicit handoff
  to the signed app for every use. Do not offer a localhost HTTP listener or a generic secret tool.
- **Storage.** Use device-local, non-synchronizing Keychain items with a dedicated access group
  limited to the broker. Require user presence for the interactive pilot. Verify signed build
  entitlements and lock behavior on physical Macs before choosing a minimum OS. Missing Keychain
  support, denied access or a signature mismatch must fail closed. No fallback to a file or an
  environment key. Keep OmO account login, recovery, memory sync and exports independent.
- **Connector.** Accept a closed schema of draft inputs. Reconstruct the request within the
  broker using a reviewed prompt and a fixed model, method and HTTPS destination. Reject arbitrary
  URLs, headers, redirects, tools, extra fields and over-budget input. Hold the credential only
  inside the broker for the call. Only the expected provider receives transport authentication.
  Return validated output, a safe status and bounded usage. Discard raw provider errors and headers.
- **Limits.** A compromised OS, a compromised signed broker or a person deliberately disclosing a
  secret are outside the pilot's guarantees. A malicious agent with desktop control could operate
  a visible approval window. Suspend agent input during enrollment and approval, require OS-mediated
  confirmation, and block release if screen capture or synthetic input can bypass that boundary.

Follow Apple's [macOS Keychain guidance](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)
and [code signing requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements).
Use the [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
for the lifecycle review. These are design inputs. The proposed integration still needs testing.

## Permissions and failure handling

| Per-item choice | Interactive use | Scheduled use |
| --- | --- | --- |
| Never (default) | Deny | Deny |
| Ask every time (pilot) | One confirmation for one exact request, expires after five minutes | Park for review |
| While unlocked (later) | Allow only preapproved operations in a short owner session | Require a separate schedule grant |
| Allow a named routine (later) | Keep manual approval requirements | Limit to one version, operation, destination, expiry and rate or spend cap |

A future browser task may receive a time-limited grant of at most two hours. There is no blanket
allow-all mode. Keep purchases, account changes and publication outside the pilot.

The proposed owner controls are **Items**, **Pending requests**, **Activity** and **Lock now**.
A routine receives only a request reference and status. The CLI can display a pending request and
open the trusted app. Only that app can change policy. Disallow secret export and general-purpose
read, reveal, copy and autofill commands in the pilot.

The broker maintains three kinds of records.

- **Item** holds an opaque ID, profile, provider, label, Keychain reference, generation and
  policy revision. Only the owner can list item metadata. Separate work and personal profiles.
- **Grant** binds the authenticated owner and client, item generation, profile, routine and skill
  versions, run and attempt, operation, destination, model, canonical payload digest, expiry,
  budget and one-use ID. Compute the digest over validated inputs inside the broker. Grant state
  remains broker-side. An edit, policy change, lock, session change or rotation invalidates pending use.
- **Audit event** holds time, opaque IDs, operation, outcome, reason code and usage. Exclude raw
  prompts, account names, keys, request bodies, cookies and provider error text. Keep 30 days
  locally by default. Restrict viewing and deletion to the owner. Keep unresolved dispatch records
  until reconciled even when activity history expires.

Serialize cancellation, revocation and dispatch decisions. Recheck the current run lease and
policy immediately before sending. Atomically consume approval, reserve budget and persist a
dispatch record before network I/O. Reject replays across concurrent workers and restarts. If
the audit write fails, refuse the request. After a timeout or crash, mark the outcome unknown.
Reconcile through a verified provider reference when available. Otherwise show the uncertainty
and require a new owner decision before risking another charge. A lock cannot recall data already sent.

Add explicit waiting, denied and unknown outcomes to the runner. Waiting releases the worker lease
and preserves a reference to the frozen inputs. Resume only after revalidating the exact request.
Never turn an expired lease or a missed tick into fresh approval. Pause cancels pending grants.
Routine purge clears associated bindings and private drafts. Vault deletion is a separate confirmed
operation. Lost devices require provider-side revocation and fresh enrollment on a replacement Mac.

## Delivery sequence

| PR | Work | Evidence required to proceed |
| --- | --- | --- |
| 1. Policy and test connector | Define typed requests, state transitions, budget reservation, redaction and a fake store. Reuse the ledger's replay tests. | Wrong owner, account, version, payload, expiry or destination is refused. Two workers racing one grant produce one dispatch. |
| 2. Signed macOS prototype | Build the broker, Keychain adapter and trusted enrollment, lock, rotate, delete and approval views. | Test an untrusted client, cloned home, locked keychain, denied prompt, helper replacement and reboot. Verify other OmO sign-ins remain intact. |
| 3. Manual draft | Route the Native launcher and compiled entry through the broker. Add status and activity views. Keep existing editor validation. | Run the real CLI with synthetic data and a test credential. Verify no secret in the launcher, child environment, prompt, SQLite, logs, telemetry, crash fixtures or exports. Confirm a successful draft, then deny and revoke. |
| 4. Routine lifecycle | Extend the inbox, pause, resume, purge, rotation, audit and receipt handling. Add separate permissions for planning, teaching and learning. | Simulate sleep, duplicated ticks, stale leases, lock during approval, offline provider and lost response. No unexpected retry, spend or sample disclosure. |
| 5. Restricted scheduling | After review, pilot an explicitly approved schedule with a separate policy for unattended access. | Run a week on a test account. Reconcile every occurrence and cost. Lock, budget exhaustion and revocation stop subsequent use. |
| 6. Browser feasibility | Trial a user-mediated sign-in with an existing password manager in a dedicated profile on a test site. | Verify exact origin and top-level frame, stop on navigation, and prove the agent cannot inspect login fields, screenshots, cookies or debugging traffic during handoff. Otherwise keep sign-in manual. |

**Migration and rollback.** Keep the pilot opt-in. Do not scan for or silently import existing keys.
Users enroll a fresh limited key, verify a draft, remove the old environment variable and rotate the
old key with its issuer. A vault-bound routine must never switch silently to the legacy path. Reject
unknown binding versions on downgrade. Give vault-bound routines a new skill version. The existing
store checks that version before returning a saved configuration. Test that the older launcher
refuses both imported and saved vault routines, even with an old environment key present.

On incident, disable the connector, revoke grants, stop queued work, surface uncertain calls and guide
the owner through provider revocation. Preserve the offline demo and manual export throughout.

**Future decisions.** Passkeys, one-time codes, cards, secure notes, cross-device recovery and team
sharing each need their own design. For browser work, a signed-in session can still perform sensitive
actions. Approve those independently. For teams, share routine templates and require each person to
enroll their own account. Keep reusable credentials and live browser profiles off the sharing path.
