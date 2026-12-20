import Foundation
import LocalAuthentication
import Security

func actionTests() throws {
  try temporary { dir in
    let items = FakeItems()
    let keys = DeviceKeychain(team: "TESTTEAM01", items: items)
    let broker = try Broker(storage: Storage(directory: dir, keys: keys))
    let account = try Account(profile: "home", label: "editor", routine: "weekend", version: 1)
    let marker = UUID().uuidString
    func perform(_ action: Action) throws {
      try check(!action.reason.contains(marker))
      keys.prepared = LAContext()
      defer { keys.prepared = nil }
      try action.run(broker)
      try check(items.value?.count == 32 && items.value?.range(of: Data(marker.utf8)) == nil)
      let files = try FileManager.default.contentsOfDirectory(
        at: dir, includingPropertiesForKeys: nil)
      for file in files where file.pathExtension == "vault" {
        let bytes = try Data(contentsOf: file)
        try check(bytes.range(of: Data(marker.utf8)) == nil)
        try check(bytes.range(of: Data(account.routine.utf8)) == nil)
      }
    }
    try perform(.create)
    try refused { _ = try broker.items() }
    try perform(.unlock)
    try perform(.enroll(account, Data(marker.utf8)))
    let item = try broker.items()[0]
    try perform(.access(item, .ask))
    let cancelled = try broker.review(item.id)
    items.status = errSecUserCanceled
    try refused { try perform(.decide(cancelled, true)) }
    items.status = errSecSuccess
    try perform(.unlock)
    try refused { try perform(.decide(cancelled, true)) }
    let draft = try broker.review(item.id)
    try perform(.decide(draft, true))
    try check(try broker.activity().last?.outcome == .simulated)
    try perform(.rotate(item, Data(UUID().uuidString.utf8)))
    try check(try broker.items()[0].access == .never)
    try perform(.delete(item))
    try check(try broker.items().isEmpty)
    try check(items.valid && items.adds == 1 && items.updates == 5)
    print(
      "PASS owner actions from creation through deletion, no credential in authentication reasons")
  }
}
