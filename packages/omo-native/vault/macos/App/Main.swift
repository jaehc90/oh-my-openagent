import AppKit
import LocalAuthentication
import SwiftUI

@main
enum Main {
  @MainActor static func main() {
    do {
      guard CommandLine.arguments.count == 1 else { throw VaultError.denied }
      try Trust.verify(team: signingTeam)
      VaultApp.main()
    } catch {
      FileHandle.standardError.write(
        Data("OmO Vault refused launch. A trusted app is required.\n".utf8))
      exit(77)
    }
  }
}

private struct VaultApp: App {
  @StateObject private var owner = Owner()

  var body: some Scene {
    Window("OmO Vault", id: "vault") {
      VaultView(owner: owner)
        .onDisappear { owner.lock() }
        .onReceive(
          NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)
        ) { _ in owner.lock() }
        .onReceive(
          NSWorkspace.shared.notificationCenter.publisher(
            for: NSWorkspace.screensDidSleepNotification)
        ) { _ in owner.lock() }
        .onReceive(
          NSWorkspace.shared.notificationCenter.publisher(
            for: NSWorkspace.sessionDidResignActiveNotification)
        ) { _ in owner.lock() }
        .onReceive(
          DistributedNotificationCenter.default().publisher(
            for: Notification.Name("com.apple.screenIsLocked"))
        ) { _ in owner.lock() }
        .onReceive(
          NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)
        ) { _ in
          if !owner.busy { owner.lock() }
        }
    }.defaultSize(width: 640, height: 510)
  }
}

@MainActor
final class Owner: ObservableObject {
  @Published private(set) var items: [Item]?
  @Published private(set) var events: [Event] = []
  @Published private(set) var busy = false
  @Published var notice = ""
  @Published var dialog: Dialog?
  private var context: LAContext?
  private var pending: (id: UUID, action: Action)?
  private var timeout: Task<Void, Never>?
  private let keys = DeviceKeychain(team: signingTeam)
  private var broker: Broker?

  private func open() throws -> Broker {
    if let broker { return broker }
    let files = FileManager.default
    let support = try files.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let dir = support.appendingPathComponent("OmOVault", isDirectory: true)
    try files.createDirectory(
      at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let current = try Broker(storage: Storage(directory: dir, keys: keys))
    broker = current
    return current
  }

  func lock() {
    timeout?.cancel()
    context?.invalidate()
    context = nil
    pending = nil
    broker?.lock()
    dialog = nil
    items = nil
    events = []
    busy = false
    notice = ""
  }

  func review(_ item: Item) {
    guard !busy, let broker, let request = try? broker.review(item.id) else { return }
    dialog = .review(request)
  }

  func perform(_ action: Action) {
    guard !busy else { return }
    dialog = nil
    notice = ""
    let auth = LAContext()
    auth.touchIDAuthenticationAllowableReuseDuration = 0
    let id = UUID()
    pending = (id, action)
    context = auth
    busy = true
    auth.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: action.reason) {
      [weak self] ok, _ in
      Task { @MainActor in
        guard let self, let auth = self.context, let active = self.pending, active.id == id else {
          return
        }
        let action = active.action
        self.pending = nil
        defer {
          self.busy = false
          self.context = nil
          auth.invalidate()
        }
        guard ok else {
          self.lock()
          self.notice = "Authentication cancelled or unavailable."
          return
        }
        do {
          let broker = try self.open()
          auth.interactionNotAllowed = true
          self.keys.prepared = auth
          defer { self.keys.prepared = nil }
          try action.run(broker)
          if case .create = action {
            self.notice = "Vault created. Unlock it to add a test item."
            return
          }
          self.items = try broker.items()
          self.events = try broker.activity()
          self.timeout?.cancel()
          self.timeout = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(300)) } catch { return }
            self?.lock()
          }
          if case .decide(_, let allow) = action {
            self.notice =
              allow ? "One offline test approved. No request sent." : "Request declined."
          }
        } catch {
          self.lock()
          self.notice = "Action refused. Check the signed app, local vault and Keychain access."
        }
      }
    }
  }
}
