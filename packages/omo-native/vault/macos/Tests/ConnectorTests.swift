import Foundation

private struct ResponseFixture: ResponsesTransport {
  let data: Data
  func start(_ request: URLRequest) throws -> ResponseBody {
    return { data }
  }
}

@MainActor func connectorTests() async throws {
  let token = UUID().uuidString
  let request = try sampleDraft(UUID())
  for mode in ["ok", "echo", "escaped", "source", "usage", "extra", "failure", "oversize"] {
    var packet: [String: Any] = [
      "post": "Example", "comment": "comment", "thumbnail": "image", "alt": "description",
      "reason": "evidence",
      "claims": [["claim": "claim", "sourceId": mode == "source" ? "unknown" : "s1"]],
    ]
    if mode == "extra" { packet["debug"] = "private" }
    if mode == "echo" || mode == "escaped" { packet["post"] = token }
    var text = String(decoding: try JSONSerialization.data(withJSONObject: packet), as: UTF8.self)
    if mode == "escaped" { text = text.replacingOccurrences(of: "-", with: "\\u002d") }
    var data = try JSONSerialization.data(withJSONObject: [
      "status": mode == "failure" ? "incomplete" : "completed",
      "usage": ["total_tokens": mode == "usage" ? -1 : 17],
      "output": [
        [
          "type": "message", "role": "assistant",
          "content": [["type": "output_text", "text": text]],
        ]
      ],
    ])
    if mode == "oversize" { data.append(Data(count: 128001)) }
    let sender = ResponsesConnector(transport: ResponseFixture(data: data))
    let receive = try sender.start(request, credential: Data(token.utf8))
    let result = try? await receive()
    try check((result != nil) == (mode == "ok"))
  }
  print(
    "PASS bounded response, wrong source, extra field, usage, incomplete and literal or encoded credential reflection"
  )
}

func wireTests() throws {
  let id = UUID().uuidString.lowercased()
  let payload = RoutineWire.Payload(
    audience: "reader", guide: "private",
    sources: [.init(id: "s1", title: "test", excerpt: "fictional news", date: nil)])
  let input = RoutineWire.Input(
    item: id, account: "account-1", profile: "work", routine: "morning", skill: "brief-vault-1",
    model: "gpt-4.1-mini", destination: "https://api.openai.com/v1/responses",
    operation: "editor.draft", run: 1, version: 1, attempt: 1, payload: payload)
  let frame = RoutineWire.Frame(
    correlation: UUID().uuidString.lowercased(), id: nil, kind: "propose", protocol: 1,
    request: input, target: nil)
  let wire = String(decoding: try RoutineWire.encode(frame), as: UTF8.self)
  func accepts(_ text: String) -> Bool {
    guard let value = try? RoutineWire.Frame.parse(Data(text.utf8)), let input = value.request
    else { return false }
    return (try? input.freeze()) != nil
  }
  try check(accepts(wire))
  for (before, after) in [
    ("propose", "approve"), ("api.openai.com", "other.invalid"), ("editor.draft", "editor.teach"),
    ("private", "a\\u202eb"), ("\"run\":1", "\"run\":1,\"run\":2"), ("\"run\":1", "\"run\":true"),
    ("\"guide\":", "\"owner\":true,\"guide\":"), ("gpt-4.1-mini", "other"),
  ] {
    try check(!accepts(wire.replacingOccurrences(of: before, with: after)))
  }
  try check(!accepts(String(repeating: " ", count: 100001)))
  print(
    "PASS strict proposal shape, duplicate keys, owner injection, destination, model and review controls"
  )
}

// Drive the network delegate directly. No task is resumed or sent.
@MainActor func transportTests() async throws {
  let target = URL(string: "https://api.openai.com/v1/responses")!
  let session = URLSession(configuration: .ephemeral)
  defer { session.invalidateAndCancel() }
  for mode in ["ok", "redirect", "oversize", "status", "mime", "host"] {
    let stream = AsyncThrowingStream<Data, Error>.makeStream()
    let delegate = BoundedResponse(stream.continuation)
    let task = session.dataTask(with: target)
    let url = mode == "host" ? URL(string: "https://other.invalid/")! : target
    let response = HTTPURLResponse(
      url: url, statusCode: mode == "status" ? 401 : 200, httpVersion: nil,
      headerFields: ["Content-Type": mode == "mime" ? "text/html" : "application/json"])!
    if mode == "redirect" {
      delegate.urlSession(
        session, task: task, willPerformHTTPRedirection: response, newRequest: URLRequest(url: url)
      ) { redirect in precondition(redirect == nil) }
    } else {
      delegate.urlSession(session, dataTask: task, didReceive: response) { _ in }
      delegate.urlSession(
        session, dataTask: task, didReceive: Data(count: mode == "oversize" ? 128001 : 12))
    }
    delegate.urlSession(session, task: task, didCompleteWithError: nil)
    var iterator = stream.stream.makeAsyncIterator()
    let received = try? await iterator.next()
    try check((received != nil) == (mode == "ok"))
  }
  print(
    "PASS network delegate rejects redirects, oversized bodies, error status, wrong content type and changed host"
  )
}
