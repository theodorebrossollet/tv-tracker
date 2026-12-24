import Foundation
import Observation

enum PushPermission: Sendable {
    case undecided, denied, allowed
}

/// What the phone does about notifications: iOS, or tests.
protocol PushPhone: Sendable {
    func permission() async -> PushPermission
    /// Shows iOS's own question, which it asks once ever.
    func ask() async -> Bool
    /// Has Apple send the phone's token to `Push.registered`.
    @MainActor func register()
    @MainActor func unregister()
    /// A notification of the app's own.
    func say(_ title: String, _ body: String) async
}

/// What a notification is about, as the server wrote it (`PushPayload`).
struct PushSubject: Equatable {
    let title: TitleKey
    /// Only when "Mark watched" can mean one thing.
    let episodeId: String?

    /// Nil for one about no title, such as the test.
    init?(_ payload: [AnyHashable: Any]) {
        guard
            let kind = (payload["kind"] as? String).flatMap(TitleKind.init(rawValue:)),
            kind != .other,
            let id = payload["id"] as? String
        else { return nil }
        title = TitleKey(kind: kind, id: id)
        episodeId = payload["episodeId"] as? String
    }
}

/// This phone's side of notifications: telling the server where to send them, and
/// acting on them. What they are about is in `Screens`, with the other settings.
@MainActor
@Observable
final class Push {
    /// Off in a build signed with a free account, which can't have them.
    let isAvailable: Bool
    private(set) var permission = PushPermission.undecided
    /// The title of a tapped notification, until its page is open.
    var opening: TitleKey?

    /// What is on screen, when the app is.
    @ObservationIgnored weak var screens: Screens?
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let phone: any PushPhone
    @ObservationIgnored private let environment: String
    @ObservationIgnored private let timeZone: () -> String

    /// What the server was last told, so it is only told again when that changes.
    private struct Registration: Equatable {
        let session: String
        let token: String
        let timeZone: String
    }
    @ObservationIgnored private var told: Registration?

    init(
        session: Session, phone: any PushPhone, isAvailable: Bool, environment: String,
        timeZone: @escaping () -> String = { TimeZone.autoupdatingCurrent.identifier }
    ) {
        self.session = session
        self.phone = phone
        self.isAvailable = isAvailable
        self.environment = environment
        self.timeZone = timeZone
    }

    /// For the app coming on screen: the permission, Apple's token and the time
    /// zone can all have changed.
    func refresh() async {
        guard isAvailable, session.token != nil else { return }
        permission = await phone.permission()
        if permission == .allowed { phone.register() }
    }

    /// For wanting notifications: asks, if iOS hasn't yet.
    func allow() async {
        await refresh()
        guard isAvailable, permission == .undecided else { return }
        permission = await phone.ask() ? .allowed : .denied
        if permission == .allowed { phone.register() }
    }

    /// Apple's answer to `register`. If the server can't be told now, it is the
    /// next time the app comes on screen.
    func registered(_ token: Data) async {
        guard let sessionToken = session.token else { return }
        let registration = Registration(
            session: sessionToken, token: token.map { String(format: "%02x", $0) }.joined(),
            timeZone: timeZone())
        guard registration != told else { return }
        let request = ChangeRequest(
            "PUT", "devices",
            body: [
                "token": registration.token, "environment": environment,
                "timeZone": registration.timeZone,
            ])
        guard
            let settings: NotificationSettingsResponse = try? await session.write(
                request.method, request.path, body: request.body)
        else { return }
        told = registration
        screens?.notifications.replace(with: settings)
    }

    /// The server forgets the phone with the session, but it may not have heard.
    func signedOut() {
        told = nil
        opening = nil
        guard isAvailable else { return }
        phone.unregister()
    }

    func open(_ payload: [AnyHashable: Any]) {
        opening = PushSubject(payload)?.title
    }

    /// "Mark watched", which runs without opening the app, so a failure has only
    /// another notification to say it in.
    func markWatched(_ payload: [AnyHashable: Any]) async {
        guard let episodeId = PushSubject(payload)?.episodeId else { return }
        let screens = screens ?? Screens(session: session)
        if await !screens.mark(episodeId, watched: true) {
            screens.refusal = nil
            await phone.say("Couldn't mark it watched", "Open TV Tracker to try again.")
        }
    }
}
