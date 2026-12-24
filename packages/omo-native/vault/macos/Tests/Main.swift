import Foundation

enum Failure: Error { case unexpected }

func check(_ condition: @autoclosure () throws -> Bool, line: UInt = #line, file: String = #fileID)
  throws
{
  guard try condition() else {
    print("Failed at \(file) line \(line)")
    throw Failure.unexpected
  }
}

func refused(_ action: () throws -> Void) throws {
  do { try action() } catch is VaultError { return }
  throw Failure.unexpected
}

func temporary(_ body: (URL) throws -> Void) throws {
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(
    at: dir, withIntermediateDirectories: false,
    attributes: [.posixPermissions: 0o700])
  defer { try? FileManager.default.removeItem(at: dir) }
  try body(dir)
}

@main
struct TestMain {
  @MainActor static func main() async throws {
    try storageTests()
    try brokerTests()
    try platformTests()
    try actionTests()
    try routineTests()
    try wireTests()
    try await channelTests()
    try await connectorTests()
    try await transportTests()
    try peerTests()
    if #available(macOS 13.0, *) { try await xpcRefusal() }
  }
}
