import Foundation

// The transport stays inside the broker. It cannot supply a destination or
// receive a raw agent request. Only the validated packet leaves this process.
typealias ResponseBody = @MainActor () async throws -> Data
protocol ResponsesTransport {
  func start(_ request: URLRequest) throws -> ResponseBody
}

struct ResponsesConnector: DraftSender {
  let transport: ResponsesTransport

  func start(_ draft: RoutineDraft, credential: Data) throws -> DraftDelivery {
    guard let token = String(data: credential, encoding: .ascii),
      token.wholeMatch(of: /[A-Za-z0-9._~-]{1,4096}/) != nil,
      draft.body.range(of: credential) == nil
    else { throw VaultError.denied }
    var request = URLRequest(
      url: URL(string: "https://api.openai.com/v1/responses")!,
      cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.httpShouldHandleCookies = false
    request.httpBody = draft.body
    let receive = try transport.start(request)
    return {
      let data = try await receive()
      guard data.count <= 128000, data.range(of: credential) == nil else {
        throw VaultError.invalid
      }
      let result = try JSONDecoder().decode(Response.self, from: data)
      guard result.status == "completed", result.output.count == 1,
        let message = result.output.first, message.type == "message", message.role == "assistant",
        message.content.count == 1, let part = message.content.first, part.type == "output_text",
        part.text.utf8.count <= 64000, (0...100000).contains(result.usage.totalTokens)
      else { throw VaultError.invalid }
      let bytes = Data(part.text.utf8)
      let packet = try JSONDecoder().decode(Packet.self, from: bytes)
      let clean = try RoutineWire.encode(packet)
      guard clean.count <= 60000, clean.range(of: credential) == nil,
        try JSONSerialization.jsonObject(with: bytes) as? NSDictionary
          == JSONSerialization.jsonObject(with: clean) as? NSDictionary,
        packet.valid(draft.sources), !packet.values.contains(where: { $0.contains(token) })
      else { throw VaultError.invalid }
      return DraftResult(packet: clean, tokens: result.usage.totalTokens)
    }
  }

  private struct Response: Decodable {
    struct Message: Decodable {
      struct Part: Decodable { let type, text: String }
      let type, role: String
      let content: [Part]
    }
    struct Usage: Decodable {
      enum CodingKeys: String, CodingKey { case totalTokens = "total_tokens" }
      let totalTokens: Int
    }
    let status: String
    let output: [Message]
    let usage: Usage
  }
  private struct Packet: Codable {
    struct Claim: Codable { let claim, sourceId: String }
    let post, comment, thumbnail, alt, reason: String
    let claims: [Claim]
    var values: [String] {
      [post, comment, thumbnail, alt, reason] + claims.flatMap { [$0.claim, $0.sourceId] }
    }
    func valid(_ ids: Set<String>) -> Bool {
      zip([post, comment, thumbnail, alt, reason], [3000, 1250, 500, 300, 600]).allSatisfy {
        RoutineWire.valid($0, $1)
      } && (1...20).contains(claims.count)
        && claims.allSatisfy { ids.contains($0.sourceId) && RoutineWire.valid($0.claim, 600) }
    }
  }
}
