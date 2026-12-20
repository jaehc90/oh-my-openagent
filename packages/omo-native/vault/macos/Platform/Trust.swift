import Foundation
import Security

enum Trust {
  static let identifier = "com.jaehc90.omo.vault"

  static func accepts(_ entitlements: [String: Any], team: String) -> Bool {
    let app = team + "." + identifier
    return entitlements.count == 4
      && entitlements["com.apple.security.app-sandbox"] as? Bool == true
      && entitlements["com.apple.application-identifier"] as? String == app
      && entitlements["com.apple.developer.team-identifier"] as? String == team
      && entitlements["keychain-access-groups"] as? [String] == [app]
  }

  static func verify(team: String) throws {
    var code: SecCode?
    var requirement: SecRequirement?
    var staticCode: SecStaticCode?
    var info: CFDictionary?
    let rule =
      "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\""
    guard team.wholeMatch(of: /[A-Z0-9]{10}/) != nil,
      SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
      let requirement,
      SecCodeCopySelf([], &code) == errSecSuccess, let code,
      SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement)
        == errSecSuccess,
      SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
      SecCodeCopySigningInformation(
        staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
      let fields = info as? [CFString: Any],
      fields[kSecCodeInfoTeamIdentifier] as? String == team,
      let flags = fields[kSecCodeInfoFlags] as? UInt32,
      flags & SecCodeSignatureFlags.runtime.rawValue != 0,
      let entitlements = fields[kSecCodeInfoEntitlementsDict] as? [String: Any],
      accepts(entitlements, team: team),
      Bundle.main.bundleIdentifier == identifier,
      FileManager.default.fileExists(
        atPath: Bundle.main.bundleURL.appendingPathComponent("Contents/embedded.provisionprofile")
          .path)
    else { throw VaultError.denied }
  }
}
