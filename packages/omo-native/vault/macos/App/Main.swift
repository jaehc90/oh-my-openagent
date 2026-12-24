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
          if owner.shouldLockOnBackground { owner.lock() }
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
  private var routineID: UUID?
  private var decision: CheckedContinuation<Bool?, Never>?
  private var routinePrompt: UUID?
  var shouldLockOnBackground: Bool { pending == nil && routinePrompt == nil }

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
    decision?.resume(returning: nil)
    decision = nil
    routineID = nil
    routinePrompt = nil
    keys.prepared = nil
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

// The signed host must provide an independent lease authority. There is no
// endpoint registry, environment override or implicit launcher trust.
extension Owner {
  @available(macOS 13.0, *)
  func routineListener(active: @escaping @MainActor (RoutineDraft) -> Bool) throws -> VaultXPC {
    try Trust.verify(team: signingTeam)
    return try VaultXPC(team: signingTeam) { [weak self] in
      guard let self, let broker = self.broker, self.items != nil else { return nil }
      return RoutineChannel(
        broker: broker, connector: ResponsesConnector(transport: HTTPS()),
        active: active,
        review: { [weak self] request in await self?.authorize(request) },
        receipt: { [weak self] in
          guard let self else { throw VaultError.locked }
          try await self.authenticateRoutine("Record the outcome of the reviewed draft")
        },
        finished: { [weak self] request in self?.endRoutine(request) })
    }
  }

  func answer(_ request: Review, _ allow: Bool?) {
    if request.draft == nil {
      if let allow { perform(.decide(request, allow)) }
      return
    }
    guard routineID == request.id, let decision else { return }
    self.decision = nil
    dialog = nil
    decision.resume(returning: allow)
  }

  private func authorize(_ request: Review) async -> Bool? {
    guard !busy, dialog == nil, items != nil, NSApp.isActive else { return nil }
    busy = true
    routineID = request.id
    let allowed = await withCheckedContinuation { continuation in
      decision = continuation
      dialog = .review(request)
      Task { @MainActor [weak self] in
        try? await Task.sleep(for: .seconds(30))
        self?.answer(request, nil)
      }
    }
    guard let allowed, routineID == request.id, NSApp.isActive else { return nil }
    do {
      try await authenticateRoutine(
        allowed ? "Send this reviewed draft once" : "Record this draft denial")
      return allowed
    } catch { return nil }
  }

  private func authenticateRoutine(_ reason: String) async throws {
    guard let id = routineID, items != nil else { throw VaultError.locked }
    context?.invalidate()
    keys.prepared = nil
    let auth = LAContext()
    context = auth
    auth.touchIDAuthenticationAllowableReuseDuration = 0
    routinePrompt = id
    defer { if routinePrompt == id { routinePrompt = nil } }
    let ok = await withCheckedContinuation { continuation in
      auth.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
        continuation.resume(returning: ok)
      }
    }
    guard ok, context === auth, routineID == id else { throw VaultError.denied }
    auth.interactionNotAllowed = true
    keys.prepared = auth
  }

  private func endRoutine(_ request: Review) {
    guard routineID == request.id else { return }
    keys.prepared = nil
    context?.invalidate()
    context = nil
    routineID = nil
    busy = false
    guard NSApp.isActive, let broker, let items = try? broker.items(),
      let events = try? broker.activity()
    else {
      lock()
      return
    }
    self.items = items
    self.events = events
  }
}
