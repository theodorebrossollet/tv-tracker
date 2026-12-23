import Foundation
import Testing

@testable import TVTracker

/// `FakeServer` is shared, so everything using it runs one at a time.
@Suite(.serialized)
enum ServerTests {}

extension ServerTests {
    @MainActor
    struct SessionTests {
        private let tokens = MemoryTokens("old-token")
        private let cache = ScreenCache(
            folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))

        init() {
            FakeServer.requests = []
        }

        private func session() -> Session { fakeSession(tokens: tokens, cache: cache) }

        private func refusal(_ code: String) -> Data {
            Data(#"{"error":{"code":"\#(code)","message":"A sentence."}}"#.utf8)
        }

        @Test func signingInKeepsTheTokenAndDropsTheLastAccountsScreens() async throws {
            tokens.token = nil
            cache.write(Data("{}".utf8), for: "watching")
            let login = try fixture("login")
            FakeServer.answer = { _ in (200, login) }
            let session = session()

            try await session.signIn(nickname: "robin", password: "secret")

            #expect(session.token?.count == 64)
            #expect(tokens.token == session.token)
            #expect(cache.read("watching") == nil)
            let request = try #require(FakeServer.requests.first)
            #expect(request.url?.absoluteString == "https://example.test/api/v1/auth/login")
            #expect(request.httpMethod == "POST")
            #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        }

        @Test func aWrongPasswordIsSaidInTheServersWords() async {
            tokens.token = nil
            FakeServer.answer = { [body = refusal("not_allowed")] _ in (403, body) }
            let session = session()

            await #expect(throws: APIError(kind: .other, message: "A sentence.")) {
                try await session.signIn(nickname: "robin", password: "wrong")
            }
            #expect(session.token == nil)
        }

        @Test func aScreenLoadsWithTheTokenAndIsKept() async throws {
            let watching = try fixture("watching")
            FakeServer.answer = { _ in (200, watching) }
            let store = ScreenStore<WatchingResponse>("watching", session: session())

            await store.load()

            #expect(store.screen?.hero?.id == "100")
            #expect(store.failure == nil)
            #expect(cache.read("watching")?.data == watching)
            #expect(
                FakeServer.requests.first?.value(forHTTPHeaderField: "Authorization")
                    == "Bearer old-token")
        }

        @Test func eachShowHasItsOwnAddressAndSavedCopy() async throws {
            let show = try fixture("show")
            FakeServer.answer = { _ in (200, show) }
            let store = ScreenStore<ShowResponse>("shows/100", session: session())

            await store.load()

            #expect(store.screen?.id == "100")
            #expect(
                FakeServer.requests.first?.url?.absoluteString
                    == "https://example.test/api/v1/shows/100")
            #expect(cache.read("shows/100")?.data == show)
            #expect(cache.read("shows/200") == nil)
        }

        @Test func theSavedCopyShowsWhileOffline() async throws {
            cache.write(try fixture("watching"), for: "watching")
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            let store = ScreenStore<WatchingResponse>("watching", session: session())

            // Saved a moment ago, so it isn't fetched again; then a pull to refresh.
            await store.loadIfOld()
            #expect(store.screen?.hero?.id == "100")
            #expect(FakeServer.requests.isEmpty)

            await store.load()
            #expect(store.screen?.hero?.id == "100")
            #expect(store.failure == .offline)

            // A failure is retried on the next look, however fresh the copy.
            await store.loadIfOld()
            #expect(FakeServer.requests.count == 2)
        }

        @Test func anOldCopyIsFetchedAgain() async throws {
            let watching = try fixture("watching")
            cache.write(watching, for: "watching")
            FakeServer.answer = { _ in (200, watching) }
            let store = ScreenStore<WatchingResponse>("watching", session: session())

            await store.loadIfOld(now: .now.addingTimeInterval(120))
            #expect(FakeServer.requests.count == 1)
        }

        @Test func anEndedSessionSignsOutAndClearsEverything() async throws {
            cache.write(try fixture("watching"), for: "watching")
            FakeServer.answer = { [body = refusal("signed_out")] _ in (401, body) }
            let session = session()
            let store = ScreenStore<WatchingResponse>("watching", session: session)

            await store.load()

            #expect(session.token == nil)
            #expect(session.notice == "A sentence.")
            #expect(tokens.token == nil)
            #expect(cache.read("watching") == nil)
        }

        /// A host's own error page can be a 401 too. It says nothing about the session.
        @Test func onlyTheAPIsOwnWordEndsASession() async {
            let session = session()
            let store = ScreenStore<WatchingResponse>("watching", session: session)

            FakeServer.answer = { _ in (401, Data("<html>".utf8)) }
            await store.load()
            #expect(session.token == "old-token")
            #expect(store.failure == .unreachable)

            FakeServer.answer = { [body = refusal("updating")] _ in (503, body) }
            await store.load()
            #expect(session.token == "old-token")
            #expect(store.failure?.kind == .updating)
        }

        @Test func anAnswerThatArrivesAfterSigningOutIsDropped() async throws {
            let watching = try fixture("watching")
            let session = session()
            FakeServer.answer = { request in
                if request.httpMethod == "GET" { Thread.sleep(forTimeInterval: 0.3) }
                return (200, watching)
            }
            let store = ScreenStore<WatchingResponse>("watching", session: session)

            let load = Task { await store.load() }
            try await Task.sleep(for: .milliseconds(100))
            session.signOut()
            await load.value

            #expect(store.screen == nil)
            #expect(cache.read("watching") == nil)
            #expect(tokens.token == nil)
        }

        @Test func twoLoadsAtOnceAskOnce() async throws {
            let watching = try fixture("watching")
            FakeServer.answer = { _ in (200, watching) }
            let store = ScreenStore<WatchingResponse>("watching", session: session())

            async let first: Void = store.load()
            async let second: Void = store.load()
            _ = await (first, second)

            #expect(FakeServer.requests.count == 1)
        }
    }
}
