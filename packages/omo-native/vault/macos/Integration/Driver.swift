import Foundation
import LocalAuthentication

// This executable is compiled separately from the app. It never opens the
// system keychain, accepts an imported secret, or initiates network I/O.
private final class ExampleProvider: ResponsesTransport {
  let token = UUID().uuidString
  var sends = 0
  func start(_ request: URLRequest) throws -> ResponseBody {
    guard request.url?.absoluteString == "https://api.openai.com/v1/responses",
      request.httpMethod == "POST", request.httpShouldHandleCookies == false,
      request.value(forHTTPHeaderField: "Authorization") == "Bearer " + token,
      let body = request.httpBody, body.range(of: Data(token.utf8)) == nil,
      let call = try JSONSerialization.jsonObject(with: body) as? [String: Any],
      call["store"] as? Bool == false, call["model"] as? String == "gpt-4.1-mini",
      call["max_output_tokens"] as? Int == 2048, call["tools"] == nil,
      let input = call["input"] as? String, !input.contains("account-1"),
      !input.contains("https://")
    else { throw VaultError.denied }
    sends += 1
    let packet =
      #"{"post":"Preview results","alt":"Chart","comment":"Review","thumbnail":"Preview","reason":"Evidence","claims":[{"claim":"42 of 100","sourceId":"s1"}]}"#
    let bodyData = try JSONSerialization.data(withJSONObject: [
      "status": "completed", "usage": ["total_tokens": 17],
      "output": [
        [
          "type": "message", "role": "assistant",
          "content": [["type": "output_text", "text": packet]],
        ]
      ],
    ])
    return { bodyData }
  }
}

@main
struct Driver {
  static func emit(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
  }
  @MainActor static func main() async throws {
    let dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(
      "broker")
    try FileManager.default.createDirectory(
      at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    let calls = FakeItems()
    let keys = DeviceKeychain(team: "TESTTEAM01", items: calls)
    let provider = ExampleProvider()
    let broker = Broker(storage: try Storage(directory: dir, keys: keys))
    let marker = Data(provider.token.utf8)
    let account = try Account(profile: "work", label: "account-1", routine: "morning", version: 1)
    func prepare() {
      let auth = LAContext()
      auth.interactionNotAllowed = true
      keys.prepared = auth
    }
    try broker.create()
    prepare()
    try broker.unlock()
    prepare()
    let item = try broker.enroll(account, secret: marker)
    prepare()
    try broker.setAccess(item, .ask)
    var decisions = 0
    let channel = RoutineChannel(
      broker: broker, connector: ResponsesConnector(transport: provider),
      active: { $0.item == item && $0.account == account && $0.attempt == 1 },
      review: { request in
        guard request.preview.contains("fictional product trial"),
          !request.preview.contains(provider.token)
        else { return nil }
        prepare()
        decisions += 1
        return decisions == 2
      }, receipt: prepare)
    emit(item.uuidString.lowercased())
    var revoked = false
    while let line = readLine() {
      let inbound = Data(line.utf8)
      guard inbound.count <= 100000, inbound.range(of: marker) == nil else { exit(2) }
      let result = await channel.exchange(inbound)
      guard !result.isEmpty, result.range(of: marker) == nil else { exit(3) }
      if provider.sends == 1 && !revoked {
        prepare()
        try broker.setAccess(item, .never)
        revoked = true
      }
      emit(String(decoding: result, as: UTF8.self))
    }
    let events = try broker.activity()
    guard calls.valid, calls.value?.count == 32, provider.sends == 1, decisions == 2, revoked,
      events.map(\.outcome) == [.enrolled, .ask, .declined, .unknown, .confirmed, .never],
      events.first(where: { $0.outcome == .confirmed })?.tokens == 17
    else { exit(4) }
    // The harness owns a temporary working directory. Scan the SQLite files,
    // transcript, exported packet and encrypted generations inside this process.
    for subdirectory in ["broker", "agent/routines", "artifacts"] {
      let folder = dir.deletingLastPathComponent().appendingPathComponent(subdirectory)
      for url in try FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: nil)
      {
        let bytes = try Data(contentsOf: url)
        guard bytes.range(of: marker) == nil else { exit(5) }
      }
    }
    emit("PASS encrypted broker, owner denial, one send, receipt, revoke, canary scan")
  }
}
