import Foundation
import Testing

@testable import TVTracker

/// Decodes the examples the server's own tests are held to, so a field renamed on
/// one side fails on the other. Read from the repository, so these run on the
/// simulator, not on a phone.
func fixture(_ name: String) throws -> Data {
    let repository = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    return try Data(contentsOf: repository.appending(path: "tests/api-fixtures/\(name).json"))
}

struct ContractTests {
    @Test func watching() throws {
        let screen: WatchingResponse = try APIClient.decode(fixture("watching"))

        let hero = try #require(screen.hero)
        #expect(hero.name == "Harbour Lights")
        #expect(hero.status == .watching)
        #expect(hero.nextEpisode?.runtime == 48)
        #expect(hero.heroUrl?.host() == "image.tmdb.org")
        #expect(abs(hero.progress - 1.0 / 3) < 0.001)

        #expect(screen.continueWatching.map(\.id) == ["200"])
        #expect(screen.upcoming.map(\.day) == ["2026-12-23", "2026-12-24", nil])
        #expect(screen.upcoming[0].rows[0].status == .watchlist)
        #expect(screen.upcoming[2].rows[0].moreCount == 1)

        let movie = try #require(screen.upcomingMovies.first)
        #expect(movie.next.name == "In cinemas")
        #expect(movie.later?.name == "Digital")
        #expect(CalendarDay.short(movie.next.date, now: movie.next.date) == "26 Dec")
    }

    @Test func show() throws {
        let show: ShowResponse = try APIClient.decode(fixture("show"))
        #expect(show.name == "Harbour Lights")
        #expect(show.metaLine == "2024–present · HBO · Drama")
        #expect(show.progress == 0.75)

        let season = try #require(show.season)
        #expect(season.seasonNumber == 2)
        #expect(season.episodes.map(\.watched) == [true, false, false])
        #expect(season.episodes.map(\.aired) == [true, true, false])
        #expect(season.episodes[0].runtime == 48)
        #expect(season.episodes[2].airDate != nil)
        #expect(season.episodes.map(\.rating) == [9, nil, nil])
        #expect(season.episodes[0].stillUrl?.host() == "image.tmdb.org")
        #expect(season.ratingAverage == 9)

        #expect(show.status == .watching)
        #expect(show.statusTargets == [.paused, .stopped])
        #expect(show.seasons.map(\.allWatched) == [true, false, false])
        #expect(show.nextEpisode?.id == "100-s2e2")
        #expect(show.caughtUp == nil)
        #expect(show.canStartOver && show.resetHistory != nil)
        #expect(show.runNumber == 2)
        #expect(show.pastRuns?.first?.episodeCount == 2)
    }

    @Test func whereToWatchAndTrailers() throws {
        let options: WatchOptionsResponse = try APIClient.decode(fixture("show-watch"))
        #expect(options.isShowing(nil) && options.isShowing(options.selected?.code))
        #expect(!options.isShowing("another"))
        #expect(options.selected?.code == "FR")
        #expect(options.selected?.stream.map(\.name) == ["Other"])
        #expect(options.countries.count == 3)
        #expect(options.homeUnavailable == nil)
        #expect(options.elsewhere.first?.services.first?.name == "Streamly")

        let about: ShowAboutResponse = try APIClient.decode(fixture("show-about"))
        #expect(about.trailers.map(\.label) == ["Show", "Season 2"])
        #expect(about.trailers[0].url?.absoluteString == "https://www.youtube.com/watch?v=abc")
        // The player the website uses, which waits for a tap before it exists.
        #expect(about.trailers[0].playerPage.contains("https://www.youtube-nocookie.com/embed/abc?"))
    }

    @Test func movie() throws {
        let movie: MovieResponse = try APIClient.decode(fixture("movie"))
        #expect(movie.title == "Low Tide")
        #expect(movie.status == .watched)
        #expect(movie.statusTargets == [.watchlist, .notInterested])
        #expect(movie.rating == 9)
        #expect(movie.pastWatches?.map(\.rating) == [nil, 7])
        #expect(movie.resetHistory != nil)

        let extras: MovieExtrasResponse = try APIClient.decode(fixture("movie-extras"))
        #expect(extras.details?.directors == ["Ada Moreau"])
        #expect(extras.details?.cast.map(\.character) == ["The Keeper", nil])
        #expect(extras.details?.trailer?.youtubeKey == "abc")
        #expect(extras.watch?.selected?.rent.map(\.name) == ["Rentals"])
    }

    /// One TMDB has nothing about, and that isn't tracked.
    @Test func movieWithNothingKnown() throws {
        let movie: MovieResponse = try APIClient.decode(
            Data(
                #"""
                {"id":"1","title":"New","status":null,"statusTargets":["watchlist","later"],
                 "pastWatches":null,"resetHistory":null}
                """#.utf8))
        #expect(movie.status == nil)
        #expect(movie.statusTargets == [.watchlist, .other])

        let extras: MovieExtrasResponse = try APIClient.decode(
            Data(#"{"details":null,"watch":null}"#.utf8))
        #expect(extras.details == nil && extras.watch == nil)
    }

    /// A show with no episodes yet has no season and no dates.
    @Test func showWithNothingOut() throws {
        let show: ShowResponse = try APIClient.decode(
            Data(
                #"""
                {"id":"1","name":"New","refreshedAt":"2026-12-22T12:00:00.000Z","status":null,
                 "statusTargets":["watchlist"],"airedCount":0,"watchedCount":0,"fullyWatched":false,
                 "pastRuns":null,"canStartOver":false,"resetHistory":null,"nextEpisode":null,
                 "caughtUp":{"icon":"clock","label":"Not out yet","title":"T","detail":"D","countdown":null},
                 "seasons":[],"season":null}
                """#.utf8))
        #expect(show.season == nil)
        #expect(show.status == nil)
        #expect(show.caughtUp?.title == "T")
        #expect(show.progress == 0)
    }

    @Test func episodeWatched() throws {
        let answer: EpisodeWatchedResponse = try APIClient.decode(fixture("episode-watched"))
        #expect(answer.episodeId == "100-s2e1")
        #expect(answer.watched)
        #expect(answer.showId == "100")
        #expect(answer.show?.nextEpisode?.id == "100-s2e2")
    }

    @Test func meAndLoginAndError() throws {
        let me: MeResponse = try APIClient.decode(fixture("me"))
        #expect(me.nickname == "Robin")
        #expect(me.settings.providerIds == [8, 337])

        let options: SettingsOptionsResponse = try APIClient.decode(fixture("settings-options"))
        #expect(options.countries?.map(\.code) == ["BE", "FR"])
        #expect(options.services?.map(\.id) == [8, 11])

        let login: LoginResponse = try APIClient.decode(fixture("login"))
        #expect(login.token.count == 64)

        let error: ErrorResponse = try APIClient.decode(fixture("error"))
        #expect(error.error.code == "signed_out")
    }

    /// The server may add fields and statuses while this build is still installed.
    @Test func toleratesWhatIsNewer() throws {
        var text = String(decoding: try fixture("watching"), as: UTF8.self)
        text = text.replacing("\"status\": \"watching\"", with: "\"status\": \"hibernating\", \"new\": 1")
        let screen: WatchingResponse = try APIClient.decode(Data(text.utf8))
        #expect(screen.hero?.status == .other)
    }
}
