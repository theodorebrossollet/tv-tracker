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
            #expect(!screens.isWatched(try episode(), of: "100"))

            let first = Task { await screens.mark("100-s2e2", watched: true) }
            try await Task.sleep(for: .milliseconds(100))
            #expect(screens.isWatched(try episode(), of: "100"))
            await screens.mark("100-s2e2", watched: false)
            await first.value

            #expect(sent.filter { !$0.hasPrefix("GET") }.count == 1)
        }

        @Test func aFailureUndoesItselfAndSaysWhy() async throws {
            try serve { throw URLError(.notConnectedToInternet) }
            await screens.show("100").load()

            await screens.mark("100-s2e2", watched: true, canUndo: true)

            #expect(!screens.isWatched(try episode(), of: "100"))
            #expect(screens.refusal == Refusal(message: APIError.offline.message))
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

        @Test func aFailureFromBeforeAChangeIsTriedAgain() async throws {
            let show = try page(season: 1)
            FakeServer.answer = { _ in
                guard FakeServer.requests.count == 1 else { return (200, show) }
                Thread.sleep(forTimeInterval: 0.3)
                throw URLError(.timedOut)
            }
            let store = screens.show("100")
            let load = Task { await store.load() }
            try await Task.sleep(for: .milliseconds(100))
            await store.ask(for: .season(1))
            await load.value

            #expect(asked == ["GET shows/100", "GET shows/100?season=1"])
            #expect(store.failure == nil)
            #expect(store.screen?.season?.seasonNumber == 1)
        }

        // MARK: Changes from a show's page

        /// The fixture's show as another season, with another status.
        private func page(season: Int = 2, status: String = "paused") throws -> Data {
            var show = try #require(
                try JSONSerialization.jsonObject(with: fixture("show")) as? [String: Any])
            var shown = try #require(show["season"] as? [String: Any])
            shown["seasonNumber"] = season
            show["season"] = shown
            show["status"] = status
            return try JSONSerialization.data(withJSONObject: show)
        }

        private var asked: [String] {
            FakeServer.requests.map { request in
                "\(request.httpMethod!) \(request.url!.absoluteString.split(separator: "/v1/")[1])"
            }
        }

        @Test func everyChangeHasItsRequest() throws {
            func line(_ change: ShowChange) -> String {
                let request = change.request(showId: "100")
                let body = request.body.map { String(decoding: $0, as: UTF8.self) }
                return [request.method, request.path, body].compactMap { $0 }.joined(separator: " ")
            }
            #expect(line(.status(.paused)) == #"PUT shows/100/status {"status":"paused"}"#)
            #expect(line(.untrack) == "DELETE shows/100/status")
            #expect(line(.startOver) == "POST shows/100/start-over")
            #expect(line(.season(3, watched: true)) == "PUT shows/100/seasons/3/watched")
            #expect(line(.season(3, watched: false)) == "DELETE shows/100/seasons/3/watched")
            #expect(line(.rating(episodeId: "e", 9)) == #"PUT episodes/e/rating {"rating":9}"#)
            #expect(line(.rating(episodeId: "e", nil)) == "DELETE episodes/e/rating")
        }

        @Test func aChangeStaysOnTheSeasonAndShowsItsAnswer() async throws {
            let paused = try page()
            try serve { (200, paused) }
            let store = screens.show("100")
            await store.load()
            FakeServer.requests = []

            #expect(await screens.change("100", .status(.paused)))
            await screens.watching.load()

            #expect(asked.first == "PUT shows/100/status?season=2")
            #expect(asked.contains("GET watching"))
            #expect(!asked.contains { $0.hasPrefix("GET shows") })
            #expect(store.screen?.status == .paused)
            #expect(screens.changing.isEmpty)
        }

        /// The copy on disk predates the change, and the answer isn't kept there.
        @Test func aChangeMakesTheSavedCopyOld() async throws {
            let paused = try page()
            try serve { (200, paused) }
            await screens.show("100").load()
            _ = await screens.change("100", .status(.paused))
            await screens.watching.load()

            let later = Screens(session: session)
            FakeServer.requests = []
            await later.show("100").loadIfOld()
            #expect(asked == ["GET shows/100"])
        }

        @Test func startingOverGoesBackToTheStart() async throws {
            let first = try page(season: 1)
            try serve { (200, first) }
            await screens.show("100").ask(for: .season(2))
            FakeServer.requests = []

            _ = await screens.change("100", .startOver)

            #expect(asked.first == "POST shows/100/start-over")
            #expect(screens.show("100").screen?.season?.seasonNumber == 1)
        }

        @Test func aChangeShowsAtOnceAndASecondIsIgnored() async throws {
            let show = try fixture("show")
            try serve {
                Thread.sleep(forTimeInterval: 0.3)
                return (200, show)
            }
            await screens.show("100").load()
            let episodes = try #require(screens.show("100").screen?.season?.episodes)
            #expect(screens.rating(episodes[0], of: "100") == 9)

            let marking = Task { await screens.change("100", .season(2, watched: true)) }
            try await Task.sleep(for: .milliseconds(100))
            // Only what is out.
            #expect(episodes.map { screens.isWatched($0, of: "100") } == [true, true, false])
            #expect(await screens.change("100", .untrack) == false)
            #expect(await marking.value)
            #expect(sent.filter { !$0.hasPrefix("GET") }.count == 1)

            let clearing = Task {
                await screens.change("100", .rating(episodeId: episodes[0].id, nil))
            }
            try await Task.sleep(for: .milliseconds(100))
            #expect(screens.rating(episodes[0], of: "100") == nil)
            _ = await clearing.value
        }

        @Test func aRefusedChangeSaysWhyAndLooksAgain() async throws {
            try serve { (403, Data(#"{"error":{"code":"not_allowed","message":"No."}}"#.utf8)) }
            await screens.show("100").load()
            FakeServer.requests = []

            #expect(await screens.change("100", .status(.paused)) == false)
            await screens.show("100").load()

            #expect(screens.refusal == Refusal(message: "No."))
            #expect(screens.show("100").screen?.status == .watching)
            #expect(asked.contains("GET shows/100?season=2"))
        }

        /// The answer was written before an episode was marked, so it isn't shown.
        @Test func anAnswerOlderThanAMarkIsAskedForAgain() async throws {
            let paused = try page()
            try serve {
                Thread.sleep(forTimeInterval: 0.3)
                return (200, paused)
            }
            let store = screens.show("100")
            await store.load()

            let change = Task { await screens.change("100", .status(.paused)) }
            try await Task.sleep(for: .milliseconds(100))
            store.update { _ in }
            _ = await change.value

            #expect(store.screen?.status == .watching)
        }

        @Test func anotherSeasonIsAskedForAndNotKept() async throws {
            let first = try page(season: 1)
            let show = try fixture("show")
            FakeServer.answer = { (200, $0.url!.query() == nil ? show : first) }
            let store = screens.show("100")
            await store.load()

            await store.ask(for: .season(1))
            #expect(asked.last == "GET shows/100?season=1")
            #expect(store.screen?.season?.seasonNumber == 1)
            let kept: ShowResponse = try APIClient.decode(try #require(cache.read("shows/100")).data)
            #expect(kept.season?.seasonNumber == 2)

            // The next visit starts at the season being watched again.
            store.forgetQuery()
            await store.loadIfOld()
            #expect(asked.last == "GET shows/100")
        }

        @Test func aFailedRefreshStillLoadsThePage() async throws {
            try serve { (502, Data(#"{"error":{"code":"upstream","message":"TMDB."}}"#.utf8)) }

            await screens.refresh("100")

            #expect(asked == ["POST shows/100/refresh", "GET shows/100"])
            #expect(screens.show("100").screen != nil)
            #expect(screens.refusal == Refusal(title: "Couldn't refresh", message: "TMDB."))
        }

        /// The screen already says there is no connection.
        @Test func refreshingOfflineIsNotARefusal() async throws {
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            await screens.refresh("100")
            #expect(screens.show("100").failure == .offline)
            #expect(screens.refusal == nil)
        }

        // MARK: Changes from a movie's page

        private func movie(_ status: String, rating: Int? = nil) throws -> Data {
            var movie = try #require(
                try JSONSerialization.jsonObject(with: fixture("movie")) as? [String: Any])
            movie["status"] = status
            movie["rating"] = rating ?? NSNull()
            return try JSONSerialization.data(withJSONObject: movie)
        }

        private func serveMovie(_ write: @escaping () throws -> (Int, Data)) throws {
            let movie = try fixture("movie")
            let watching = try fixture("watching")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write() }
                return (200, request.url!.path().hasSuffix("/watching") ? watching : movie)
            }
        }

        @Test func everyMovieChangeHasItsRequest() throws {
            func line(_ change: MovieChange) -> String {
                let request = change.request(movieId: "603")
                let body = request.body.map { String(decoding: $0, as: UTF8.self) }
                return [request.method, request.path, body].compactMap { $0 }.joined(separator: " ")
            }
            #expect(
                line(.status(.notInterested)) == #"PUT movies/603/status {"status":"not_interested"}"#)
            #expect(line(.untrack) == "DELETE movies/603/status")
            #expect(line(.rating(9)) == #"PUT movies/603/rating {"rating":9}"#)
            #expect(line(.rating(nil)) == "DELETE movies/603/rating")
            #expect(line(.watchAgain) == "POST movies/603/watch-again")
        }

        @Test func aMovieChangeShowsItsAnswerAndUpdatesWatching() async throws {
            let listed = try movie("watchlist")
            try serveMovie { (200, listed) }
            let store = screens.movie("603")
            await store.load()
            FakeServer.requests = []

            #expect(await screens.changeMovie("603", .status(.watchlist)))
            await screens.watching.load()

            #expect(asked.first == "PUT movies/603/status")
            #expect(asked.contains("GET watching"))
            #expect(!asked.contains("GET movies/603"))
            #expect(store.screen?.status == .watchlist)
            #expect(screens.changingMovies.isEmpty)
        }

        /// "Watch again" sent twice would log two watches.
        @Test func aSecondMovieChangeIsIgnoredWhileOneIsOnItsWay() async throws {
            let again = try movie("watched")
            try serveMovie {
                Thread.sleep(forTimeInterval: 0.3)
                return (200, again)
            }
            let first = Task { await screens.changeMovie("603", .watchAgain) }
            try await Task.sleep(for: .milliseconds(100))
            #expect(screens.changingMovies["603"] == .watchAgain)
            // A show with the same number is another title.
            #expect(screens.changing.isEmpty)
            #expect(await screens.changeMovie("603", .watchAgain) == false)
            #expect(await first.value)
            #expect(sent.filter { $0.hasPrefix("POST") }.count == 1)
        }

        @Test func aRefusedMovieChangeSaysWhyAndLooksAgain() async throws {
            try serveMovie { throw URLError(.notConnectedToInternet) }
            await screens.movie("603").load()
            FakeServer.requests = []

            #expect(await screens.changeMovie("603", .rating(4)) == false)
            await screens.movie("603").load()

            #expect(screens.refusal == Refusal(message: APIError.offline.message))
            #expect(screens.movie("603").screen?.rating == 9)
            #expect(screens.changingMovies.isEmpty)
            #expect(asked.contains("GET movies/603"))
        }

        @Test func aMovieChangeShowsAtOnce() throws {
            let movie: MovieResponse = try APIClient.decode(fixture("movie"))
            #expect(movie.with(nil).rating == 9)
            #expect(movie.with(.watchAgain).rating == 9)
            #expect(movie.with(.rating(4)).rating == 4)
            #expect(movie.with(.rating(nil)).rating == nil)

            let listed = movie.with(.status(.watchlist))
            #expect(listed.status == .watchlist)
            // They go with the watch.
            #expect(listed.watchedAt == nil && listed.rating == nil)
            #expect(listed.with(.status(.watched)).watchedAt != nil)

            let gone = movie.with(.untrack)
            #expect(gone.status == nil && gone.watchedAt == nil && gone.rating == nil)
        }

        // MARK: The Library

        private func serveLibrary() throws {
            let shows = try fixture("library-shows")
            let movies = try fixture("library-movies")
            let show = try fixture("show")
            let movie = try fixture("movie")
            let watching = try fixture("watching")
            let marked = answer(watched: true)
            FakeServer.answer = { request in
                let url = request.url!.absoluteString
                if url.hasSuffix("?type=shows") { return (200, shows) }
                if url.hasSuffix("?type=movies") { return (200, movies) }
                if url.contains("/episodes/") { return (200, marked) }
                if url.contains("/movies/") { return (200, movie) }
                return (200, url.hasSuffix("/watching") ? watching : show)
            }
        }

        /// Waits for a change to ask for that half again. Loading it here would ask
        /// whether or not the change does.
        private func library(_ type: String) async {
            for _ in 0..<100 where !asked.contains("GET library?type=\(type)") {
                try? await Task.sleep(for: .milliseconds(10))
            }
        }

        /// They share an address, so each needs a saved copy of its own.
        @Test func eachHalfKeepsItsOwnCopy() async throws {
            try serveLibrary()
            await screens.libraryShows.load()
            await screens.libraryMovies.load()
            #expect(asked == ["GET library?type=shows", "GET library?type=movies"])

            let later = Screens(session: session)
            FakeServer.requests = []
            await later.libraryShows.loadIfOld()
            await later.libraryMovies.loadIfOld()
            #expect(later.libraryShows.screen?.watchlist.ready.first?.id == "300")
            #expect(later.libraryMovies.screen?.watchlist.released.first?.id == "11")
            #expect(asked.isEmpty)
        }

        @Test func aChangeUpdatesItsHalfOfAnOpenedLibrary() async throws {
            try serveLibrary()
            await screens.libraryShows.load()
            await screens.libraryMovies.load()

            FakeServer.requests = []
            _ = await screens.change("100", .status(.stopped))
            await library("shows")
            #expect(asked.contains("GET library?type=shows"))
            #expect(!asked.contains("GET library?type=movies"))

            FakeServer.requests = []
            _ = await screens.changeMovie("603", .status(.watchlist))
            await library("movies")
            #expect(asked.contains("GET library?type=movies"))
            #expect(!asked.contains("GET library?type=shows"))
        }

        @Test func markingUpdatesAnOpenedLibrary() async throws {
            try serveLibrary()
            await screens.libraryShows.load()
            FakeServer.requests = []

            await screens.mark("100-s2e2", watched: true)
            await library("shows")
            #expect(asked.contains("GET library?type=shows"))
        }

        @Test func aLibraryNotOpenedYetIsFetchedWhenItIs() async throws {
            try serveLibrary()
            await screens.libraryShows.load()

            let later = Screens(session: session)
            FakeServer.requests = []
            _ = await later.change("100", .status(.stopped))
            await later.watching.load()
            #expect(!asked.contains { $0.hasPrefix("GET library") })

            await later.libraryShows.loadIfOld()
            #expect(asked.last == "GET library?type=shows")
        }

        @Test func unmarkingTakesTheRatingAndTheSeasonsCount() throws {
            var show: ShowResponse = try APIClient.decode(fixture("show"))
            show.settle(
                EpisodeWatchedResponse(
                    episodeId: "100-s2e1", watched: false, showId: "100", show: nil))
            #expect(show.season?.episodes[0].rating == nil)
            #expect(show.seasons.map(\.watchedCount) == [2, 0, 0])
        }
    }
}
