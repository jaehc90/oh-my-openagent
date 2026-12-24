import Foundation

@objc protocol VaultMessages {
  func ready(reply: @escaping @Sendable (Bool) -> Void)
  func exchange(_ frame: Data, reply: @escaping @Sendable (Data) -> Void)
}

@available(macOS 13.0, *)
final class VaultXPC: NSObject, NSXPCListenerDelegate {
  typealias Open = @MainActor @Sendable () -> RoutineChannel?
  private let listener = NSXPCListener.anonymous()
  private let open: Open

  init(team: String, open: @escaping Open) throws {
    self.open = open
    super.init()
    listener.setConnectionCodeSigningRequirement(try Peer.client.requirement(team: team))
    listener.delegate = self
    listener.resume()
  }
  deinit { listener.invalidate() }
  var endpoint: NSXPCListenerEndpoint { listener.endpoint }

  func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection)
    -> Bool
  {
    guard listener === self.listener, Peer.local(connection) else { return false }
    connection.exportedInterface = NSXPCInterface(with: VaultMessages.self)
    let state = ConnectionState(open: open)
    connection.exportedObject = Service(state: state)
    connection.invalidationHandler = { Task { @MainActor in state.close() } }
    connection.interruptionHandler = { Task { @MainActor in state.close() } }
    connection.resume()
    return true
  }

  @MainActor private final class ConnectionState {
    private let open: Open
    private var channel: RoutineChannel?
    private var closed = false
    nonisolated init(open: @escaping Open) { self.open = open }
    func exchange(_ frame: Data) async -> Data {
      guard !closed else { return Data() }
      if channel == nil { channel = open() }
      return await channel?.exchange(frame) ?? Data()
    }
    func close() {
      closed = true
      channel?.disconnect()
      channel = nil
    }
  }
  private final class Service: NSObject, VaultMessages {
    let state: ConnectionState
    init(state: ConnectionState) { self.state = state }

    func ready(reply: @escaping @Sendable (Bool) -> Void) {
      reply(NSXPCConnection.current().map(Peer.local) == true)
    }

    func exchange(_ frame: Data, reply: @escaping @Sendable (Data) -> Void) {
      guard NSXPCConnection.current().map(Peer.local) == true, (1...100000).contains(frame.count)
      else {
        reply(Data())
        return
      }
      let handle = state
      Task { @MainActor in
        let response = await handle.exchange(frame)
        reply(response.count <= 64000 ? response : Data())
      }
    }
  }

  // Authenticate an empty round trip first. Never put sensitive draft input
  // in the first message to a newly supplied endpoint.
  @MainActor final class Client {
    private let c: NSXPCConnection
    private var authenticated = false
    private var closed = false
    init(endpoint: NSXPCListenerEndpoint, team: String) throws {
      c = NSXPCConnection(listenerEndpoint: endpoint)
      c.remoteObjectInterface = NSXPCInterface(with: VaultMessages.self)
      c.setCodeSigningRequirement(try Peer.vault.requirement(team: team))
      c.interruptionHandler = { @Sendable [weak self] in Task { @MainActor in self?.close() } }
      c.invalidationHandler = { @Sendable [weak self] in Task { @MainActor in self?.close() } }
      c.resume()
    }
    func authenticate(_ completion: @escaping @MainActor @Sendable (Bool) -> Void) {
      guard
        let peer = c.remoteObjectProxyWithErrorHandler({ @Sendable _ in
          Task { @MainActor in
            self.close()
            completion(false)
          }
        }) as? VaultMessages
      else {
        close()
        completion(false)
        return
      }
      peer.ready { ok in
        Task { @MainActor in
          guard !self.closed, ok, Peer.local(self.c) else {
            self.close()
            completion(false)
            return
          }
          self.authenticated = true
          completion(true)
        }
      }
    }
    func send(_ data: Data, reply: @escaping @Sendable (Data) -> Void) {
      guard authenticated, Peer.local(c), (1...100000).contains(data.count),
        let peer = c.remoteObjectProxyWithErrorHandler({ @Sendable _ in reply(Data()) })
          as? VaultMessages
      else {
        reply(Data())
        return
      }
      peer.exchange(data) { bytes in reply(bytes.count <= 64000 ? bytes : Data()) }
    }
    func close() {
      guard !closed else { return }
      closed = true
      authenticated = false
      c.invalidate()
    }
  }
}
