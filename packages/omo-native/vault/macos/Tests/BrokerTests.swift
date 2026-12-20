import Foundation

func brokerTests() throws {
  try temporary { dir in
    let keys = MemoryKeys()
    var now = 100.0
    let canary = UUID().uuidString
    let account = try Account(profile: "work", label: "drafts", routine: "morning", version: 2)
    let personal = try Account(profile: "personal", label: "drafts", routine: "morning", version: 2)
    var broker: Broker? = try Broker(storage: Storage(directory: dir, keys: keys), clock: { now })
    try refused { try broker!.unlock() }
    try broker!.create()
    try broker!.unlock()
    let id = try broker!.enroll(account, secret: Data(canary.utf8))
    let second = try broker!.enroll(personal, secret: Data(UUID().uuidString.utf8))
    try refused { _ = try broker!.enroll(account, secret: Data("duplicate".utf8)) }
    try refused { _ = try broker!.review(id) }
    try broker!.setAccess(id, .ask)
    try refused { _ = try broker!.review(second) }
    let approved = try broker!.review(id)
    try check(!approved.preview.contains(canary))
    try check(approved.account == account)
    try broker!.decide(approved, allow: true)
    try refused { try broker!.decide(approved, allow: true) }
    let declined = try broker!.review(id)
    try broker!.decide(declined, allow: false)
    try refused { try broker!.decide(declined, allow: true) }
    let stale = try broker!.review(id)
    now += 300
    try refused { try broker!.decide(stale, allow: true) }
    let interrupted = try broker!.review(id)
    broker!.lock()
    try refused { _ = try broker!.items() }
    try broker!.unlock()
    try refused { try broker!.decide(interrupted, allow: true) }
    let revoked = try broker!.review(id)
    try broker!.setAccess(id, .never)
    try broker!.setAccess(id, .ask)
    try refused { try broker!.decide(revoked, allow: true) }
    let rotated = try broker!.review(id)
    try broker!.rotate(id, secret: Data(UUID().uuidString.utf8))
    try refused { try broker!.decide(rotated, allow: true) }
    try refused { _ = try broker!.review(id) }
    try broker!.setAccess(id, .ask)
    let failed = try broker!.review(id)
    keys.rejectWrite = true
    try refused { try broker!.decide(failed, allow: true) }
    keys.rejectWrite = false
    try refused { try broker!.decide(failed, allow: true) }
    try broker!.unlock()
    let gone = try broker!.review(id)
    try broker!.delete(id)
    try refused { try broker!.decide(gone, allow: true) }
    broker = nil
    let next = try Broker(storage: Storage(directory: dir, keys: keys), clock: { now })
    try refused { _ = try next.items() }
    keys.unavailable = true
    try refused { try next.unlock() }
    keys.unavailable = false
    try next.unlock()
    try check(try next.items().map(\.id) == [second])
    try check(try next.activity().filter { $0.outcome == .simulated }.count == 1)
    for file in try FileManager.default.contentsOfDirectory(
      at: dir, includingPropertiesForKeys: nil) where file.pathExtension == "vault"
    {
      let bytes = try Data(contentsOf: file)
      try check(
        bytes.range(of: Data(canary.utf8)) == nil && bytes.range(of: Data("personal".utf8)) == nil)
    }
    print(
      "PASS default denial, profile isolation, one approval, denial, expiry, lock, revoke, rotation, failed audit, deletion and restart"
    )
  }
}
