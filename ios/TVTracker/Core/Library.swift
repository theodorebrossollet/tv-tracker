import Foundation

// The Library's sections, in the web's order and words
// (`src/components/library-screen.tsx`).

enum LibraryKind: String, CaseIterable, Identifiable {
    case shows = "Shows"
    case movies = "Movies"

    var id: Self { self }
}

enum LibraryTab: String, CaseIterable, Identifiable {
    case watchlist = "Watchlist"
    case archive = "Archive"

    var id: Self { self }
}

/// A show or a movie, as the Library lists it.
struct LibraryTitle: Identifiable {
    let id: String
    let name: String
    let posterUrl: URL?
    let detail: String?
    /// "★ 8.5" for a show's average, "★ 9" for a movie.
    let rating: String?
    /// Finished, or watched: it gets a tick.
    var isDone = false
}

struct LibrarySection: Identifiable {
    let id: String
    /// Nil for what a watchlist starts with.
    var title: String?
    /// Set aside, or not out yet: drawn quieter.
    var isQuiet = false
    let titles: [LibraryTitle]
}

protocol LibraryResponse: Decodable, Sendable {
    func allSections(_ tab: LibraryTab) -> [LibrarySection]
}

extension LibraryResponse {
    /// Those with something in them.
    func sections(_ tab: LibraryTab) -> [LibrarySection] {
        allSections(tab).filter { !$0.titles.isEmpty }
    }

    func count(_ tab: LibraryTab) -> Int {
        allSections(tab).reduce(0) { $0 + $1.titles.count }
    }
}

extension LibraryShowsResponse: LibraryResponse {
    func allSections(_ tab: LibraryTab) -> [LibrarySection] {
        switch tab {
        case .watchlist:
            [
                LibrarySection(
                    id: "ready",
                    titles: watchlist.ready.map {
                        $0.listed("\($0.airedCount) episode\($0.airedCount == 1 ? "" : "s") available")
                    }),
                LibrarySection(
                    id: "notOutYet", title: "Not out yet", isQuiet: true,
                    titles: watchlist.notOutYet.map { $0.listed("Not aired yet") }),
                LibrarySection(
                    id: "paused", title: "Paused", isQuiet: true,
                    titles: watchlist.paused.map { $0.listed() }),
            ]
        case .archive:
            [
                LibrarySection(
                    id: "caughtUp", title: "Caught up", titles: archive.caughtUp.map { $0.listed() }),
                LibrarySection(
                    id: "finished", title: "Finished",
                    titles: archive.finished.map { $0.listed(isDone: true) }),
                LibrarySection(
                    id: "stopped", title: "Stopped", isQuiet: true,
                    titles: archive.stopped.map { $0.listed() }),
            ]
        }
    }
}

extension LibraryShow {
    /// With how far through it is, unless there is something else to say.
    fileprivate func listed(_ detail: String? = nil, isDone: Bool = false) -> LibraryTitle {
        LibraryTitle(
            id: id, name: name, posterUrl: posterUrl,
            detail: detail ?? "\(watchedCount) / \(airedCount) watched",
            rating: ratingAverage.map { "★ \(Format.average($0))" }, isDone: isDone)
    }
}

extension LibraryMoviesResponse: LibraryResponse {
    func allSections(_ tab: LibraryTab) -> [LibrarySection] {
        switch tab {
        case .watchlist:
            [
                LibrarySection(id: "released", titles: watchlist.released.map { $0.listed() }),
                LibrarySection(
                    id: "notReleasedYet", title: "Not released yet", isQuiet: true,
                    titles: watchlist.notReleasedYet.map { $0.listed() }),
            ]
        case .archive:
            [
                LibrarySection(
                    id: "watched", title: "Watched",
                    titles: archive.watched.map { $0.listed(isDone: true) }),
                LibrarySection(
                    id: "notInterested", title: "Not interested", isQuiet: true,
                    titles: archive.notInterested.map { $0.listed() }),
            ]
        }
    }
}

extension LibraryMovie {
    /// "1995 · 101 min", or the day it was watched.
    fileprivate func listed(isDone: Bool = false) -> LibraryTitle {
        let watched = isDone ? watchedAt.map { "Watched \(Format.day($0))" } : nil
        let facts = [
            releaseDate.map(CalendarDay.year), runtime.flatMap { $0 > 0 ? "\($0) min" : nil },
        ].compactMap { $0 }
        return LibraryTitle(
            id: id, name: title, posterUrl: posterUrl,
            detail: watched ?? (facts.isEmpty ? nil : facts.joined(separator: " · ")),
            rating: rating.map { "★ \($0)" }, isDone: isDone)
    }
}
