import Foundation

/// Constructed by the reviewed platform parser, never decoded from an agent object.
struct RoutineDraft: Equatable, Sendable {
  let item: UUID
  let account: Account
  let run: Int
  let attempt: Int
  let runKey: String
  let body: Data
  let sources: Set<String>

  var preview: String {
    """
    One use · expires in five minutes
    Profile  \(account.profile)
    Account  \(account.label)
    Routine  \(account.routine) v\(account.version) · brief-vault-1
    Run  \(run) · attempt \(attempt)
    Operation  editor.draft
    POST https://api.openai.com/v1/responses
    Model  gpt-4.1-mini · output limit 2,048 tokens
    The following text is untrusted request data.
    \(String(decoding: body, as: UTF8.self))
    """
  }
}

struct DraftResult: Sendable {
  let packet: Data
  let tokens: Int
}

// Starting the bounded call is synchronous with reservation. The network
// completion can arrive after the owner locks or the client disconnects.
typealias DraftDelivery = @MainActor () async throws -> DraftResult
protocol DraftSender {
  func start(_ draft: RoutineDraft, credential: Data) throws -> DraftDelivery
}
