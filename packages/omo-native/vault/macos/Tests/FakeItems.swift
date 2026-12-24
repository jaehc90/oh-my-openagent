import CryptoKit
import Foundation
import LocalAuthentication
import Security

final class FakeItems: ItemCalls {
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
