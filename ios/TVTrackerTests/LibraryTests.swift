import Foundation
import Testing

@testable import TVTracker

struct LibraryTests {
    private func lines(_ library: some LibraryResponse, _ tab: LibraryTab) -> [String] {
        library.sections(tab).map { section in
            let titles = section.titles.map { title in
                [title.isDone ? "✓" : nil, title.name, title.detail, title.rating]
                    .compactMap { $0 }.joined(separator: " | ")
            }
            return "\(section.title ?? "-")\(section.isQuiet ? " (quiet)" : ""): "
                + titles.joined(separator: "; ")
        }
    }

    @Test func shows() throws {
        let library: LibraryShowsResponse = try APIClient.decode(fixture("library-shows"))
        #expect(
            lines(library, .watchlist) == [
                "-: Paper Garden | 2 episodes available",
                "Not out yet (quiet): Someday | Not aired yet",
                "Paused (quiet): Slow Train | 1 / 2 watched",
            ])
        #expect(
            lines(library, .archive) == [
                "Caught up: Up to Date | 1 / 1 watched",
                "Finished: ✓ | All Over | 2 / 2 watched | ★ 8.5",
                "Stopped (quiet): Not for Me | 1 / 2 watched",
            ])
        #expect(library.count(.watchlist) == 3)
        #expect(library.watchlist.ready[0].posterUrl?.host() == "image.tmdb.org")
    }

    @Test func movies() throws {
        let library: LibraryMoviesResponse = try APIClient.decode(fixture("library-movies"))
        let seen = try #require(library.archive.watched[0].watchedAt)
        #expect(
            lines(library, .watchlist) == [
                "-: Out Now | 2026 · 101 min",
                "Not released yet (quiet): Coming Soon | 2026 · 101 min",
            ])
        #expect(
            lines(library, .archive) == [
                "Watched: ✓ | Seen It | Watched \(Format.day(seen)) | ★ 9",
                "Not interested (quiet): No Thanks | 101 min",
            ])
        #expect(library.count(.archive) == 2)
    }

    @Test func whatIsMissingIsLeftOut() throws {
        let library: LibraryMoviesResponse = try APIClient.decode(
            Data(
                #"""
                {"watchlist":{"released":[],"notReleasedYet":[{"id":"1","title":"New","runtime":0}]},
                 "archive":{"watched":[{"id":"2","title":"Old","releaseDate":"1995-01-01T05:00:00.000Z"}],
                  "notInterested":[]}}
                """#.utf8))
        #expect(lines(library, .watchlist) == ["Not released yet (quiet): New"])
        #expect(lines(library, .archive) == ["Watched: ✓ | Old | 1995"])
    }

    @Test func oneEpisodeIsNotEpisodes() throws {
        let library: LibraryShowsResponse = try APIClient.decode(
            Data(
                #"""
                {"watchlist":{"ready":[{"id":"1","name":"A","airedCount":1,"watchedCount":0}],
                 "notOutYet":[],"paused":[]},"archive":{"caughtUp":[],"finished":[],"stopped":[]}}
                """#.utf8))
        #expect(lines(library, .watchlist) == ["-: A | 1 episode available"])
        #expect(library.sections(.archive).isEmpty)
    }

    /// Midnight US Eastern on the first of January is still that year in UTC, and
    /// stays so on a phone west of there.
    @Test func aYearIsTheReleaseDates() throws {
        let date = try Date("2027-01-01T05:00:00.000Z", strategy: .iso8601WithMilliseconds)
        #expect(CalendarDay.year(date) == "2027")
    }
}
