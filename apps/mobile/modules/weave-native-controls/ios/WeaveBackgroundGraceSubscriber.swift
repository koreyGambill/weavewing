import ExpoModulesCore
import UIKit

/// Owns the app's one background task, which keeps connections alive through a quick app switch.
public final class WeaveBackgroundGraceSubscriber: ExpoAppDelegateSubscriber {
  /// Posted on the main thread just before the grace ends and iOS suspends the app. Observers that
  /// must act before then, such as the tailcat forwards, handle it synchronously and briefly.
  static let graceWillExpire = Notification.Name("WeaveBackgroundGraceWillExpire")

  private var task = UIBackgroundTaskIdentifier.invalid

  public func applicationWillResignActive(_ application: UIApplication) {
    guard task == .invalid else { return }
    task = application.beginBackgroundTask(withName: "Weave connection grace") { [weak self] in
      NotificationCenter.default.post(name: Self.graceWillExpire, object: nil)
      self?.endTask(application)
    }
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    endTask(application)
  }

  private func endTask(_ application: UIApplication) {
    guard task != .invalid else { return }
    application.endBackgroundTask(task)
    task = .invalid
  }
}
