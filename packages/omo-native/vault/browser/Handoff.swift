import Foundation

/// One offline navigation. A matching address never establishes a signed-in session.
struct Handoff {
  static let entry = URL(string: "https://signin.invalid/login")!
  enum Phase { case fresh, loading, manualOnly, stopped }
  private(set) var phase = Phase.fresh
  private let start: TimeInterval
  private var last: TimeInterval

  init(start: TimeInterval) {
    self.start = start
    self.last = start
  }

  mutating func stop() { phase = .stopped }

  // Reject even equivalent spellings. Never normalize a redirect, userinfo,
  // fragment, alternate port or query into a permitted address.
  private mutating func check(_ url: URL?, now: TimeInterval) -> Bool {
    guard phase != .stopped, now.isFinite, start >= 0, now >= last, now - start < 60,
      let url, url.baseURL == nil,
      url.absoluteString.utf8.elementsEqual(Self.entry.absoluteString.utf8)
    else {
      stop()
      return false
    }
    last = now
    return true
  }

  mutating func request(_ url: URL?, main: Bool, method: String?, now: TimeInterval) -> Bool {
    guard phase == .fresh, main, method == "GET", check(url, now: now) else {
      stop()
      return false
    }
    phase = .loading
    return true
  }

  mutating func commit(_ url: URL?, now: TimeInterval) -> Bool {
    guard phase == .loading, check(url, now: now) else {
      stop()
      return false
    }
    phase = .manualOnly
    return true
  }

  mutating func observe(_ url: URL?, now: TimeInterval) -> Bool {
    guard phase == .manualOnly, check(url, now: now) else {
      stop()
      return false
    }
    return true
  }
}
