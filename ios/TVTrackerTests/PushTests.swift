import Foundation
import Testing

@testable import TVTracker

private final class FakePhone: PushPhone, @unchecked Sendable {
    var allowed = PushPermission.undecided
    var answersYes = true
    var asked = 0
    var isRegistered = false
    var said: [String] = []

    func permission() async -> PushPermission { allowed }
    func ask() async -> Bool {
        asked += 1
        allowed = answersYes ? .allowed : .denied
        return answersYes
    }
    func register() { isRegistered = true }
    func unregister() { isRegistered = false }
    func say(_ title: String, _ body: String) async { said.append(title) }
}

struct PushSubjectTests {
    private func subject(_ name: String) throws -> PushSubject? {
        let payload = try JSONSerialization.jsonObject(with: fixture(name)) as? [String: Any]
        return PushSubject(try #require(payload))
    }

    @Test func readsWhatTheServerSends() throws {
        let episode = try #require(try subject("push-episode"))
        #expect(episode.title == TitleKey(kind: .show, id: "100"))
        #expect(episode.episodeId == "100-s1e2")

        let show = try #require(try subject("push-show"))
        #expect(show.episodeId == nil)
        #expect(try subject("push-movie")?.title == TitleKey(kind: .movie, id: "603"))
        #expect(try subject("push-test") == nil)
        #expect(PushSubject(["kind": "other", "id": "1"]) == nil)
    }
}

extension ServerTests {
    @MainActor
    struct PushTests {
        private let phone = FakePhone()
        private let tokens = MemoryTokens("old-token")
        private let session: Session
        private let token = Data([0x0a, 0xff])

        init() {
            FakeServer.requests = []
            let cache = ScreenCache(
                folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
            session = fakeSession(tokens: tokens, cache: cache)
        }

        private func push(available: Bool = true, zone: @escaping () -> String = { "Europe/Paris" })
            -> Push
        {
            Push(
                session: session, phone: phone, isAvailable: available, environment: "sandbox",
                timeZone: zone)
        }

        private var sent: [String] {
            FakeServer.requests.map { "\($0.httpMethod!) \($0.url!.path())" }
        }

        @Test func asksOnlyWhenNotificationsAreWantedAndOnlyOnce() async {
            let push = push()
            await push.refresh()
            #expect(phone.asked == 0 && !phone.isRegistered)

            await push.allow()
            await push.allow()
            #expect(phone.asked == 1 && phone.isRegistered)
            #expect(push.permission == .allowed)
        }

        @Test func aNoIsRemembered() async {
            let push = push()
            phone.answersYes = false
            await push.allow()
            await push.allow()
            #expect(phone.asked == 1 && !phone.isRegistered)
            #expect(push.permission == .denied)
        }

        /// A free account can't sign an app that asks for them.
        @Test func doesNothingInABuildWithoutThem() async {
            let push = push(available: false)
            phone.allowed = .allowed
            await push.allow()
            await push.refresh()
            #expect(phone.asked == 0 && !phone.isRegistered)
        }

        @Test func aSignedOutPhoneDoesNotRegister() async {
            FakeServer.answer = { _ in (204, Data()) }
            session.signOut()
            // It is sent on its own time, and mustn't land in the next test.
            while sent.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
            phone.allowed = .allowed
            let push = push()
            await push.refresh()
            #expect(!phone.isRegistered)

            await push.registered(token)
            #expect(sent == ["POST /api/v1/auth/logout"])
        }

        @Test func tellsTheServerOnceUntilSomethingChanges() async throws {
            let settings = try fixture("notification-settings")
            FakeServer.answer = { _ in (200, settings) }
            var zone = "Europe/Paris"
            let push = push { zone }

            await push.registered(token)
            await push.registered(token)
            #expect(sent == ["PUT /api/v1/devices"])
            let body = try JSONDecoder().decode(
                [String: String].self, from: FakeServer.requests[0].bodyData)
            #expect(
                body == ["token": "0aff", "environment": "sandbox", "timeZone": "Europe/Paris"])

            zone = "Asia/Tokyo"
            await push.registered(token)
            #expect(sent.count == 2)

            push.signedOut()
            await push.registered(token)
            #expect(sent.count == 3)
        }

        @Test func triesAgainWhenTheServerWasNotTold() async throws {
            let settings = try fixture("notification-settings")
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            let push = push()
            await push.registered(token)

            FakeServer.answer = { _ in (200, settings) }
            await push.registered(token)
            await push.registered(token)
            #expect(sent.count == 2)
        }

