# OmO Vault for macOS

**Offline pilot. Use synthetic data only.** The SwiftUI app is the owner interface and
broker in a single process, separate from the runner. It supports local enrollment, lock,
rotation, deletion, policy changes, activity and a fixed offline draft approval exercise.
The app only launches the simulation. Its routine listener and provider transport are
compiled but remain inactive. No endpoint is published. The app ships outside the Native
launcher and offers no credential export, CLI enrollment or unattended grant.

## Verify without a signing identity

On macOS with Swift 6, the Command Line Tools and Python 3, run from the repository root

```sh
make -C packages/omo-native/vault/macos test integration smoke
```

The default output directory is the ignored `.omo/plans/phase2-build`. `test` typechecks the
shared code independently and exercises disk storage, the broker, owner actions and the
Keychain adapter with temporary files and substitute Security calls. `smoke` builds an
ad hoc signed bundle. It must refuse launch with exit 77, even with a different OmO home.
The smoke check also verifies that changing the bundle invalidates its signature.
The integration target also requires Node, Bun and the locked workspace dependencies.
It starts the Native launcher and a separate Swift executable in a temporary home.
[The exercise](Integration/Exercise.py) sends protocol frames over private pipes. The Swift
[driver](Integration/Driver.swift) generates a disposable marker, runs the real encrypted
store and Keychain adapter with substitute Security calls, simulates owner decisions and
inspects the final URLRequest using an offline provider. It checks one denial, one delivery,
the encrypted receipt, duplicate resume, separate review and export, revocation and pause.
It checks frames, provider input, CLI transcripts, exported data, SQLite files and encrypted
generations for the marker. Bun invokes the compiled entry function from source.
The test driver and simulated Security calls stay out of the app bundle.

## Manual draft boundary

- The [channel](Platform/RoutineChannel.swift) permits one pending proposal per unlocked
  broker. The [parser](Platform/RoutineWire.swift) round-trips canonical protocol 1 JSON
  with sorted ASCII keys. It rejects unknown fields, duplicate keys, invalid bindings,
  unexpected destinations and ambiguous review text. The broker builds the exact request
  shown to the owner. Only guide, audience and source data enter the model input.
- The owner sheet has a 30-second decision window within a five-minute proposal lifetime.
  Device authentication is required to record a decision. Before calling the sender the
  broker durably records an unknown outcome for the profile, routine and logical run.
  A changed attempt, credential rotation or restart cannot spend that run again.
  Reusing local run numbers after recreating a database can also block a new request.
