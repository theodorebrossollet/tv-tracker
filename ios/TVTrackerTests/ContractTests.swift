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
    }

    /// A show with no episodes yet has no season and no dates.
    @Test func showWithNothingOut() throws {
        let show: ShowResponse = try APIClient.decode(
            Data(#"{"id":"1","name":"New","airedCount":0,"watchedCount":0,"season":null}"#.utf8))
        #expect(show.season == nil)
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
