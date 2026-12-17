import Foundation

/// A forward the registry can close.
protocol ClosableForward: Sendable {
  func close() async
}

/// The forwards JavaScript has open, by id, and whether new ones may open. A suspended registry
/// opens nothing until `resume`; a destroyed one opens nothing again.
actor TailcatForwardRegistry<Forward: ClosableForward> {
  enum Admission: Sendable {
    case open
    case suspended
    case destroyed
  }

  struct NotAdmitted: Error {}

  private var admission = Admission.open
  private var forwards: [String: Forward] = [:]
  private var nextId = 0
  // Bumped by every close-all, so a forward that was still starting closes as it finishes.
  private var generation = 0

  func open(
    _ start: @Sendable () async throws -> (Forward, UInt16)
  ) async throws -> (id: String, port: UInt16) {
    guard admission == .open else { throw NotAdmitted() }
    let opening = generation
    let (forward, port) = try await start()
    guard admission == .open, opening == generation else {
      await forward.close()
      throw NotAdmitted()
    }
    nextId += 1
    let id = "tailcat-\(nextId)"
    forwards[id] = forward
    return (id, port)
  }

  func close(_ id: String) async {
    await forwards.removeValue(forKey: id)?.close()
  }

  /// Refuses new forwards, then closes the open ones.
  func suspend() async {
    if admission == .open { admission = .suspended }
    await closeAll()
  }

  func resume() {
    if admission == .suspended { admission = .open }
  }

  /// Refuses new forwards for good, then closes the open ones.
  func destroy() async {
    admission = .destroyed
    await closeAll()
  }

  private func closeAll() async {
    generation += 1
    let closing = forwards.values
    forwards.removeAll()
    for forward in closing { await forward.close() }
  }
}

/// The address shape the server and desktop accept, `TAILCAT_ADDRESS_PATTERN` in contracts: "tc"
/// and 1 to 2048 base64url characters.
func isTailcatAddress(_ text: String) -> Bool {
  guard text.hasPrefix("tc") else { return false }
  let rest = text.utf8.dropFirst(2)
  return (1...2048).contains(rest.count)
    && rest.allSatisfy { byte in
      switch byte {
      case UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
        UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "_"), UInt8(ascii: "-"):
        true
      default:
        false
      }
    }
}
