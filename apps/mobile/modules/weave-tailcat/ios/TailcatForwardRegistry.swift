import Foundation
import Synchronization

/// A forward the registry can stop and close.
protocol ClosableForward: Sendable {
  /// Stops accepting connections at once.
  func stopAccepting()
  /// Ends the connections through the forward and releases it.
  func close() async
}

/// The forwards JavaScript has open, by id, and whether new ones may open. Admission changes apply
/// synchronously, in the order the app's lifecycle events call them: a suspended registry opens
/// nothing until `resume`, and a destroyed one opens nothing again. A forward stops accepting
/// connections under the same lock that removes it, so no registered listener outlives a suspend.
/// One still starting is not registered yet; it stops itself when it finds the registry changed.
final class TailcatForwardRegistry<Forward: ClosableForward>: Sendable {
  enum Admission: Sendable {
    case open
    case suspended
    case destroyed
  }

  struct NotAdmitted: Error {}

  private struct State: ~Copyable {
    var admission = Admission.open
    var forwards: [String: Forward] = [:]
    var nextId = 0
    // Bumped whenever the forwards are taken, so a forward still starting then closes as it finishes.
    var generation = 0
  }

  private let state = Mutex(State())

  func open(
    _ start: @Sendable () async throws -> (Forward, UInt16)
  ) async throws -> (id: String, port: UInt16) {
    let opening = try state.withLock { state throws(NotAdmitted) -> Int in
      guard state.admission == .open else { throw NotAdmitted() }
      return state.generation
    }
    let (forward, port) = try await start()
    let id = state.withLock { state -> String? in
      guard state.admission == .open, state.generation == opening else {
        forward.stopAccepting()
        return nil
      }
      state.nextId += 1
      let id = "tailcat-\(state.nextId)"
      state.forwards[id] = forward
      return id
    }
    guard let id else {
      await forward.close()
      throw NotAdmitted()
    }
    return (id, port)
  }

  func close(_ id: String) async {
    let forward = state.withLock { state in
      let forward = state.forwards.removeValue(forKey: id)
      forward?.stopAccepting()
      return forward
    }
    await forward?.close()
  }

  /// Refuses new forwards until `resume`, stops every registered one accepting connections before it
  /// returns, and closes them in the background; the returned task finishes once they are closed.
  @discardableResult
  func suspend() -> Task<Void, Never> {
    takeForwards { admission in
      if admission == .open { admission = .suspended }
    }
  }

  func resume() {
    state.withLock { state in
      if state.admission == .suspended { state.admission = .open }
    }
  }

  /// Refuses new forwards for good, then stops and closes the open ones as `suspend` does.
  @discardableResult
  func destroy() -> Task<Void, Never> {
    takeForwards { admission in admission = .destroyed }
  }

  private func takeForwards(_ admit: (inout Admission) -> Void) -> Task<Void, Never> {
    let taken = state.withLock { state -> [Forward] in
      admit(&state.admission)
      state.generation += 1
      defer { state.forwards.removeAll() }
      for forward in state.forwards.values { forward.stopAccepting() }
      return Array(state.forwards.values)
    }
    // Forwards close concurrently, so one's bridges never wait on another's; TailcatKit still
    // releases their native clients one at a time.
    return Task.detached {
      await withTaskGroup(of: Void.self) { group in
        for forward in taken { group.addTask { await forward.close() } }
      }
    }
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
