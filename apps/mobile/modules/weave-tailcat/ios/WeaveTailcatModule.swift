import ExpoModulesCore
import Foundation
import UIKit

/// Errors cross to JavaScript without the underlying cause, whose message can carry the address.
final class TailcatAddressException: Exception, @unchecked Sendable {
  override var reason: String { "This is not a tailcat address." }
}

final class TailcatForwardException: Exception, @unchecked Sendable {
  override var reason: String { "tailcat could not start a forward." }
}

/// The forwards JavaScript has open, by id.
private actor TailcatForwards {
  private var forwards: [String: TailcatForward] = [:]
  private var nextId = 0
  private var generation = 0

  func open(address: TailcatAddress, remotePort: UInt16) async throws -> (id: String, port: UInt16) {
    let opening = generation
    let (forward, port) = try await TailcatForward.open(address: address, remotePort: remotePort)
    // `closeAll` ran while this one was starting, so it closes too.
    guard opening == generation else {
      await forward.close()
      throw CancellationError()
    }
    nextId += 1
    let id = "tailcat-\(nextId)"
    forwards[id] = forward
    return (id, port)
  }

  func close(_ id: String) async {
    await forwards.removeValue(forKey: id)?.close()
  }

  func closeAll() async {
    generation += 1
    let closing = forwards.values
    forwards.removeAll()
    for forward in closing { await forward.close() }
  }
}

/// Opens tailcat forwards for the connection runtime. Each forward lives until JavaScript closes
/// it, the bundle reloads, iOS is about to suspend the app, or the app terminates.
public final class WeaveTailcatModule: Module, @unchecked Sendable {
  private let forwards = TailcatForwards()
  private var observers: [NSObjectProtocol] = []
  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  public func definition() -> ModuleDefinition {
    Name("WeaveTailcat")

    OnCreate {
      self.observeLifecycle()
    }

    OnDestroy {
      for observer in self.observers { NotificationCenter.default.removeObserver(observer) }
      self.observers = []
      let forwards = self.forwards
      Task { await forwards.closeAll() }
    }

    AsyncFunction("openForward") { (address: String, port: Int) async throws -> [String: Any] in
      guard Self.isTailcatAddress(address), let address = TailcatAddress(rawValue: address) else {
        throw TailcatAddressException()
      }
      guard let remotePort = UInt16(exactly: port), remotePort != 0 else {
        throw TailcatForwardException()
      }
      do {
        let opened = try await self.forwards.open(address: address, remotePort: remotePort)
        return ["id": opened.id, "port": Int(opened.port)]
      } catch {
        throw TailcatForwardException()
      }
    }

    AsyncFunction("closeForward") { (id: String) async in
      await self.forwards.close(id)
    }
  }

  /// The shape the server and desktop accept: "tc" and up to 2048 base64url characters.
  static func isTailcatAddress(_ text: String) -> Bool {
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

  private func observeLifecycle() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.enteredBackground() }
      },
      center.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.endBackgroundTask() }
      },
      center.addObserver(
        forName: UIApplication.willTerminateNotification, object: nil, queue: .main
      ) { [weak self] _ in
        self?.closeAllBeforeExit()
      },
    ]
  }

  /// Keeps forwards through a quick app switch, and closes them when iOS is about to suspend the
  /// app: a suspended forward cannot carry traffic, and iOS can reclaim its listening socket. The
  /// connection runtime reconnects through a new forward when the app returns.
  @MainActor
  private func enteredBackground() {
    guard backgroundTask == .invalid else { return }
    backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Weave tailcat forwards") {
      [weak self] in
      guard let self else { return }
      let forwards = self.forwards
      Task {
        await forwards.closeAll()
        await MainActor.run { self.endBackgroundTask() }
      }
    }
  }

  @MainActor
  private func endBackgroundTask() {
    guard backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  /// Gives the forwards a moment to tell the host their connections ended.
  private func closeAllBeforeExit() {
    let forwards = forwards
    let done = DispatchSemaphore(value: 0)
    Task.detached {
      await forwards.closeAll()
      done.signal()
    }
    _ = done.wait(timeout: .now() + 1)
  }
}
