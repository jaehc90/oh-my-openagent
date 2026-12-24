import Foundation

func routineTests() throws {
  try temporary { dir in
    let keys = MemoryKeys()
    let storage = try Storage(directory: dir, keys: keys)
    var now = 50.0
    let broker = Broker(storage: storage, clock: { now })
    try broker.create()
    try broker.unlock()
    let account = try Account(profile: "work", label: "account-1", routine: "morning", version: 1)
    let secret = Data(UUID().uuidString.utf8)
    let id = try broker.enroll(account, secret: secret)
    let draft = try sampleDraft(id)
    try refused { _ = try broker.propose(draft) }
    try broker.setAccess(id, .ask)
    var sent = 0
    let connector = TestSender { call, key in
      try check(key == secret && call == draft)
      try check(try broker.activity().last?.outcome == .unknown)
      sent += 1
    }
    func consume(_ review: Review, active: Bool = true) throws {
      _ = try broker.dispatch(review, active: { active }, connector: connector)
    }
    let stale = try broker.propose(draft)
    try check(stale.preview.contains("Test source") && stale.preview.contains("editor.draft"))
    try refused { try broker.decide(stale, allow: true) }
    now += 300
    try refused { try consume(stale) }
    let revoked = try broker.propose(draft)
    try broker.setAccess(id, .never)
    try broker.setAccess(id, .ask)
    try refused { try consume(revoked) }
    let lease = try broker.propose(draft)
    try refused { try consume(lease, active: false) }
    try refused { try consume(lease) }
    let stopped = try broker.propose(draft)
    broker.lock()
    try broker.unlock()
    try refused { try consume(stopped) }
    let failed = try broker.propose(draft)
    keys.rejectWrite = true
    try refused { try consume(failed) }
    keys.rejectWrite = false
    try check(sent == 0)
    try broker.unlock()
    let approved = try broker.propose(draft)
    try consume(approved)
    try refused { try consume(approved) }
    try check(sent == 1)
    let restarted = Broker(storage: storage)
    try restarted.unlock()
    try refused { _ = try restarted.propose(draft) }
    try check(try restarted.activity().last?.outcome == .unknown)
    print("PASS encrypted reservation, lease loss, expiry, lock, failed commit and restart replay")
  }
}

struct TestSender: DraftSender {
  let observe: (RoutineDraft, Data) throws -> Void
  func start(_ draft: RoutineDraft, credential: Data) throws -> DraftDelivery {
    try observe(draft, credential)
    return { throw VaultError.unavailable }
  }
}

func sampleDraft(_ id: UUID) throws -> RoutineDraft {
  RoutineDraft(
    item: id,
    account: try Account(profile: "work", label: "account-1", routine: "morning", version: 1),
    run: 1, attempt: 1, runKey: "logical-run", body: Data("Test source".utf8), sources: ["s1"])
}
