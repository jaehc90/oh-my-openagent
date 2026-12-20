import CryptoKit
import Foundation
import LocalAuthentication
import Security

private final class FakeItems: ItemCalls {
  var value: Data?
  var status = errSecSuccess
  var reads = 0
  var adds = 0
  var updates = 0
  var valid = true

  func verify(_ q: Attributes) {
    valid =
      valid && q[kSecUseDataProtectionKeychain] as? Bool == true
      && q[kSecAttrSynchronizable] as? Bool == false
      && q[kSecAttrAccessGroup] as? String == "TESTTEAM01.com.jaehc90.omo.vault"
      && q[kSecAttrService] as? String == "com.jaehc90.omo.vault.unlock.v1"
  }
  func read(_ q: Attributes) -> (OSStatus, Data?) {
    reads += 1
    verify(q)
    valid = valid && q[kSecUseAuthenticationContext] is LAContext
    return (status, value)
  }
  func add(_ q: Attributes) -> OSStatus {
    adds += 1
    verify(q)
    valid = valid && q[kSecAttrAccessControl] != nil
    value = q[kSecValueData] as? Data
    return status
  }
  func update(_ q: Attributes, _ attributes: Attributes) -> OSStatus {
    updates += 1
    verify(q)
    valid = valid && q[kSecUseAuthenticationContext] is LAContext && attributes.count == 1
    if status == errSecSuccess { value = attributes[kSecValueData] as? Data }
    return status
  }
}

func platformTests() throws {
  let calls = FakeItems()
  let store = DeviceKeychain(team: "TESTTEAM01", items: calls)
  func unlock() throws -> SymmetricKey {
    store.prepared = LAContext()
    return try store.unlock()
  }
  try refused { _ = try store.unlock() }
  let first = SymmetricKey(size: .bits256)
  try store.commit(first, creating: true)
  try check(calls.value?.count == 32)
  try check(try unlock() == first)
  let next = SymmetricKey(size: .bits256)
  try store.commit(next, creating: false)
  try check(try unlock() == next)
  calls.status = errSecInteractionNotAllowed
  try refused { try store.commit(first, creating: false) }
  calls.status = errSecSuccess
  try check(try unlock() == next)
  store.finish()
  try refused { try store.commit(first, creating: false) }
  for status in [
    errSecUserCanceled, errSecAuthFailed, errSecInteractionNotAllowed, errSecItemNotFound,
    errSecMissingEntitlement,
  ] {
    calls.status = status
    try refused { _ = try unlock() }
  }
  calls.status = errSecSuccess
  calls.value = Data([1])
  try refused { _ = try unlock() }
  try check(calls.valid && calls.updates == 2 && calls.adds == 1)
  try refused { try Trust.verify(team: "TESTTEAM01") }
  let app = "TESTTEAM01.com.jaehc90.omo.vault"
  let flags: [String: Any] = [
    "com.apple.security.app-sandbox": true, "com.apple.application-identifier": app,
    "com.apple.developer.team-identifier": "TESTTEAM01", "keychain-access-groups": [app],
  ]
  try check(Trust.accepts(flags, team: "TESTTEAM01"))
  try check(!Trust.accepts(flags, team: "REPLACED01"))
  for name in [
    "com.apple.security.get-task-allow", "com.apple.security.cs.disable-library-validation",
    "com.apple.security.network.client", "com.apple.security.network.server",
  ] {
    var changed = flags
    changed[name] = true
    try check(!Trust.accepts(changed, team: "TESTTEAM01"))
  }
  print(
    "PASS isolated Keychain call contract, no fallback on denied/locked/missing, signature and entitlement rejection"
  )
}
