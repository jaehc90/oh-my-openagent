# OmO Vault for macOS

**Phase 2 prototype. Use synthetic data only.** The SwiftUI app is the owner interface and
broker in a single process, separate from the runner. It supports local enrollment, lock,
rotation, deletion, policy changes, activity and a fixed offline draft approval exercise.
An approval records a simulation. There is no provider call, IPC endpoint, credential export,
CLI enrollment or unattended grant. The app ships outside the Native launcher.

## Verify without a signing identity

On macOS with Swift 6, the Command Line Tools and Python 3, run from the repository root

```sh
make -C packages/omo-native/vault/macos test smoke
```

The default output directory is the ignored `.omo/plans/phase2-build`. `test` typechecks the
shared code independently and exercises disk storage, the broker, owner actions and the
Keychain adapter with temporary files and substitute Security calls. `smoke` builds an
ad hoc signed bundle. It must refuse launch with exit 77, even with a different OmO home.
The smoke check also verifies that changing the bundle invalidates its signature.
Neither command needs access to sign-in items.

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
