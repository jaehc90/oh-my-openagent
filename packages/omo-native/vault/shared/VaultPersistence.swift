import Foundation

enum VaultError: Error {
  case locked, unavailable, invalid, denied, expired
}

// Internal to the owner process. Each read requires owner authorization.
// A write must either advance the authenticated generation or leave the previous one usable.
protocol VaultPersistence: AnyObject {
  func read() throws -> Data
  func write(_ data: Data, creating: Bool) throws
  func finish()
}
