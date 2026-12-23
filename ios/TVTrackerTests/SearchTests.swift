import Foundation
import Testing

@testable import TVTracker

extension ServerTests {
    @MainActor
    struct SearchTests {
        private let screens: Screens
        private var search: TitleSearch { screens.search }

        init() {
            FakeServer.requests = []
            screens = Screens(
                session: fakeSession(
                    tokens: MemoryTokens("old-token"),
                    cache: ScreenCache(
                        folder: FileManager.default.temporaryDirectory
                            .appending(path: UUID().uuidString))))
        }

        private var asked: [String] {
            FakeServer.requests.map { request in
                "\(request.httpMethod!) \(request.url!.absoluteString.split(separator: "/v1/")[1])"
            }
        }

        private var searches: [String] { asked.filter { $0.hasPrefix("GET search") } }

        /// Waits for something a change does after it has returned.
        private func until(_ done: () -> Bool) async {
            for _ in 0..<100 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        }

        /// A page as the server sends it after a change.
        private func page(_ name: String, status: String?) throws -> Data {
            var page = try #require(
                try JSONSerialization.jsonObject(with: fixture(name)) as? [String: Any])
            page["status"] = status ?? NSNull()
            return try JSONSerialization.data(withJSONObject: page)
        }

        /// The fixture has a show and a movie with the same number, both tracked,
        /// and movie 9, which isn't.
        private func serve(_ write: @escaping (URLRequest) throws -> (Int, Data) = { _ in (500, Data()) })
            throws
        {
            let results = try fixture("search")
            let watching = try fixture("watching")
            let show = try fixture("show")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write(request) }
                let path = request.url!.path()
                if path.hasSuffix("/search") { return (200, results) }
                return (200, path.hasSuffix("/watching") ? watching : show)
            }
        }

        private func result(_ kind: TitleKind, _ id: String) throws -> SearchResult {
            try #require(search.results?.first { $0.kind == kind && $0.id == id })
        }

        @Test func itAsksForWhatIsTypedAndPicked() async throws {
            try serve()
            search.text = "  tide & sea "
            await search.askSoon()
            search.filter = .shows
            await search.askSoon()
            search.filter = .movies
            await search.askSoon()

            #expect(
                asked == [
                    "GET search?q=tide%20%26%20sea", "GET search?q=tide%20%26%20sea&kind=show",
                    "GET search?q=tide%20%26%20sea&kind=movie",
                ])
            #expect(search.results?.map(\.detail) == ["Show · 2021", "Movie · 2019", "Movie"])
            #expect(search.results?.map(\.status) == ["watching", "watched", nil])
        }

        @Test func nothingTypedAsksNothing() async throws {
            try serve()
            search.text = "   "
            await search.askSoon()
            await search.ask()
            #expect(search.question == nil && search.results == nil)
            #expect(asked.isEmpty)
        }

        @Test func anAnswerIsNotAskedForTwice() async throws {
            try serve()
            search.text = "tide"
            await search.askSoon()
            search.text = "tide "
            await search.askSoon()
            #expect(asked.count == 1)
        }

        /// The view cancels the task when another letter is typed.
        @Test func typingOnAsksOnlyOnce() async throws {
            try serve()
            search.text = "ti"
            let first = Task { await search.askSoon() }
            try await Task.sleep(for: .milliseconds(50))
            first.cancel()
            search.text = "tide"
            await search.askSoon()
            await first.value
            #expect(asked == ["GET search?q=tide"])
        }

        @Test func aSlowAnswerIsNotShownForWhatWasTypedSince() async throws {
            let results = try fixture("search")
            FakeServer.answer = { request in
                if request.url!.query() == "q=old" { Thread.sleep(forTimeInterval: 0.3) }
                return (200, request.url!.query() == "q=old" ? results : Data(#"{"results":[]}"#.utf8))
            }
            search.text = "new"
            await search.ask()
            search.text = "old"
            #expect(search.results == nil)
            let old = Task { await search.ask() }
            try await Task.sleep(for: .milliseconds(50))
            search.text = "new"
            await old.value
            #expect(asked.count == 2)
            #expect(search.results?.isEmpty == true)
        }

        @Test func aFailureIsForWhatWasTyped() async throws {
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            search.text = "tide"
            await search.askSoon()
            #expect(search.failure == .offline)
            search.text = "tides"
            #expect(search.failure == nil)

            try serve()
            search.text = "tide"
            await search.askSoon()
            #expect(search.failure == nil && search.results != nil)
        }

        /// The server may one day find something else, which this build can't open.
        @Test func aKindItDoesntKnowIsLeftOut() async throws {
            FakeServer.answer = { _ in
                (200, Data(#"{"results":[{"kind":"person","id":"1","title":"Ada"}]}"#.utf8))
            }
            search.text = "ada"
            await search.ask()
            #expect(search.results?.isEmpty == true)
        }

        @Test func addingShowsAtOnceAndCanBeTakenBack() async throws {
            let listed = try page("movie", status: "watchlist")
            let gone = try page("movie", status: nil)
            try serve { request in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, request.httpMethod == "PUT" ? listed : gone)
            }
            search.text = "tide"
            await search.ask()
            let movie = try result(.movie, "9")
            #expect(search.canToggle(movie, status: nil))

            let adding = Task { await screens.setWatchlist(movie, true) }
            try await Task.sleep(for: .milliseconds(50))
            #expect(screens.status(of: movie) == "watchlist")
            #expect(screens.isChanging(movie))
            await adding.value

            #expect(asked.contains("PUT movies/9/status"))
            let added = try result(.movie, "9")
            #expect(added.status == "watchlist")
            #expect(!screens.isChanging(added))
            #expect(search.canToggle(added, status: added.status))

            await screens.setWatchlist(added, false)
            #expect(asked.contains("DELETE movies/9/status"))
            #expect(try result(.movie, "9").status == nil)
        }

        /// The show and the movie share a number.
        @Test func onlyTheTitleChangedChanges() async throws {
            let stopped = try page("show", status: "stopped")
            try serve { _ in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, stopped)
            }
            search.text = "tide"
            await search.ask()
            let show = try result(.show, "603")
            let movie = try result(.movie, "603")

            let change = Task { await screens.change("603", .status(.stopped)) }
            try await Task.sleep(for: .milliseconds(50))
            #expect(screens.status(of: show) == "stopped")
            #expect(screens.status(of: movie) == "watched")
            #expect(!screens.isChanging(movie))
            _ = await change.value

            #expect(try result(.show, "603").status == "stopped")
            #expect(try result(.movie, "603").status == "watched")
            #expect(searches.count == 1)
        }

        @Test func markingAnEpisodeShowsInTheResults() async throws {
            try serve { _ in
                (200, Data(#"{"episodeId":"e","watched":false,"showId":"603","show":null}"#.utf8))
            }
            search.text = "tide"
            await search.ask()
            await screens.mark("e", watched: false)
            #expect(try result(.show, "603").status == nil)
        }

        /// A tap could delete the day it was watched, and its rating.
        @Test func aTitleTrackedAlreadyHasNoButton() async throws {
            try serve()
            search.text = "tide"
            await search.ask()
            let movie = try result(.movie, "603")
            #expect(!search.canToggle(movie, status: "watchlist"))

            search.offerWayBack(movie)
            #expect(search.canToggle(movie, status: "watchlist"))
            // Watched since it was added.
            #expect(!search.canToggle(movie, status: "watched"))
            // The show with its number wasn't added from here.
            #expect(!search.canToggle(try result(.show, "603"), status: "watchlist"))
        }

        /// It may have been saved, so look again. Its page was never opened, and
        /// opening it would have the server fetch it from TMDB.
        @Test func aFailedAddSaysWhyAndSearchesAgain() async throws {
            try serve { _ in throw URLError(.networkConnectionLost) }
            search.text = "tide"
            await search.ask()
            await screens.setWatchlist(try result(.movie, "9"), true)
            await until { searches.count == 2 }

            #expect(screens.refusal == Refusal(message: APIError.offline.message))
            #expect(searches.count == 2)
            #expect(!asked.contains("GET movies/9"))
            #expect(try result(.movie, "9").status == nil)
        }

        /// The answer was read before the title was added.
        @Test func anAnswerOlderThanAChangeIsAskedForAgain() async throws {
            let results = try fixture("search")
            FakeServer.answer = { _ in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, results)
            }
            search.text = "tide"
            let asking = Task { await search.ask() }
            try await Task.sleep(for: .milliseconds(50))
            search.settle(.movie, "9", status: "watchlist")
            await asking.value
            #expect(searches.count == 2)
        }

        @Test func itRemembersTheLastSixSearches() {
            for text in ["a", "b", "c", "d", "e", "f", "g", " C "] {
                search.text = text
                search.remember()
            }
            #expect(search.recent == ["C", "g", "f", "e", "d", "b"])
            search.text = " "
            search.remember()
            #expect(search.recent.count == 6)
        }

        @Test func everyStatusHasItsWords() {
            #expect(SearchResult.label("not_interested") == "Not interested")
            #expect(SearchResult.label("watched") == "Watched")
            #expect(SearchResult.label("hibernating") == "Tracked")
        }
    }
}
