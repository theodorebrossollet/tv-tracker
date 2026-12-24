import SwiftUI
import UserNotifications

/// Notifications as iOS does them.
struct ThisPhone: PushPhone {
    func permission() async -> PushPermission {
        await withCheckedContinuation { answer in
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                switch settings.authorizationStatus {
                case .notDetermined: answer.resume(returning: .undecided)
                case .denied: answer.resume(returning: .denied)
                default: answer.resume(returning: .allowed)
                }
            }
        }
    }

    func ask() async -> Bool {
        let allowed = try? await UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .sound])
        return allowed ?? false
    }

    @MainActor func register() {
        UIApplication.shared.registerForRemoteNotifications()
    }

    @MainActor func unregister() {
        UIApplication.shared.unregisterForRemoteNotifications()
    }

    func say(_ title: String, _ body: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}

/// Hears from iOS about notifications. It is there before any screen is, because
/// "Mark watched" starts the app without one.
final class AppDelegate: NSObject, UIApplicationDelegate, @preconcurrency
    UNUserNotificationCenterDelegate
{
    /// The names the server uses (`PushPayload`).
    private enum Category { static let episode = "EPISODE", title = "TITLE" }
    private enum Action { static let markWatched = "MARK_WATCHED", open = "OPEN" }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        guard TVTrackerApp.push?.isAvailable == true else { return true }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let markWatched = UNNotificationAction(
            identifier: Action.markWatched, title: "Mark watched", options: [])
        let open = UNNotificationAction(
            identifier: Action.open, title: "Open", options: [.foreground])
        center.setNotificationCategories([
            UNNotificationCategory(
                identifier: Category.episode, actions: [markWatched, open], intentIdentifiers: []),
            UNNotificationCategory(
                identifier: Category.title, actions: [open], intentIdentifiers: []),
        ])
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { await TVTrackerApp.push?.registered(deviceToken) }
    }

    /// Shown over the app too: one a day is worth seeing wherever it lands.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler done: @escaping () -> Void
    ) {
        let payload = response.notification.request.content.userInfo
        guard response.actionIdentifier == Action.markWatched else {
            TVTrackerApp.push?.open(payload)
            done()
            return
        }
        // iOS lets the app run until `done`, for about half a minute.
        Task {
            await TVTrackerApp.push?.markWatched(payload)
            done()
        }
    }
}
