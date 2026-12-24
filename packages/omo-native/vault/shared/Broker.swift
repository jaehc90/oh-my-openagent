import Foundation

// Only this process decodes a vault. The UI receives metadata and decisions.
private struct Entry: Codable {
  var item: Item
  var secret: Data
}

private struct Snapshot: Codable {
  var version = 1
  var entries: [Entry] = []
  var activity: [Event] = []
}

final class Broker {
  private let storage: any VaultPersistence
  private let clock: () -> TimeInterval
  private var session: UUID?
  private var catalog: [Item] = []
  private var history: [Event] = []
  private var pending: Review?

  init(
    storage: any VaultPersistence,
    clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
  ) {
    self.storage = storage
    self.clock = clock
  }

  func lock() {
    storage.finish()
    session = nil
    pending = nil
    catalog = []
    history = []
  }

  func create() throws {
    lock()
    try save(Snapshot(), creating: true)
  }

  func unlock() throws {
    lock()
    defer { storage.finish() }
    let current = try load()
    session = UUID()
    refresh(current)
  }

  func items() throws -> [Item] {
    guard session != nil else { throw VaultError.locked }
    return catalog
  }

  func activity() throws -> [Event] {
    guard session != nil else { throw VaultError.locked }
    return history
  }

  private func refresh(_ snapshot: Snapshot) {
    catalog = snapshot.entries.map(\.item)
    history = snapshot.activity
  }

  private func load() throws -> Snapshot {
    var bytes = try storage.read()
    defer { bytes.resetBytes(in: 0..<bytes.count) }
    guard let snapshot = try? PropertyListDecoder().decode(Snapshot.self, from: bytes),
      snapshot.version == 1
    else { throw VaultError.invalid }
    return snapshot
  }

  private func save(_ snapshot: Snapshot, creating: Bool = false) throws {
    let encoder = PropertyListEncoder()
    encoder.outputFormat = .binary
    guard var bytes = try? encoder.encode(snapshot) else { throw VaultError.invalid }
    defer { bytes.resetBytes(in: 0..<bytes.count) }
    try storage.write(bytes, creating: creating)
  }

  private func transact(
    _ id: UUID, _ outcome: Event.Outcome, runKey: String? = nil, reference: UUID? = nil,
    tokens: Int? = nil, change: (inout [Entry]) throws -> Void
  ) throws {
    guard let active = session else { throw VaultError.locked }
    pending = nil
    defer { storage.finish() }
    do {
      var snapshot = try load()
      guard session == active else { throw VaultError.locked }
      if let runKey, snapshot.activity.contains(where: { $0.runKey == runKey }) {
        throw VaultError.denied
      }
      if outcome == .confirmed {
        guard let reference, let tokens, (0...100000).contains(tokens),
          snapshot.activity.last(where: { $0.reference == reference && $0.item == id })?.outcome
            == .unknown
        else { throw VaultError.denied }
      }
      try change(&snapshot.entries)
      snapshot.activity.append(
        Event(
          at: Date(), item: id, outcome: outcome, runKey: runKey, reference: reference,
          tokens: tokens))
      try save(snapshot)
      guard session == active else { throw VaultError.locked }
      refresh(snapshot)
    } catch VaultError.denied { throw VaultError.denied } catch VaultError.expired {
      throw VaultError.expired
    } catch {
      lock()
      throw VaultError.unavailable
    }
  }

  private func validate(_ secret: Data) throws {
    guard (1...4096).contains(secret.count), secret.allSatisfy({ (33...126).contains($0) }) else {
      throw VaultError.invalid
    }
  }

  func enroll(_ account: Account, secret: Data) throws -> UUID {
    try validate(secret)
    let id = UUID()
    try transact(id, .enrolled) { entries in
      guard !entries.contains(where: { $0.item.account == account }) else {
        throw VaultError.denied
      }
      entries.append(Entry(item: Item(id: id, account: account), secret: secret))
    }
    return id
  }

  func setAccess(_ id: UUID, _ access: Access) throws {
    try transact(id, access == .ask ? .ask : .never) { entries in
      guard let i = entries.firstIndex(where: { $0.item.id == id }) else { throw VaultError.denied }
      entries[i].item.access = access
    }
  }

