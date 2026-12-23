import Foundation

// The API's responses, as `src/lib/api/types.ts` promises them. The tests decode
// `tests/api-fixtures/*.json`, which the server's own tests check it against.
//
// Dates come in two kinds. An air or release date is a calendar date: format it
// with `CalendarDay`, never in the phone's time zone. A moment is ordinary.

struct LoginResponse: Decodable, Sendable {
    let token: String
}

struct ErrorResponse: Decodable, Sendable {
    struct Detail: Decodable, Sendable {
        let code: String
        /// A sentence safe to show.
        let message: String
    }

    let error: Detail
}

struct MeResponse: Decodable, Sendable {
    struct Stats: Decodable, Sendable {
        let minutesWatched: Int
        let episodesWatched: Int
        let moviesWatched: Int
        let showsFinished: Int
        /// A moment.
        let memberSince: Date
    }

    struct Settings: Decodable, Sendable {
        let notifyEnabled: Bool
        let country: String?
        let providerIds: [Int]
    }

    let nickname: String
    let stats: Stats
    let settings: Settings
}

/// An installed build can outlive the server it was made for, so a status it has
/// never heard of is `other` rather than a screen that won't load.
enum TrackStatus: String, Decodable, Sendable {
    case watching, watchlist, paused, stopped, other

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = TrackStatus(rawValue: value) ?? .other
    }
}

struct NextEpisode: Decodable, Sendable {
    let id: String
    let seasonNumber: Int
    let episodeNumber: Int
    let name: String?
    /// Minutes.
    let runtime: Int?
}

/// How far through the episodes that are out.
protocol WatchProgress {
    var airedCount: Int { get }
    var watchedCount: Int { get }
}

extension WatchProgress {
    /// 0 to 1.
    var progress: Double {
        airedCount > 0 ? min(1, Double(watchedCount) / Double(airedCount)) : 0
    }

    /// Everything out is watched. False when nothing is out yet.
    var isCaughtUp: Bool { airedCount > 0 && watchedCount >= airedCount }
}

struct WatchingShow: Decodable, Sendable, Identifiable, WatchProgress {
    let id: String
    let name: String
    let status: TrackStatus
    let airedCount: Int
    let watchedCount: Int
    /// Null when no episode is left to watch.
    let nextEpisode: NextEpisode?
    let heroUrl: URL?
    let thumbnailUrl: URL?
}

struct UpcomingRow: Decodable, Sendable, Identifiable {
    let showId: String
    let showName: String
    let posterUrl: URL?
    let status: TrackStatus
    /// Air date.
    let airDate: Date
    let detail: String
    let moreCount: Int

    var id: String { "\(showId)-\(airDate.timeIntervalSince1970)" }
}

struct UpcomingSection: Decodable, Sendable, Identifiable {
    /// `YYYY-MM-DD`, or null for everything past the week.
    let day: String?
    let label: String
    let rows: [UpcomingRow]

    var id: String { day ?? "later" }
}

struct MovieRelease: Decodable, Sendable {
    let kind: String
    /// Release date.
    let date: Date

    var name: String { kind == "digital" ? "Digital" : "In cinemas" }
}

struct UpcomingMovie: Decodable, Sendable, Identifiable {
    let id: String
    let title: String
    let posterUrl: URL?
    let next: MovieRelease
    let later: MovieRelease?
    let label: String
}

struct WatchingResponse: Decodable, Sendable {
    var hero: WatchingShow?
    var continueWatching: [WatchingShow]
    let upcoming: [UpcomingSection]
    let upcomingMovies: [UpcomingMovie]
}

struct ShowEpisode: Decodable, Sendable, Identifiable {
    let id: String
    let seasonNumber: Int
    let episodeNumber: Int
    let name: String?
    /// Minutes.
    let runtime: Int?
    /// Air date; null when none is announced.
    let airDate: Date?
    /// Out already. One that isn't can't be marked watched.
    let aired: Bool
    var watched: Bool
}

/// The parts of the show page the app uses so far. The API sends more.
struct ShowResponse: Decodable, Sendable, WatchProgress {
    struct Season: Decodable, Sendable {
        let seasonNumber: Int
        var episodes: [ShowEpisode]
    }

    let id: String
    let name: String
    let backdropUrl: URL?
    let metaLine: String?
    var airedCount: Int
    var watchedCount: Int
    /// The season being watched. Null for a show with no episodes.
    var season: Season?
}

/// How things stand after marking or unmarking an episode.
struct EpisodeWatchedResponse: Decodable, Sendable {
    let episodeId: String
    let watched: Bool
    let showId: String
    /// Null when the show isn't tracked.
    let show: WatchingShow?
}

extension JSONDecoder {
    /// Every date in the API is ISO 8601 with milliseconds.
    static var api: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            return try Date(text, strategy: .iso8601WithMilliseconds)
        }
        return decoder
    }
}

extension ParseStrategy where Self == Date.ISO8601FormatStyle {
    static var iso8601WithMilliseconds: Self {
        Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    }
}
