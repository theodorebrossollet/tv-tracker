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

struct WatchingShow: Decodable, Sendable, Identifiable {
    let id: String
    let name: String
    let status: TrackStatus
    let airedCount: Int
    let watchedCount: Int
    /// Null when no episode is left to watch.
    let nextEpisode: NextEpisode?
    let heroUrl: URL?
    let thumbnailUrl: URL?

    var progress: Double {
        airedCount > 0 ? min(1, Double(watchedCount) / Double(airedCount)) : 0
    }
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
    let hero: WatchingShow?
    let continueWatching: [WatchingShow]
    let upcoming: [UpcomingSection]
    let upcomingMovies: [UpcomingMovie]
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