- The [connector](Platform/ResponsesConnector.swift) accepts only ASCII letters, digits,
  dots, underscores, tildes and hyphens in a pilot token. It attaches the token only to
  the authorization header of a fixed POST. The [transport](Platform/HTTPS.swift) uses
  an ephemeral session with cookies, credential storage and caching disabled. It refuses
  [redirects](https://developer.apple.com/documentation/foundation/urlsessiontaskdelegate/urlsession(_:task:willperformhttpredirection:newrequest:completionhandler:))
  and bounds incoming bytes. Only the validated draft fields, known citations and token
  count can return after a second authenticated write confirms the receipt.
- Losing authority after submission can suppress the result but cannot recall the request.
  An unknown outcome blocks replay. Check activity before starting a different run. Pause
  cancels matching pending reviews across channels. A purge remains pending while the
  linked item exists. The owner controls deletion separately. Neither command revokes a
  provider key. Editorial acceptance and export remain separate from credential approval.

## Before connecting a launcher

The [anonymous XPC listener](Platform/VaultXPC.swift) uses Apple's
[listener](https://developer.apple.com/documentation/foundation/nsxpclistener/setconnectioncodesigningrequirement(_:))
and [connection](https://developer.apple.com/documentation/foundation/nsxpcconnection/setcodesigningrequirement(_:))
signing requirements. The [peer policy](Platform/Peer.swift) checks distinct identifiers,
the pinned team and local login session. An empty exchange precedes draft data. The tests
exercise untrusted peer rejection. A successful exchange between signed peers remains untested.

Provision and verify a separate native client (`com.jaehc90.omo.vaultclient`) and broker.
Review endpoint transfer and keep a trusted client connection across propose and resume.
Supply an independent lease and cancellation authority to `Owner.routineListener`. A script,
caller-supplied run ID or SQLite file cannot establish that authority. Validate entitlement
values and hardened runtime on both peers, including negative cases with a wrong signer or
session. Review the sandbox network entitlement and exact entitlement allowlist together
before testing an isolated provider account. Neither entitlement nor launch wiring changes
in this pilot. Check provider behavior, request retries, crash logs and telemetry for leaks
on the signed build. Never route production traffic through the fixture.

## Storage and trust

- The [shared broker](../shared/Broker.swift) stores credentials, item bindings and events in
  one versioned binary property list. Serialization and decryption happen in the owner
  process. Only authenticated ciphertext goes to disk. The app retains metadata while open.
  Secret fields and intermediate buffers have limited lifetimes. Swift and system frameworks
  may make copies in memory. Complete memory erasure has not been established.
- [Storage](Platform/Storage.swift) opens a private directory in the app sandbox under
  Application Support, independent of the OmO home. A writer lock excludes competing instances.
  Each write uses a new 256-bit key and [CryptoKit AES-GCM](https://developer.apple.com/documentation/cryptokit/aes/gcm).
  The app flushes the new ciphertext before replacing the Keychain key, then removes the old file.
  A crash can leave an orphan. The current key selects the only eligible generation.
  Missing, malformed and stale files fail closed. There is no recovery key, rollback command,
  audit pruning or remote backup. Losing the device key means re-enrollment. The prototype
  rejects writes exceeding the 4 MiB snapshot limit.
- The [Keychain adapter](Platform/Keychain.swift) uses the
  [data protection Keychain](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)
  with an app-specific access group, device-only accessibility while unlocked, user presence
  and synchronization disabled. Only a 32-byte unlock key goes to Keychain. No third-party
  API key is placed there. The broker never reads OmO's own account store.
- The app requests fresh macOS owner authentication for each operation. Locking, leaving
  the app outside an authentication prompt, sleep or the five-minute session timeout clears
  the active session. Explicit approvals bind one local test to a session, item, account,
  version and generation. Changes invalidate pending use. A new or rotated item starts at Never.
  Locking or deleting an item does not revoke a key with its issuer.

## Signed pilot and outstanding checks

An authorized Mac build needs an Apple signing certificate, a ten-character team ID and a
matching provisioning profile for `com.jaehc90.omo.vault`. This identifier is provisional.
Set `VAULT_TEAM`, `VAULT_IDENTITY` (the certificate's 40-character fingerprint) and
`VAULT_PROFILE` (profile path) in the build environment, then run
`make -C packages/omo-native/vault/macos signed`. The build uses hardened runtime,
App Sandbox and just the dedicated Keychain access group. The app checks its signature,
pinned team and exact entitlements before starting SwiftUI. Do not weaken those checks
or add a test bypass to enable a local build.

The ad hoc smoke check cannot validate an entitled build. Before enabling real use, verify
the following on a provisioned test Mac with an isolated OS account.

1. Create a vault, unlock, add a disposable key and confirm Never. Enable Ask every time,
   review the fixed preview, deny, approve once and inspect Activity. Check the system prompt
   reflects the intended operation. A cancelled prompt or locked Keychain must block access.
2. Lock during review, switch users, sleep and reboot. Check each prior approval is unusable.
   Rotate, revoke, delete and verify the result after relaunch. Check existing OmO sign-in is
   unchanged and that copying the vault or substituting a different signer cannot open it.
3. Verify screen capture, accessibility automation and injected input cannot expose entry or
   bypass system confirmation. No agent may operate the owner UI during these tests.
   Keep real use blocked if those guarantees cannot be demonstrated.

## Windows boundary

The [broker, account and review types](../shared/) depend only on Swift Foundation.
A Windows host must implement [VaultPersistence](../shared/VaultPersistence.swift) inside its
own trusted process and supply native authentication, protected key storage, process identity
checks, single-writer exclusion and lock notifications. The macOS file locking, CryptoKit,
Keychain and UI code remain platform-specific. Evaluate Windows Hello for owner verification
and a broker-isolated device key. A generic Credential Manager entry available to other
same-user processes is insufficient. No Windows backend or cross-device file compatibility
is claimed.