  func rotate(_ id: UUID, secret: Data) throws {
    try validate(secret)
    try transact(id, .rotated) { entries in
      guard let i = entries.firstIndex(where: { $0.item.id == id }) else { throw VaultError.denied }
      entries[i].secret = secret
      entries[i].item.generation += 1
      entries[i].item.access = .never
    }
  }

  func delete(_ id: UUID) throws {
    try transact(id, .deleted) { entries in
      guard let i = entries.firstIndex(where: { $0.item.id == id }) else { throw VaultError.denied }
      entries.remove(at: i)
    }
  }

  func review(_ id: UUID) throws -> Review {
    guard let session, let item = catalog.first(where: { $0.id == id }), item.access == .ask else {
      throw VaultError.denied
    }
    let review = Review(
      item: id, account: item.account, generation: item.generation, started: clock(),
      session: session)
    pending = review
    return review
  }

  func decide(_ review: Review, allow: Bool) throws {
    guard session == review.session, pending == review, review.draft == nil || !allow else {
      throw VaultError.denied
    }
    try transact(review.item, allow ? .simulated : .declined) { entries in
      let elapsed = clock() - review.started
      guard elapsed >= 0, elapsed < 300 else { throw VaultError.expired }
      guard let entry = entries.first(where: { $0.item.id == review.item }),
        entry.item.account == review.account, entry.item.generation == review.generation,
        entry.item.access == .ask
      else { throw VaultError.denied }
      if allow { try validate(entry.secret) }
    }
  }
}

extension Broker {
  func propose(_ draft: RoutineDraft) throws -> Review {
    guard pending == nil || clock() - (pending?.started ?? 0) >= 300,
      !history.contains(where: { $0.runKey == draft.runKey }),
      catalog.contains(where: { $0.id == draft.item && $0.account == draft.account })
    else { throw VaultError.denied }
    var request = try review(draft.item)
    request.draft = draft
    pending = request
    return request
  }

  func isPending(_ request: Review) -> Bool {
    let elapsed = clock() - request.started
    return session == request.session && pending == request && elapsed >= 0 && elapsed < 300
  }

  func cancelRoutine(for id: UUID) {
    if pending?.item == id, pending?.draft != nil { pending = nil }
  }

  func cancel(_ request: Review) {
    if pending == request { pending = nil }
  }

  func dispatch(_ request: Review, active: () -> Bool, connector: DraftSender) throws
    -> DraftDelivery
  {
    guard let draft = request.draft, request.session == session, pending == request else {
      throw VaultError.denied
    }
    var credential = Data()
    defer { credential.resetBytes(in: 0..<credential.count) }
    try transact(request.item, .unknown, runKey: draft.runKey, reference: request.id) { entries in
      let elapsed = clock() - request.started
      guard elapsed >= 0, elapsed < 300, active(),
        let entry = entries.first(where: { $0.item.id == request.item }),
        entry.item.account == draft.account, entry.item.generation == request.generation,
        entry.item.access == .ask
      else { throw VaultError.denied }
      try validate(entry.secret)
      guard draft.body.range(of: entry.secret) == nil else { throw VaultError.denied }
      credential = entry.secret
    }
    // A slow Keychain commit may consume the rest of the lease. Leave a
    // durable uncertain outcome if authority disappeared during that write.
    let elapsed = clock() - request.started
    guard elapsed >= 0, elapsed < 300, session == request.session, active() else {
      throw VaultError.expired
    }
    return try connector.start(draft, credential: credential)
  }

  func canConfirm(_ request: Review) -> Bool {
    guard session == request.session, request.draft != nil,
      let last = history.last(where: { $0.item == request.item }),
      last.reference == request.id, last.outcome == .unknown
    else { return false }
    return catalog.contains {
      $0.id == request.item && $0.generation == request.generation && $0.access == .ask
    }
  }

  func confirm(_ request: Review, tokens: Int) throws {
    guard canConfirm(request) else { throw VaultError.locked }
    try transact(request.item, .confirmed, reference: request.id, tokens: tokens) { entries in
      guard
        entries.contains(where: {
          $0.item.id == request.item && $0.item.generation == request.generation
            && $0.item.access == .ask
        })
      else { throw VaultError.denied }
    }
  }
}
