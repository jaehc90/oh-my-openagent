import Foundation
import Security

func peerTests() throws {
  for peer in [Peer.vault, Peer.client] {
    try refused { _ = try peer.requirement(team: "invalid") }
    let rule = try peer.requirement(team: "TESTTEAM01")
    var requirement: SecRequirement?
    var code: SecCode?
    try check(SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    try check(SecCodeCopySelf([], &code) == errSecSuccess)
    guard let code, let requirement else { throw Failure.unexpected }
    try check(SecCodeCheckValidity(code, [], requirement) != errSecSuccess)
  }
  print("PASS both peer requirements reject this unsigned test host")
}

@available(macOS 13.0, *)
@MainActor func xpcRefusal() async throws {
  var opened = false
  let listener = try VaultXPC(team: "TESTTEAM01") {
    opened = true
    return nil
  }
  let client = try VaultXPC.Client(endpoint: listener.endpoint, team: "TESTTEAM01")
  defer {
    client.close()
    withExtendedLifetime(listener) {}
  }
  var result: Bool?
  client.authenticate { ok in result = ok }
  for _ in 0..<100 where result == nil { try await Task.sleep(for: .milliseconds(50)) }
  try check(result == false && !opened)
  print("PASS anonymous XPC refused the untrusted client before any draft exchange")
}
