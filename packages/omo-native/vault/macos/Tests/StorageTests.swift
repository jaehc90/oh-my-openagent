import CryptoKit
import Foundation

final class MemoryKeys: KeyProtection {
  func finish() {}
  var key: SymmetricKey?
  var unavailable = false
  var rejectWrite = false
  func unlock() throws -> SymmetricKey {
    guard !unavailable, let key else { throw VaultError.locked }
    return key
  }
  func commit(_ value: SymmetricKey, creating: Bool) throws {
    guard !unavailable, !rejectWrite, creating == (key == nil) else { throw VaultError.locked }
    key = value
  }
}

func storageTests() throws {
  try temporary { dir in
    let keys = MemoryKeys()
    let marker = Data(UUID().uuidString.utf8)
    let disk = try Storage(directory: dir, keys: keys)
    try refused { _ = try Storage(directory: dir, keys: keys) }
    try refused { _ = try disk.read() }
    try disk.write(marker, creating: true)
    try check(try disk.read() == marker)
    func files() throws -> [URL] {
      try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        .filter { $0.pathExtension == "vault" }
    }
    let original = try Data(contentsOf: files()[0])
    try check(original.range(of: marker) == nil)
    try refused { try disk.write(marker, creating: true) }
    keys.unavailable = true
    try refused { _ = try disk.read() }
    keys.unavailable = false
    keys.rejectWrite = true
    try refused { try disk.write(Data("new".utf8), creating: false) }
    try check(try disk.read() == marker)
    keys.rejectWrite = false
    try disk.write(marker, creating: false)
    let latest = try files()[0]
    let current = try Data(contentsOf: latest)
    try check(original != current)
    try original.write(to: latest)
    try refused { _ = try disk.read() }
    var damaged = current
    damaged[12] ^= 1
    try damaged.write(to: latest)
    try refused { _ = try disk.read() }
    try current.write(to: latest)
    try temporary { clone in
      let target = clone.appendingPathComponent(latest.lastPathComponent)
      try current.write(to: target)
      let copy = try Storage(directory: clone, keys: MemoryKeys())
      try refused { _ = try copy.read() }
      try refused { try copy.write(marker, creating: true) }
    }
    try FileManager.default.removeItem(at: latest)
    try FileManager.default.createSymbolicLink(at: latest, withDestinationURL: dir)
    try refused { _ = try disk.read() }
  }
  print(
    "PASS encrypted storage, writer exclusion, missing key, failed commit, clone, rollback, corruption and symlink"
  )
}
