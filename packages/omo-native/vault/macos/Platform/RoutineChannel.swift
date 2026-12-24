import Foundation

/// One channel per authenticated client. Approval and lease authority are
/// host ports. The runner cannot send an approval, a secret or a provider URL.
@MainActor
final class RoutineChannel {
  private let broker: Broker
  private let connector: DraftSender
  private let active: @MainActor (RoutineDraft) -> Bool
  private let review: @MainActor (Review) async -> Bool?
  private let receipt: @MainActor () async throws -> Void
  private let finished: @MainActor (Review) -> Void
  private var current: Review?
  private var busy = false
  private var connected = true

  init(
    broker: Broker, connector: DraftSender, active: @escaping @MainActor (RoutineDraft) -> Bool,
    review: @escaping @MainActor (Review) async -> Bool?,
    receipt: @escaping @MainActor () async throws -> Void,
    finished: @escaping @MainActor (Review) -> Void = { _ in }
  ) {
    self.broker = broker
    self.connector = connector
    self.active = active
    self.review = review
    self.receipt = receipt
    self.finished = finished
  }

  func disconnect() {
    connected = false
    if let current { broker.cancel(current) }
    current = nil
  }

  func exchange(_ data: Data) async -> Data {
    guard let frame = try? RoutineWire.Frame.parse(data) else { return Data() }
    func reply(_ status: String, id: UUID? = nil, result: DraftResult? = nil) -> Data {
      var fields: [String: Any] = [
        "protocol": 1, "correlation": frame.correlation, "status": status,
      ]
      if let id { fields["id"] = id.uuidString.lowercased() }
      if let result {
        guard let packet = try? JSONSerialization.jsonObject(with: result.packet) else {
          return Data()
        }
        fields["packet"] = packet
        fields["tokens"] = result.tokens
      }
      guard let out = try? JSONSerialization.data(withJSONObject: fields), out.count <= 64000 else {
        return Data()
      }
      return out
    }
    guard connected else { return reply("denied") }
    if let target = frame.target {
      guard let items = try? broker.items() else { return reply("waiting") }
      let item = items.first { (try? RoutineWire.target($0)) == target }
      if let item {
        broker.cancelRoutine(for: item.id)
        if current?.item == item.id { current = nil }
      }
      // A purge needs a separate owner-authenticated persistent change.
      // Never acknowledge it merely because a volatile review was cancelled.
      if frame.kind == "purge", item != nil { return reply("waiting") }
      return reply("cancelled")
    }
    guard !busy, let draft = try? frame.request?.freeze(), active(draft) else {
      return reply("denied")
    }
    if frame.kind == "propose" {
      guard let pending = try? broker.propose(draft) else { return reply("denied") }
      current = pending
      return reply("waiting", id: pending.id)
    }
    guard let request = current, request.id.uuidString.lowercased() == frame.id,
      request.draft == draft, broker.isPending(request)
    else { return reply("denied") }
    busy = true
    defer {
      busy = false
      finished(request)
    }
    guard let allowed = await review(request) else { return reply("waiting") }
    guard connected, current == request, broker.isPending(request) else { return reply("denied") }
    current = nil
    defer { broker.cancel(request) }
    if !allowed {
      try? broker.decide(request, allow: false)
      return reply("denied")
    }
    do {
      let delivery = try broker.dispatch(
        request, active: { connected && active(draft) }, connector: connector)
      let result = try await delivery()
      guard connected, active(draft), broker.canConfirm(request) else { return reply("unknown") }
      try await receipt()
      guard connected, active(draft), broker.canConfirm(request) else { return reply("unknown") }
      try broker.confirm(request, tokens: result.tokens)
      return reply("confirmed", result: result)
    } catch {
      // Sender failures and failed receipt writes cannot be retried.
      return reply("unknown")
    }
  }
}