        /// Even when the server couldn't be told, a signed-out phone stays quiet.
        @Test func signingOutStopsThePhoneItself() {
            let push = push()
            phone.isRegistered = true
            push.opening = TitleKey(kind: .show, id: "1")
            push.signedOut()
            #expect(!phone.isRegistered)
            #expect(push.opening == nil)
        }

        @Test func aTapOpensItsTitle() {
            let push = push()
            push.open(["kind": "movie", "id": "603"])
            #expect(push.opening == TitleKey(kind: .movie, id: "603"))
        }

        @Test func marksWatchedWithNoScreenAndIsQuietAboutIt() async throws {
            let watched = try fixture("episode-watched")
            FakeServer.answer = { _ in (200, watched) }
            await push().markWatched(["kind": "show", "id": "100", "episodeId": "100-s2e1"])
            #expect(sent.first == "PUT /api/v1/episodes/100-s2e1/watched")
            #expect(phone.said.isEmpty)
        }

        @Test func aFailedMarkIsSaidInANotificationAndNotAgainInTheApp() async {
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            let push = push()
            let screens = Screens(session: session)
            push.screens = screens
            await push.markWatched(["kind": "show", "id": "100", "episodeId": "100-s2e1"])
            #expect(phone.said.count == 1)
            #expect(screens.refusal == nil)

            phone.said = []
            await push.markWatched(["kind": "show", "id": "100"])
            #expect(phone.said.isEmpty)
        }
    }

    @MainActor
    struct NotificationSettingsTests {
        private let screens: Screens

        init() {
            FakeServer.requests = []
            let cache = ScreenCache(
                folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
            screens = Screens(session: fakeSession(tokens: MemoryTokens("old-token"), cache: cache))
        }

        private var writes: [URLRequest] { FakeServer.requests.filter { $0.httpMethod != "GET" } }

        /// Answers a change as the server does, with all of them.
        private nonisolated static func answer(_ request: URLRequest) throws -> (Int, Data) {
            guard request.httpMethod == "PUT" else {
                return (200, try fixture("notification-settings"))
            }
            var settings =
                try JSONSerialization.jsonObject(with: request.bodyData) as? [String: Any] ?? [:]
            settings["timeZone"] = "Europe/Paris"
            return (200, try JSONSerialization.data(withJSONObject: settings))
        }

        @Test func switchesFlippedQuicklyAreAllSaved() async throws {
            FakeServer.answer = { try Self.answer($0) }
            await screens.notifications.load()

            let first = Task { await screens.setNotifications { $0.movies = true } }
            await Task.yield()
            await screens.setNotifications { $0.hour = 7 }
            await screens.setNotifications { $0.premieresOnly = true }
            #expect(screens.notificationSettings?.hour == 7)
            await first.value

            #expect(writes.map { $0.url!.path() }
                == Array(repeating: "/api/v1/settings/notifications", count: 2))
            #expect(screens.savingNotifications == nil)
            let saved = try #require(screens.notifications.screen)
            #expect(saved.movies && saved.premieresOnly && saved.hour == 7 && saved.episodes)
        }

        @Test func nothingIsSentForNoChange() async {
            FakeServer.answer = { try Self.answer($0) }
            await screens.setNotifications { $0.hour = 7 }
            await screens.notifications.load()
            await screens.setNotifications { $0.hour = 20 }
            #expect(writes.isEmpty)
        }

        @Test func aFailedChangeGoesBack() async {
            FakeServer.answer = { try Self.answer($0) }
            await screens.notifications.load()
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            await screens.setNotifications { $0.enabled = false }
            #expect(screens.notificationSettings?.enabled == true)
            #expect(screens.refusal != nil)
            #expect(writes.count == 1)
        }

        @Test func aTestSaysWhatCameOfIt() async {
            FakeServer.answer = { _ in (200, Data(#"{"sent":1}"#.utf8)) }
            await screens.testNotifications()
            #expect(screens.testAnswer?.hasPrefix("Sent.") == true)

            FakeServer.answer = { _ in
                (429, Data(#"{"error":{"code":"limited","message":"Wait."}}"#.utf8))
            }
            await screens.testNotifications()
            #expect(screens.testAnswer == "Wait.")
            #expect(!screens.isTesting)
        }
    }
}
