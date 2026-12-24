import Foundation

/// No network entitlement is granted to the vault app. This transport is
/// only usable after separate signed release review. Tests use an offline transport.
final class HTTPS: ResponsesTransport {
  func start(_ request: URLRequest) throws -> ResponseBody {
    guard request.url?.absoluteString == "https://api.openai.com/v1/responses",
      request.httpMethod == "POST", request.httpShouldHandleCookies == false,
      let body = request.httpBody, body.count <= 64000
    else { throw VaultError.denied }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.urlCache = nil
    configuration.timeoutIntervalForResource = 45
    configuration.waitsForConnectivity = false
    let stream = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingOldest(1))
    let delegate = BoundedResponse(stream.continuation)
    let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    let task = session.dataTask(with: request)
    task.resume()
    return {
      defer { session.invalidateAndCancel() }
      for try await data in stream.stream { return data }
      throw VaultError.unavailable
    }
  }
}

// URLSession serializes delegate callbacks on its private serial queue.
final class BoundedResponse: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let output: AsyncThrowingStream<Data, Error>.Continuation
  private var bytes = Data()
  private var accepted = false
  init(_ output: AsyncThrowingStream<Data, Error>.Continuation) { self.output = output }
  private func stop() {
    accepted = false
    output.finish(throwing: VaultError.unavailable)
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    stop()
    completionHandler(nil)
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
    completionHandler:
      @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
      completionHandler(.performDefaultHandling, nil)
    } else {
      stop()
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }
  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
  ) {
    guard let http = response as? HTTPURLResponse, http.statusCode == 200,
      http.url?.absoluteString == "https://api.openai.com/v1/responses",
      http.mimeType == "application/json", http.expectedContentLength <= 128000
    else {
      stop()
      completionHandler(.cancel)
      return
    }
    accepted = true
    completionHandler(.allow)
  }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard accepted, data.count <= 128000 - bytes.count else {
      stop()
      dataTask.cancel()
      return
    }
    bytes.append(data)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard accepted, error == nil else {
      stop()
      return
    }
    output.yield(bytes)
    output.finish()
  }
}
