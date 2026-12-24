import Foundation

private struct SimulatedSend: DraftSender {
  let onResponse: @MainActor () throws -> Void
  func start(_ draft: RoutineDraft, credential: Data) throws -> DraftDelivery {
    return {
      try onResponse()
      return DraftResult(packet: Data("{}".utf8), tokens: 3)
    }
  }
}

@MainActor func channelTests() async throws {
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(
    at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
  defer { try? FileManager.default.removeItem(at: dir) }
  let disk = try Storage(directory: dir, keys: MemoryKeys())
  let broker = Broker(storage: disk)
  try broker.create()
  try broker.unlock()
  let binding = try Account(profile: "work", label: "account-1", routine: "morning", version: 1)
  let id = try broker.enroll(binding, secret: Data(UUID().uuidString.utf8))
  try broker.setAccess(id, .ask)
  let target = try RoutineWire.target(broker.items()[0])
  let payload = RoutineWire.Payload(
    audience: "reader", guide: "guide",
    sources: [.init(id: "s1", title: "test", excerpt: "fictional news", date: nil)])
  for (index, mode) in ["pause", "purge", "disconnect", "lock", "revoke", "no-receipt"].enumerated()
  {
    let input = RoutineWire.Input(
      item: id.uuidString.lowercased(), account: "account-1", profile: "work", routine: "morning",
      skill: "brief-vault-1", model: "gpt-4.1-mini",
      destination: "https://api.openai.com/v1/responses", operation: "editor.draft", run: index + 1,
      version: 1, attempt: 1, payload: payload)
    func frame(_ kind: String, _ ref: String? = nil) throws -> Data {
      let cleanup = kind == "pause" || kind == "purge"
      return try RoutineWire.encode(
        RoutineWire.Frame(
          correlation: UUID().uuidString.lowercased(), id: ref, kind: kind, protocol: 1,
          request: cleanup ? nil : input, target: cleanup ? target : nil))
    }
    var receipts = 0
    var deliveries = 0
    var channel: RoutineChannel?
    let sender = SimulatedSend {
      deliveries += 1
      if mode == "lock" { broker.lock() }
      if mode == "revoke" {
        try broker.setAccess(id, .never)
        try broker.setAccess(id, .ask)
      }
    }
    let cleanup = RoutineChannel(
      broker: broker, connector: sender, active: { _ in false }, review: { _ in nil },
      receipt: { throw VaultError.denied })
    channel = RoutineChannel(
      broker: broker, connector: sender, active: { _ in true },
      review: { _ in
        if mode == "disconnect" { channel?.disconnect() }
        return true
      },
      receipt: {
        receipts += 1
        throw VaultError.unavailable
      })
    guard let client = channel else { throw Failure.unexpected }
    let proposed = try await client.exchange(frame("propose"))
    guard
      let ref = (try JSONSerialization.jsonObject(with: proposed) as? [String: Any])?["id"]
        as? String
    else { throw Failure.unexpected }
    let beforeSend = index < 3
    if mode == "pause" || mode == "purge" {
      let result = try await cleanup.exchange(frame(mode))
      let reply = try JSONSerialization.jsonObject(with: result) as? [String: Any]
      try check(reply?["status"] as? String == (mode == "pause" ? "cancelled" : "waiting"))
    }
    let data = try await client.exchange(frame("dispatch", ref))
    let reply = try JSONSerialization.jsonObject(with: data) as? [String: Any]
    try check(reply?["status"] as? String == (beforeSend ? "denied" : "unknown"))
    try check(
      reply?["packet"] == nil && deliveries == (beforeSend ? 0 : 1)
        && receipts == (mode == "no-receipt" ? 1 : 0))
    if mode == "lock" { try broker.unlock() }
    if !beforeSend { try refused { _ = try broker.propose(input.freeze()) } }
    channel = nil
  }
  print(
    "PASS cross-channel pause and purge, disconnect in review, lock or revoke in flight, missing receipt and retry denial"
  )
}
