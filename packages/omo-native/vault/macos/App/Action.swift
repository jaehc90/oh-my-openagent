import Foundation

enum Dialog: Identifiable {
  case enroll
  case rotate(Item)
  case delete(Item)
  case review(Review)

  var id: String {
    switch self {
    case .enroll: "enroll"
    case .rotate(let item): "rotate-" + item.id.uuidString
    case .delete(let item): "delete-" + item.id.uuidString
    case .review(let review): review.id.uuidString
    }
  }
}

enum Action: Sendable {
  case create, unlock
  case enroll(Account, Data)
  case rotate(Item, Data)
  case access(Item, Access)
  case delete(Item)
  case decide(Review, Bool)

  var reason: String {
    switch self {
    case .create: "Create an encrypted local OmO vault"
    case .unlock: "Unlock this Mac’s OmO vault"
    case .enroll(let account, _):
      "Enroll \(account.profile) / \(account.label) with access set to Never"
    case .rotate(let item, _):
      "Replace \(item.account.profile) / \(item.account.label) and revoke access"
    case .access(let item, let access):
      "Set \(item.account.profile) / \(item.account.label) draft access to \(access == .ask ? "Ask every time":"Never")"
    case .delete(let item): "Delete \(item.account.profile) / \(item.account.label) from this Mac"
    case .decide(let review, let allow):
      "\(allow ? "Approve once":"Record denial for") the offline draft test for \(review.account.profile) / \(review.account.label)"
    }
  }

  func run(_ broker: Broker) throws {
    switch self {
    case .create: try broker.create()
    case .unlock: try broker.unlock()
    case .enroll(let account, let secret): _ = try broker.enroll(account, secret: secret)
    case .rotate(let item, let secret): try broker.rotate(item.id, secret: secret)
    case .access(let item, let access): try broker.setAccess(item.id, access)
    case .delete(let item): try broker.delete(item.id)
    case .decide(let review, let allow): try broker.decide(review, allow: allow)
    }
  }
}
