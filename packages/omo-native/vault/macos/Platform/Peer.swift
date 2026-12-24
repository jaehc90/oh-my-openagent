import Foundation
import Security

// The interpreter, launcher scripts and a same-user process are not peers.
// The dedicated native client must have its own reviewed provisioning profile.
enum Peer {
  case client, vault
  var identifier: String {
    switch self {
    case .client: return "com.jaehc90.omo.vaultclient"
    case .vault: return Trust.identifier
    }
  }

  func requirement(team: String) throws -> String {
    guard team.wholeMatch(of: /[A-Z0-9]{10}/) != nil else { throw VaultError.invalid }
    let rule = [
      "anchor apple generic",
      "identifier \"\(identifier)\"",
      "certificate leaf[subject.OU] = \"\(team)\"",
      "entitlement[\"com.apple.application-identifier\"] = \"\(team).\(identifier)\"",
      "entitlement[\"com.apple.developer.team-identifier\"] = \"\(team)\"",
      "entitlement[\"com.apple.security.app-sandbox\"] exists",
      "!(entitlement[\"com.apple.security.get-task-allow\"] exists)",
      "!(entitlement[\"com.apple.security.cs.disable-library-validation\"] exists)",
      "!(entitlement[\"com.apple.security.cs.allow-dyld-environment-variables\"] exists)",
    ].joined(separator: " and ")
    // The XPC setters treat a malformed requirement as a fatal error.
    var parsed: SecRequirement?
    guard SecRequirementCreateWithString(rule as CFString, [], &parsed) == errSecSuccess,
      parsed != nil
    else { throw VaultError.denied }
    return rule
  }

  static func local(_ connection: NSXPCConnection) -> Bool {
    var session: SecuritySessionId = 0
    var attributes: SessionAttributeBits = []
    guard geteuid() != 0, getuid() == geteuid(), connection.effectiveUserIdentifier == geteuid(),
      SessionGetInfo(callerSecuritySession, &session, &attributes) == errSecSuccess,
      attributes.contains(.sessionHasGraphicAccess), !attributes.contains(.sessionIsRemote),
      session != 0, session != callerSecuritySession
    else { return false }
    return connection.auditSessionIdentifier == session
  }
}
