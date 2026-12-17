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

extension TailcatForward: ClosableForward {}

/// Opens tailcat forwards for the connection runtime. Each forward lives until JavaScript closes
/// it, the bundle reloads, the app's background grace runs out, or the app terminates. No forward
/// opens while the grace is spent and the app has not returned to the foreground.
public final class WeaveTailcatModule: Module, @unchecked Sendable {
  /// `WeaveBackgroundGraceSubscriber` posts this on the main thread just before it ends the app's
  /// background task, which owns the grace for every connection.
  private static let graceWillExpire = Notification.Name("WeaveBackgroundGraceWillExpire")

  private let forwards = TailcatForwardRegistry<TailcatForward>()
  private var observers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("WeaveTailcat")

    OnCreate {
      self.observeLifecycle()
    }

    OnDestroy {
      for observer in self.observers { NotificationCenter.default.removeObserver(observer) }
      self.observers = []
      let forwards = self.forwards
      Task { await forwards.destroy() }
    }

    AsyncFunction("openForward") { (address: String, port: Int) async throws -> [String: Any] in
      guard isTailcatAddress(address), let address = TailcatAddress(rawValue: address) else {
        throw TailcatAddressException()
      }
      guard let remotePort = UInt16(exactly: port), remotePort != 0 else {
        throw TailcatForwardException()
      }
      do {
        let opened = try await self.forwards.open {
          try await TailcatForward.open(address: address, remotePort: remotePort)
        }
        return ["id": opened.id, "port": Int(opened.port)]
      } catch {
        throw TailcatForwardException()
      }
    }

    AsyncFunction("closeForward") { (id: String) async in
      await self.forwards.close(id)
    }
  }

  private func observeLifecycle() {
    let center = NotificationCenter.default
    let forwards = forwards
    observers = [
      // No queue, so the forwards are closed before the poster ends the background task: a
      // suspended app cannot carry traffic, and iOS can reclaim its listening sockets. The
      // connection runtime reconnects through a new forward once the app is back.
      center.addObserver(forName: Self.graceWillExpire, object: nil, queue: nil) { _ in
        Self.waitBriefly { await forwards.suspend() }
      },
      center.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
      ) { _ in
        Task { await forwards.resume() }
      },
      center.addObserver(
        forName: UIApplication.willTerminateNotification, object: nil, queue: .main
      ) { _ in
        Self.waitBriefly { await forwards.destroy() }
      },
    ]
  }

  /// Runs `work` off the calling thread and waits up to a second, long enough for the forwards to
  /// tell the host their connections ended.
  private static func waitBriefly(_ work: @escaping @Sendable () async -> Void) {
    let done = DispatchSemaphore(value: 0)
    Task.detached {
      await work()
      done.signal()
    }
    _ = done.wait(timeout: .now() + 1)
  }
}
