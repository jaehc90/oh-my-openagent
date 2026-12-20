import CryptoKit
import Darwin
import Foundation

enum VaultError: Error {
  case locked, unavailable, invalid, denied, expired
}

// The platform owns only the current unlock key. Never create on a failed unlock.
protocol KeyProtection: AnyObject {
  func finish()
  func unlock() throws -> SymmetricKey
  func commit(_ key: SymmetricKey, creating: Bool) throws
}

final class Storage {
  private let keys: KeyProtection
  private let directory: URL
  private let lock: Int32
  private var previous: URL?
  private let context = Data("omo.native.vault.snapshot.v1".utf8)
  private let limit = 4 * 1024 * 1024

  init(directory: URL, keys: KeyProtection) throws {
    self.keys = keys
    self.directory = directory
    var stat = stat()
    guard lstat(directory.path, &stat) == 0, stat.st_mode & S_IFMT == S_IFDIR,
      stat.st_uid == geteuid(), stat.st_mode & 0o077 == 0
    else { throw VaultError.unavailable }
    lock = open(
      directory.appendingPathComponent("writer.lock").path,
      O_CREAT | O_RDWR | O_EXLOCK | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard lock >= 0 else { throw VaultError.unavailable }
  }

  deinit { close(lock) }

  private func location(_ key: SymmetricKey) -> URL {
    let hash = key.withUnsafeBytes { SHA256.hash(data: $0) }
    return directory.appendingPathComponent(
      hash.map { String(format: "%02x", $0) }.joined() + ".vault")
  }

  func finish() {
    keys.finish()
    previous = nil
  }

  func read() throws -> Data {
    previous = nil
    let key = try keys.unlock()
    guard key.bitCount == 256 else { throw VaultError.locked }
    let file = location(key)
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw VaultError.unavailable }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == geteuid(),
      info.st_nlink == 1, info.st_size > 28, info.st_size <= limit
    else { throw VaultError.invalid }
    do {
      let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
      guard let bytes = try handle.read(upToCount: limit + 1), bytes.count == info.st_size else {
        throw VaultError.invalid
      }
      let clear = try AES.GCM.open(
        AES.GCM.SealedBox(combined: bytes), using: key, authenticating: context)
      previous = file
      return clear
    } catch { throw VaultError.invalid }
  }

  // Stage and flush a new generation before changing the platform key. Never select
  // a generation by modification time, and never fall back to an earlier key.
  func write(_ data: Data, creating: Bool) throws {
    guard !data.isEmpty, data.count <= limit - 28 else { throw VaultError.invalid }
    if creating {
      guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path),
        names.allSatisfy({ !$0.hasSuffix(".vault") })
      else { throw VaultError.denied }
    } else if previous == nil {
      throw VaultError.locked
    }
    let key = SymmetricKey(size: .bits256)
    let file = location(key)
    do {
      guard let bytes = try AES.GCM.seal(data, using: key, authenticating: context).combined else {
        throw VaultError.invalid
      }
      let fd = open(file.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
      guard fd >= 0 else { throw VaultError.unavailable }
      defer { close(fd) }
      try FileHandle(fileDescriptor: fd, closeOnDealloc: false).write(contentsOf: bytes)
      guard fsync(fd) == 0 else { throw VaultError.unavailable }
    } catch { throw VaultError.unavailable }
    do {
      try keys.commit(key, creating: creating)
    } catch {
      try? FileManager.default.removeItem(at: file)
      throw VaultError.locked
    }
    if let previous { try? FileManager.default.removeItem(at: previous) }
    previous = nil
  }
}
