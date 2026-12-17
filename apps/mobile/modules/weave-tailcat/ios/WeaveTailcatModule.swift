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
/// opens between the end of the grace and the app's return to the foreground.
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
      self.forwards.destroy()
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

  // Every handler runs on the main thread and changes admission synchronously, so the events apply
  // in the order iOS delivers them.
  private func observeLifecycle() {
    let center = NotificationCenter.default
    let forwards = forwards
    observers = [
      // A suspended app cannot carry traffic, and iOS can reclaim its listening sockets, so the
      // listeners stop before the poster ends the background task. The tailcat clients finish
      // closing afterwards. The connection runtime reconnects through a new forward on return.
      center.addObserver(forName: Self.graceWillExpire, object: nil, queue: nil) { _ in
        forwards.suspend()
      },
      // The grace can still run out between these two, so both reopen admission.
      center.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
      ) { _ in
        forwards.resume()
      },
      center.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { _ in
        forwards.resume()
      },
      center.addObserver(
        forName: UIApplication.willTerminateNotification, object: nil, queue: .main
      ) { _ in
        let closing = forwards.destroy()
        // Up to a second for the forwards to tell the host their connections ended.
        let done = DispatchSemaphore(value: 0)
        Task.detached {
          await closing.value
          done.signal()
        }
        _ = done.wait(timeout: .now() + 1)
      },
    ]
  }
}
