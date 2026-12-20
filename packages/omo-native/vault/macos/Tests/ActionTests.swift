import Foundation

func actionTests() throws {
  try temporary { dir in
    let keys = MemoryKeys()
    let broker = try Broker(storage: Storage(directory: dir, keys: keys))
    let account = try Account(profile: "home", label: "editor", routine: "weekend", version: 1)
    let marker = UUID().uuidString
    func perform(_ action: Action) throws {
      try check(!action.reason.contains(marker))
      try action.run(broker)
    }
    try perform(.create)
    try refused { _ = try broker.items() }
    try perform(.unlock)
    try perform(.enroll(account, Data(marker.utf8)))
    let item = try broker.items()[0]
    try perform(.access(item, .ask))
    let draft = try broker.review(item.id)
    try perform(.decide(draft, true))
    try check(try broker.activity().last?.outcome == .simulated)
    try perform(.rotate(item, Data(UUID().uuidString.utf8)))
    try check(try broker.items()[0].access == .never)
    try perform(.delete(item))
    try check(try broker.items().isEmpty)
    print(
      "PASS owner actions from creation through deletion, no credential in authentication reasons")
  }
}
