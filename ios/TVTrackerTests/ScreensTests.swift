import Foundation
import Testing

@testable import TVTracker

private func show(
    _ id: String, status: String = "watching", aired: Int = 4, watched: Int = 1, next: String? = "n"
) throws -> WatchingShow {
    let nextEpisode =
        next.map { #"{"id":"\#($0)","seasonNumber":1,"episodeNumber":2}"# } ?? "null"
    return try APIClient.decode(
        Data(
            #"""
            {"id":"\#(id)","name":"\#(id)","status":"\#(status)","airedCount":\#(aired),
             "watchedCount":\#(watched),"nextEpisode":\#(nextEpisode)}
            """#.utf8))
}

private func screen(_ shows: [WatchingShow]) -> WatchingResponse {
    WatchingResponse(
        hero: shows.first, continueWatching: Array(shows.dropFirst()), upcoming: [],
        upcomingMovies: [])
}

struct SettleTests {
    private func settled(
        _ shows: [WatchingShow], _ id: String, watched: Bool = true, _ show: WatchingShow?
    ) -> [String?] {
        var screen = screen(shows)
        screen.settle(
            EpisodeWatchedResponse(episodeId: "e", watched: watched, showId: id, show: show))
        return [screen.hero?.id] + screen.continueWatching.map(\.id)
    }

    @Test func aWatchedShowComesToTheFrontWithItsNextEpisode() throws {
        let shows = [try show("a"), try show("b"), try show("c")]
        #expect(settled(shows, "c", try show("c", watched: 2)) == ["c", "a", "b"])

        var screen = screen(shows)
        screen.settle(
            EpisodeWatchedResponse(
                episodeId: "e", watched: true, showId: "a", show: try show("a", next: "later")))
        #expect(screen.hero?.nextEpisode?.id == "later")
    }

    @Test func aShowWithNothingLeftLeaves() throws {
        let shows = [try show("a"), try show("b")]
        #expect(settled(shows, "a", try show("a", watched: 4, next: nil)) == ["b"])
        #expect(settled([shows[0]], "a", try show("a", watched: 4, next: nil)) == [nil])
    }

    @Test func aShowNotBeingWatchedLeaves() throws {
        let shows = [try show("a"), try show("b")]
        let back = try show("b", status: "watchlist", watched: 0)
        #expect(settled(shows, "b", watched: false, back) == ["a"])
        #expect(settled(shows, "b", watched: false, nil) == ["a"])
    }

    @Test func unmarkingKeepsTheOrderAndBringsAShowBack() throws {
        let shows = [try show("a"), try show("b"), try show("c")]
        #expect(settled(shows, "b", watched: false, try show("b")) == ["a", "b", "c"])
        #expect(settled(shows, "d", watched: false, try show("d")) == ["d", "a", "b", "c"])
    }

    /// One with nothing out yet stays in the list, but can't be what to watch next.
    @Test func theHeroHasAnEpisode() throws {
        let waiting = try show("a", aired: 0, watched: 0, next: nil)
        #expect(settled([try show("b"), waiting], "b", nil) == [nil, "a"])
        #expect(settled([waiting], "c", try show("c")) == ["c", "a"])
    }
}

extension ServerTests {
    @MainActor
    struct ScreensTests {
        private let cache = ScreenCache(
            folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        private let session: Session
        private let screens: Screens

        init() {
            FakeServer.requests = []
            session = fakeSession(tokens: MemoryTokens("old-token"), cache: cache)
            screens = Screens(session: session)
        }

        /// Reads give the fixtures; `write` answers a change.
        private func serve(_ write: @escaping () throws -> (Int, Data)) throws {
            let watching = try fixture("watching")
            let show = try fixture("show")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write() }
                return (200, request.url!.path().hasSuffix("/watching") ? watching : show)
            }
        }

        private var sent: [String] {
            FakeServer.requests.map { "\($0.httpMethod!) \($0.url!.path())" }
        }

        /// The episode the show's fixture has out and unwatched.
        private func episode() throws -> ShowEpisode {
            try #require(screens.show("100").screen?.season?.episodes[1])
        }

        private func answer(watched: Bool) -> Data {
            Data(#"{"episodeId":"100-s2e2","watched":\#(watched),"showId":"100","show":null}"#.utf8)
        }

        @Test func markingIsSentThenReadBack() async throws {
            try serve { (200, answer(watched: true)) }
            await screens.show("100").load()
            FakeServer.requests = []

            await screens.mark("100-s2e2", watched: true)

            #expect(sent.first == "PUT /api/v1/episodes/100-s2e2/watched")
            #expect(sent.dropFirst().sorted() == ["GET /api/v1/shows/100", "GET /api/v1/watching"])
            #expect(
                FakeServer.requests[0].value(forHTTPHeaderField: "Authorization")
                    == "Bearer old-token")
            #expect(screens.marking.isEmpty)
            #expect(screens.refusal == nil)
            #expect(screens.undoable == nil)
        }

        @Test func itShowsAtOnceAndASecondTapIsIgnored() async throws {
            try serve {
                Thread.sleep(forTimeInterval: 0.3)
                return (200, answer(watched: true))
            }
            await screens.show("100").load()
            #expect(!screens.isWatched(try episode()))

            let first = Task { await screens.mark("100-s2e2", watched: true) }
            try await Task.sleep(for: .milliseconds(100))
            #expect(screens.isWatched(try episode()))
            await screens.mark("100-s2e2", watched: false)
            await first.value

            #expect(sent.filter { !$0.hasPrefix("GET") }.count == 1)
        }

        @Test func aFailureUndoesItselfAndSaysWhy() async throws {
            try serve { throw URLError(.notConnectedToInternet) }
            await screens.show("100").load()

            await screens.mark("100-s2e2", watched: true, canUndo: true)

            #expect(!screens.isWatched(try episode()))
            #expect(screens.refusal == APIError.offline.message)
            #expect(screens.undoable == nil)
            // It may have been saved with only the answer lost, so look again.
            #expect(sent.last != nil && sent.suffix(2).allSatisfy { $0.hasPrefix("GET") })
        }

        @Test func anEndedSessionIsNotARefusal() async throws {
            try serve { (401, Data(#"{"error":{"code":"signed_out","message":"Over."}}"#.utf8)) }

            await screens.mark("100-s2e2", watched: true)

            #expect(session.token == nil)
            #expect(session.notice == "Over.")
            #expect(screens.refusal == nil)
            #expect(sent.count == 1)
        }

        @Test func aSwipeCanBeUndone() async throws {
            try serve { (200, answer(watched: true)) }
            await screens.mark("100-s2e2", watched: true, canUndo: true)
            #expect(screens.undoable == "100-s2e2")
            screens.forgetUndo("another")
            #expect(screens.undoable == "100-s2e2")

            await screens.mark("100-s2e2", watched: false)
            #expect(sent.contains("DELETE /api/v1/episodes/100-s2e2/watched"))
            #expect(screens.undoable == nil)
        }

        /// The copy saved before the change must not pass for a fresh one.
        @Test func aShowNotOpenedYetIsFetchedWhenItIs() async throws {
            cache.write(try fixture("show"), for: "shows/100")
            try serve { (200, answer(watched: true)) }
            await screens.mark("100-s2e2", watched: true)
            FakeServer.requests = []

            await screens.show("100").loadIfOld()
            #expect(sent == ["GET /api/v1/shows/100"])
        }

        @Test func anAnswerAskedForBeforeAChangeIsDropped() async throws {
            let old = try fixture("watching")
            let new = Data(#"{"continueWatching":[],"upcoming":[],"upcomingMovies":[]}"#.utf8)
            FakeServer.answer = { _ in
                guard FakeServer.requests.count == 1 else { return (200, new) }
                Thread.sleep(forTimeInterval: 0.3)
                return (200, old)
            }

            let load = Task { await screens.watching.load() }
            try await Task.sleep(for: .milliseconds(100))
            screens.watching.update { _ in }
            await load.value

            #expect(sent.count == 2)
            #expect(screens.watching.screen?.hero == nil)
            #expect(screens.watching.screen != nil)
        }
    }
}
