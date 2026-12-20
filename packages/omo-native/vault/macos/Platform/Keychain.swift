import CryptoKit
import Foundation
import LocalAuthentication
import Security

typealias Attributes = [CFString: Any]
protocol ItemCalls {
  func read(_ query: Attributes) -> (OSStatus, Data?)
  func add(_ query: Attributes) -> OSStatus
  func update(_ query: Attributes, _ attributes: Attributes) -> OSStatus
}

struct SystemItems: ItemCalls {
  func read(_ query: Attributes) -> (OSStatus, Data?) {
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    return (status, value as? Data)
  }
  func add(_ query: Attributes) -> OSStatus {
    SecItemAdd(query as CFDictionary, nil)
  }
  func update(_ query: Attributes, _ attributes: Attributes) -> OSStatus {
    SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
  }
}

final class DeviceKeychain: KeyProtection {
  private let base: Attributes
  private let items: ItemCalls
  private var authorization: LAContext?
  var reason = "Unlock OmO Vault on this Mac"

  init(team: String, items: ItemCalls = SystemItems()) {
    self.items = items
    base = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: Trust.identifier + ".unlock.v1",
      kSecAttrAccount: "local",
      kSecAttrAccessGroup: team + "." + Trust.identifier,
      kSecUseDataProtectionKeychain: true,
      kSecAttrSynchronizable: false,
    ]
  }

  func finish() {
    authorization?.invalidate()
    authorization = nil
  }

  func unlock() throws -> SymmetricKey {
    finish()
    let context = LAContext()
    context.localizedReason = reason
    context.touchIDAuthenticationAllowableReuseDuration = 0
    var query = base
    query[kSecUseAuthenticationContext] = context
    query[kSecReturnData] = true
    query[kSecMatchLimit] = kSecMatchLimitOne
    let (status, result) = items.read(query)
    guard status == errSecSuccess, let bytes = result, bytes.count == 32 else {
      context.invalidate()
      throw VaultError.locked
    }
    authorization = context
    return SymmetricKey(data: bytes)
  }

  func commit(_ key: SymmetricKey, creating: Bool) throws {
    defer { finish() }
    guard key.bitCount == 256 else { throw VaultError.invalid }
    var query = base
    var bytes = key.withUnsafeBytes { Data($0) }
    defer { bytes.resetBytes(in: 0..<bytes.count) }
    if creating {
      guard
        let acl = SecAccessControlCreateWithFlags(
          nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
          .userPresence, nil)
      else { throw VaultError.unavailable }
      query[kSecAttrAccessControl] = acl
      query[kSecValueData] = bytes
      guard items.add(query) == errSecSuccess else { throw VaultError.locked }
    } else {
      guard let authorization else { throw VaultError.locked }
      query[kSecUseAuthenticationContext] = authorization
      guard items.update(query, [kSecValueData: bytes]) == errSecSuccess else {
        throw VaultError.locked
      }
    }
  }
}
