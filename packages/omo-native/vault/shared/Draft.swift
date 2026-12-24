import Foundation

struct Account: Codable, Equatable {
  let profile: String
  let label: String
  let routine: String
  let version: Int

  init(profile: String, label: String, routine: String, version: Int) throws {
    guard
      [profile, label, routine].allSatisfy({ $0.wholeMatch(of: /[A-Za-z0-9_-]{1,64}/) != nil }),
      (1...9_007_199_254_740_991).contains(version)
    else { throw VaultError.invalid }
    self.profile = profile
    self.label = label
    self.routine = routine
    self.version = version
  }
}

enum Access: String, Codable { case never, ask }

struct Item: Codable {
  let id: UUID
  let account: Account
  var generation = 1
  var access = Access.never
}

struct Event: Codable {
  enum Outcome: String, Codable {
    case enrolled, rotated, deleted, never, ask, simulated, declined, unknown, confirmed
  }
  var id = UUID()
  let at: Date
  let item: UUID
  let outcome: Outcome
  var runKey: String?
  var reference: UUID?
  var tokens: Int?
}

// Reviews are created in the broker. Only the local demo has no routine.
struct Review: Equatable {
  let id = UUID()
  let item: UUID
  let account: Account
  let generation: Int
  let started: TimeInterval
  let session: UUID
  var draft: RoutineDraft?

  var preview: String {
    if let draft {
      return "Item  \(item.uuidString.lowercased()) · generation \(generation)\n" + draft.preview
    }
    return """
      Offline test · No network request or charge
      Profile  \(account.profile)
      Account  \(account.label) · generation \(generation)
      Routine  \(account.routine) · version \(account.version) · brief-vault-1
      Operation  editor.draft
      Target  POST https://api.openai.com/v1/responses
      Model  gpt-4.1-mini · up to 2,048 output tokens
      One use · expires in five minutes
      Sample input
      {"audience":"test readers","guide":"Write one sentence.","sources":[{"id":"s1","title":"Preview","excerpt":"The trial ended.","date":null}]}
      """
  }
}
