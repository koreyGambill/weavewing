import Foundation
import Network
import os

/// A loopback listener that carries each connection it accepts to one port of a tailcat address,
/// as `tailcat forward` does on the desktop. Only this device can reach the listener, so the app's
/// HTTP and WebSocket clients reach the host through it unchanged.
final class TailcatForward: Sendable {
  // Error details can carry the address, so they stay private in the log.
  private static let log = Logger(subsystem: "com.weave.tailcat", category: "forward")

  private let client: TailcatClient
  private let listener: NWListener
  private let remotePort: UInt16
  private let queue = DispatchQueue(label: "com.weave.tailcat.forward")
  private let state = OSAllocatedUnfairLock(initialState: State())

  private struct State {
    var bridges: [ObjectIdentifier: Task<Void, Never>] = [:]
    var closed = false
  }

  private init(client: TailcatClient, listener: NWListener, remotePort: UInt16) {
    self.client = client
    self.listener = listener
    self.remotePort = remotePort
  }

  /// Opens a forward and returns it with its listener's port once the listener is ready. The
  /// client reaches the relay only when the first connection arrives.
  static func open(address: TailcatAddress, remotePort: UInt16) async throws -> (TailcatForward, UInt16) {
    let client = try TailcatClient(address: address)
    let parameters = NWParameters.tcp
    // The loopback address keeps other devices out. `acceptLocalOnly` would also refuse this
    // device's own loopback connections on iOS.
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
    let listener: NWListener
    do {
      listener = try NWListener(using: parameters)
    } catch {
      await client.close()
      throw error
    }
    let forward = TailcatForward(client: client, listener: listener, remotePort: remotePort)
    do {
      return (forward, try await forward.start())
    } catch {
      await forward.close()
      throw error
    }
  }

  private func start() async throws -> UInt16 {
    let resumed = OSAllocatedUnfairLock(initialState: false)
    return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, any Error>) in
      let resume = { @Sendable (result: Result<UInt16, any Error>) in
        let first = resumed.withLock { done in
          defer { done = true }
          return !done
        }
        if first { continuation.resume(with: result) }
      }
      listener.stateUpdateHandler = { [weak self] state in
        switch state {
        case .ready:
          if let port = self?.listener.port?.rawValue {
            resume(.success(port))
          } else {
            resume(.failure(CancellationError()))
          }
        case .failed(let error):
          Self.log.error("listener failed: \(String(describing: error), privacy: .private)")
          resume(.failure(error))
          // iOS can take a suspended app's listening socket back. The connections through this
          // forward then fail, and the app reconnects through a new one.
          if let self { Task { await self.close() } }
        case .cancelled:
          resume(.failure(CancellationError()))
        default:
          break
        }
      }
      listener.newConnectionHandler = { [weak self] connection in
        guard let self else {
          connection.cancel()
          return
        }
        self.accept(connection)
      }
      listener.start(queue: queue)
    }
  }

  private func accept(_ local: NWConnection) {
    let key = ObjectIdentifier(local)
    let client = client
    let remotePort = remotePort
    let queue = queue
    state.withLock { state in
      guard !state.closed else {
        local.cancel()
        return
      }
      state.bridges[key] = Task { [weak self] in
        await Self.bridge(local, client: client, remotePort: remotePort, queue: queue)
        self?.state.withLock { _ = $0.bridges.removeValue(forKey: key) }
      }
    }
  }

  /// Stops accepting connections; those already accepted keep running until `close`.
  func stopAccepting() {
    state.withLock { $0.closed = true }
    listener.cancel()
  }

  /// Stops listening and ends every connection through the forward. Safe to call more than once.
  func close() async {
    stopAccepting()
    let bridges = state.withLock { state in
      defer { state.bridges.removeAll() }
      return Array(state.bridges.values)
    }
    for bridge in bridges { bridge.cancel() }
    // Closing the client also closes its connections, which ends their pending reads.
    await client.close()
  }

  /// Carries one local connection to the remote port until both sides finish or either fails.
  private static func bridge(
    _ local: NWConnection, client: TailcatClient, remotePort: UInt16, queue: DispatchQueue
  ) async {
    await withTaskCancellationHandler {
      local.start(queue: queue)
      let remote: Connection
      do {
        remote = try await client.connect(port: remotePort)
      } catch {
        log.error("tailcat dial failed: \(String(describing: error), privacy: .private)")
        local.cancel()
        return
      }
      await withTaskGroup(of: Bool.self) { group in
        group.addTask { await pumpToRemote(from: local, to: remote) }
        group.addTask { await pumpToLocal(from: remote, to: local) }
        // A failed direction leaves the other waiting forever, so a failure ends both.
        for await finishedCleanly in group where !finishedCleanly {
          group.cancelAll()
          local.cancel()
        }
      }
      local.cancel()
      await remote.close()
    } onCancel: {
      local.cancel()
    }
  }

  private static func pumpToRemote(from local: NWConnection, to remote: Connection) async -> Bool {
    do {
      while true {
        let (data, isComplete) = try await receive(from: local)
        if let data, !data.isEmpty { try await remote.send(data) }
        if isComplete {
          try await remote.closeWrite()
          return true
        }
      }
    } catch {
      return false
    }
  }

  private static func pumpToLocal(from remote: Connection, to local: NWConnection) async -> Bool {
    do {
      while true {
        let data = try await remote.receive()
        if data.isEmpty {
          try await send(nil, to: local, final: true)
          return true
        }
        try await send(data, to: local, final: false)
      }
    } catch {
      return false
    }
  }

  private static func receive(from connection: NWConnection) async throws -> (Data?, Bool) {
    try await withCheckedThrowingContinuation { continuation in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, isComplete, error in
        if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(returning: (data, isComplete))
        }
      }
    }
  }

  /// Sends bytes, or with `final` a FIN, which leaves the other direction open.
  private static func send(_ data: Data?, to connection: NWConnection, final: Bool) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
      connection.send(
        content: data,
        contentContext: final ? .finalMessage : .defaultMessage,
        isComplete: true,
        completion: .contentProcessed { error in
          if let error {
            continuation.resume(throwing: error)
          } else {
            continuation.resume()
          }
        }
      )
    }
  }
}
