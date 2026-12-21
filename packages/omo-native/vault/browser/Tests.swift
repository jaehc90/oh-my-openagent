import Foundation

@main
struct Tests {
  static func main() {
    let entry = Handoff.entry
    let valid = entry.absoluteString
    let variants = [
      "http://signin.invalid/login", "https://signin.invalid:443/login",
      "https://signin.invalid:444/login", "https://signin.invalid./login",
      "https://signin.invalid.attacker.invalid/login", "https://sub.signin.invalid/login",
      "https://signin.invalid@other.invalid/login", "https://account@signin.invalid/login",
      "https://signin.invalid/login?return=other", valid + "#fragment", valid + "/",
      "https://signin.invalid/%6Cogin", "https://signin.invalid/../login",
      "https://signіn.invalid/login", "data:text/html,example", "about:blank", "file:///login",
    ]
    for candidate in variants {
      var gate = Handoff(start: 0)
      precondition(!gate.request(URL(string: candidate), main: true, method: "GET", now: 1))
      precondition(gate.phase == .stopped)
      precondition(!gate.request(entry, main: true, method: "GET", now: 2))
    }
    print("PASS exact entry and terminal rejection of \(variants.count) URL variants")
    for (main, method) in [(false, "GET"), (true, "POST"), (true, nil)] {
      var gate = Handoff(start: 0)
      precondition(!gate.request(entry, main: main, method: method, now: 0))
    }
    var missing = Handoff(start: 0)
    precondition(!missing.request(nil, main: true, method: "GET", now: 0))
    print("PASS only a top-level GET with a known destination can start")
    for now in [-1.0, 60, 61, Double.nan, Double.infinity] {
      var gate = Handoff(start: 0)
      precondition(!gate.request(entry, main: true, method: "GET", now: now))
    }
    var outOfOrder = Handoff(start: 0)
    precondition(!outOfOrder.commit(entry, now: 1))
    var changed = Handoff(start: 0)
    precondition(changed.request(entry, main: true, method: "GET", now: 0))
    precondition(!changed.commit(URL(string: valid + "#changed"), now: 1))
    for event in ["navigation", "replay", "expiry", "rollback", "lock", "lateCommit"] {
      var gate = Handoff(start: 0)
      precondition(gate.request(entry, main: true, method: "GET", now: 1))
      precondition(gate.commit(entry, now: 2))
      precondition(gate.phase == .manualOnly)
      switch event {
      case "navigation": precondition(!gate.observe(URL(string: valid + "#changed"), now: 3))
      case "replay": precondition(!gate.request(entry, main: true, method: "GET", now: 3))
      case "expiry": precondition(!gate.observe(entry, now: 60))
      case "rollback": precondition(!gate.observe(entry, now: 1))
      case "lock": gate.stop()
      default: precondition(!gate.commit(entry, now: 3))
      }
      precondition(gate.phase == .stopped)
      precondition(!gate.observe(entry, now: 4))
    }
    print(
      "PASS navigation, replay, expiry, clock rollback, lock and stale callbacks stop the attempt")
  }
}
