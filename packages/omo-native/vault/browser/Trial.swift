import AppKit
import WebKit

// No script, field names, stored values, submit destination or page-to-host messages.
// This same HTML can be served by a human on a separately provisioned test origin.
private let form = """
  <!doctype html>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">
  <title>OmO offline form trial</title>
  <h1>Disposable test profile only</h1>
  <p>Use fictional data. This page cannot sign you in.</p>
  <dialog open>
  <form method="dialog">
  <label>Test account <input autocomplete="username" required></label>
  <label>Test password <input type="password" autocomplete="current-password" required></label>
  <button>Finish local rehearsal</button>
  </form>
  </dialog>
  """

private enum Scenario: String, CaseIterable {
  case entry, subframe, secondLoad, fragment, foreignHost, http, wrongPort, query

  var address: URL {
    switch self {
    case .foreignHost: return URL(string: "https://signin.invalid.attacker.invalid/login")!
    case .http: return URL(string: "http://signin.invalid/login")!
    case .wrongPort: return URL(string: "https://signin.invalid:444/login")!
    case .query: return URL(string: "https://signin.invalid/login?redirect=other")!
    default: return Handoff.entry
    }
  }
  var html: String {
    switch self {
    case .subframe:
      return "<!doctype html><iframe srcdoc='<p>child</p>'></iframe>"
    case .fragment:
      return "<meta http-equiv='refresh' content='0;url=#changed'>" + form
    default: return form
    }
  }
}

@MainActor
private final class Trial: NSObject, WKNavigationDelegate {
  private let scenario: Scenario
  private let browser: WKWebView
  private var gate = Handoff(start: ProcessInfo.processInfo.systemUptime)
  private var observer: NSKeyValueObservation?
  private var outcome: String?
  private var committed = false
  private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

  init(_ scenario: Scenario) {
    self.scenario = scenario
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    browser = WKWebView(frame: .zero, configuration: config)
    super.init()
    browser.isInspectable = false
    browser.navigationDelegate = self
  }

  func run() async -> Bool {
    guard !browser.isInspectable, !browser.configuration.websiteDataStore.isPersistent,
      !browser.configuration.defaultWebpagePreferences.allowsContentJavaScript
    else { return false }
    observer = browser.observe(\.url, options: [.new]) { [weak self] _, change in
      MainActor.assumeIsolated {
        guard let self, self.committed else { return }
        if !self.gate.observe(change.newValue ?? nil, now: self.now) { self.end("location") }
      }
    }
    defer {
      gate.stop()
      observer?.invalidate()
      browser.stopLoading()
      browser.navigationDelegate = nil
    }
    browser.loadHTMLString(scenario.html, baseURL: scenario.address)
    for _ in 0..<200 {
      if outcome != nil { break }
      try? await Task.sleep(for: .milliseconds(50))
    }
    print("\(scenario.rawValue) -> \(outcome ?? "timeout")")
    switch scenario {
    case .foreignHost, .http, .wrongPort, .query: return !committed && outcome == "navigation"
    case .entry: return committed && outcome == "manual"
    case .subframe: return committed && outcome == "frame"
    case .secondLoad: return committed && outcome == "navigation"
    case .fragment: return committed && (outcome == "location" || outcome == "navigation")
    }
  }

  private func end(_ code: String) {
    gate.stop()
    if outcome == nil { outcome = code }
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    let main = action.targetFrame?.isMainFrame == true
    guard webView === browser,
      gate.request(action.request.url, main: main, method: action.request.httpMethod, now: now)
    else {
      end(main ? "navigation" : "frame")
      return .cancel
    }
    return .allow
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    guard gate.commit(webView.url, now: now) else {
      end("commit")
      return
    }
    committed = true
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard gate.observe(webView.url, now: now) else {
      end("stopped")
      return
    }
    switch scenario {
    case .foreignHost, .http, .wrongPort, .query: end("unexpected")
    case .entry: end("manual")
    case .secondLoad: webView.loadHTMLString(form, baseURL: Handoff.entry)
    case .subframe, .fragment: break
    }
  }

  func webView(
    _ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!
  ) {
    end("redirect")
    webView.stopLoading()
  }

  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge) async
    -> (URLSession.AuthChallengeDisposition, URLCredential?)
  {
    end("challenge")
    return (.cancelAuthenticationChallenge, nil)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    end("failed")
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { end("failed") }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { end("terminated") }
}

@main
struct BrowserTrial {
  @MainActor static func main() async {
    if CommandLine.arguments.dropFirst().elementsEqual(["--fixture"]) {
      print(form)
      return
    }
    guard CommandLine.arguments.count == 1 else { exit(64) }
    _ = NSApplication.shared
    var passed = true
    for scenario in Scenario.allCases {
      let trial = Trial(scenario)
      if !(await trial.run()) { passed = false }
    }
    print("Decision: manual only. No manager access, credential operation or session transfer.")
    if !passed { exit(1) }
  }
}
