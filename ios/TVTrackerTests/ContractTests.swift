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
