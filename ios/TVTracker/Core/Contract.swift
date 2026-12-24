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

    let nickname: String
    let stats: Stats
    var settings: SettingsResponse
}

struct SettingsResponse: Decodable, Sendable {
    let notifyEnabled: Bool
    /// Nil until one is picked.
    let country: String?
    /// The streaming services the account has.
    let providerIds: [Int]
}

/// What an account is notified about, and when.
struct NotificationSettingsResponse: Decodable, Equatable, Sendable {
    /// The master switch.
    var enabled: Bool
    var episodes: Bool
    /// Digital releases, in the account's country.
    var movies: Bool
    var premieresOnly: Bool
    /// Shows on the watchlist too, not only the ones being watched.
    var watchlist: Bool
    /// 0 to 23, in `timeZone`.
    var hour: Int
    /// Nil until a phone has sent one: nothing is sent until then.
    let timeZone: String?
}

struct TestNotificationResponse: Decodable, Sendable {
    let sent: Int
}

/// What can be picked in settings. Either half can be missing when TMDB is down.
struct SettingsOptionsResponse: Decodable, Sendable {
    let countries: [Country]?
    /// In the account's country, best known first. Several hundred.
    let services: [StreamingService]?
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

enum MovieStatus: String, Decodable, Sendable {
    case watchlist, watched, other
    case notInterested = "not_interested"

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = MovieStatus(rawValue: value) ?? .other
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

struct LibraryShow: Decodable, Sendable {
    let id: String
    let name: String
    let posterUrl: URL?
    let airedCount: Int
    let watchedCount: Int
    /// 1 to 10; null when no episode is rated.
    let ratingAverage: Double?
}

struct LibraryMovie: Decodable, Sendable {
    let id: String
    let title: String
    let posterUrl: URL?
    let releaseDate: Date?
    /// Minutes.
    let runtime: Int?
    /// A moment.
    let watchedAt: Date?
    /// 1 to 10.
    let rating: Int?
}

struct LibraryShowsResponse: Decodable, Sendable {
    struct Watchlist: Decodable, Sendable {
        let ready: [LibraryShow]
        let notOutYet: [LibraryShow]
        let paused: [LibraryShow]
    }

    struct Archive: Decodable, Sendable {
        let caughtUp: [LibraryShow]
        let finished: [LibraryShow]
        let stopped: [LibraryShow]
    }

    let watchlist: Watchlist
    let archive: Archive
}

struct LibraryMoviesResponse: Decodable, Sendable {
    struct Watchlist: Decodable, Sendable {
        let released: [LibraryMovie]
        let notReleasedYet: [LibraryMovie]
    }

    struct Archive: Decodable, Sendable {
        let watched: [LibraryMovie]
        let notInterested: [LibraryMovie]
    }

    let watchlist: Watchlist
    let archive: Archive
}

enum TitleKind: String, Decodable, Sendable {
    case show, movie, other

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = TitleKind(rawValue: value) ?? .other
    }
}

/// TMDB numbers shows and movies apart, so the two together say which.
struct TitleKey: Hashable, Sendable {
    let kind: TitleKind
    let id: String
}

struct SearchResult: Decodable, Sendable, Identifiable {
    let kind: TitleKind
    let id: String
    let title: String
    let posterUrl: URL?
    let year: String?
    /// A `TrackStatus` or a `MovieStatus`; null when it isn't tracked.
    var status: String?

    var key: TitleKey { TitleKey(kind: kind, id: id) }
}

struct SearchResponse: Decodable, Sendable {
    let results: [SearchResult]
}

struct DeckCard: Decodable, Sendable {
    struct Because: Decodable, Sendable {
        let title: String
        /// 1 to 10; a show's is an average.
        let rating: Double
    }

    let kind: TitleKind
    let id: String
    let title: String
    let posterUrl: URL?
    let year: String?
    /// Why it is suggested; nil for a title from the account's own watchlist.
    let because: Because?

    var key: TitleKey { TitleKey(kind: kind, id: id) }
}

struct DiscoverResponse: Decodable, Sendable {
    var cards: [DeckCard]
    /// Too few titles are rated to suggest any: only own titles are dealt.
    let needsRatings: Bool
    let recommendationsUnavailable: Bool
}

/// What a card adds once it is on screen. The title's page has the rest.
struct CardDetailsResponse: Decodable, Sendable {
    /// Minutes; nil for a show.
    let runtime: Int?
    /// Names of the services streaming it in the account's country.
    let services: [String]
}

struct DismissedResponse: Decodable, Sendable {
    let kind: TitleKind
    let id: String
}

struct ListSummary: Decodable, Sendable, Identifiable {
    let id: String
    let name: String
    /// A "together" list: only its own ticks count, not what was watched.
    let trackSeparately: Bool
    let itemCount: Int
    /// Up to three, newest title first.
    let posterUrls: [URL]
}

struct ListsResponse: Decodable, Sendable {
    /// Newest first.
    var lists: [ListSummary]
}

struct ListItem: Decodable, Sendable {
    /// What to tick or remove.
    let itemId: String
    let kind: TitleKind
    let id: String
    let title: String
    let posterUrl: URL?
    let year: String?
    /// A `TrackStatus` or a `MovieStatus`; null when it isn't tracked.
    let status: String?
    /// A show that is over and fully watched.
    let finished: Bool
    /// Means something only on a "together" list.
    let ticked: Bool
    /// A show's is an average.
    let rating: Double?
}

/// One list, and the answer to every change to it.
struct ListResponse: Decodable, Sendable {
    let id: String
    let name: String
    let trackSeparately: Bool
    /// Both newest first.
    let toWatch: [ListItem]
    let watched: [ListItem]
}

/// One of the account's lists, on a title's page.
struct ListMembership: Decodable, Sendable, Equatable {
    let listId: String
    let name: String
    /// What to remove to take the title off; null when it isn't on the list.
    let itemId: String?
}

struct ShowEpisode: Decodable, Sendable, Identifiable {
    let id: String
    let seasonNumber: Int
    let episodeNumber: Int
    let name: String?
    let overview: String?
    let stillUrl: URL?
    /// Minutes.
    let runtime: Int?
    /// Air date; null when none is announced.
    let airDate: Date?
    /// Out already. One that isn't can't be marked watched.
    let aired: Bool
    var watched: Bool
    /// 1 to 10.
    var rating: Int?
}

/// What "Reset history" would delete. Resetting is done on the web.
struct ResetHistory: Decodable, Sendable {}

struct SeasonSummary: Decodable, Sendable, Identifiable {
    let seasonNumber: Int
    let airedCount: Int
    var watchedCount: Int

    var id: Int { seasonNumber }
    /// Every episode out is watched. False when none is out.
    var allWatched: Bool { airedCount > 0 && watchedCount >= airedCount }
}

/// A time through the show that was archived by "Start over".
struct PastRun: Decodable, Sendable, Identifiable {
    let runNumber: Int
    /// Moments; null when the run had no episodes.
    let firstWatchedAt: Date?
    let lastWatchedAt: Date?
    let episodeCount: Int
    let ratingAverage: Double?

    var id: Int { runNumber }
}

/// The show page, and the answer to every change made from it.
struct ShowResponse: Decodable, Sendable, WatchProgress {
    struct Season: Decodable, Sendable {
        let seasonNumber: Int
        let ratingAverage: Double?
        let ratingCoverage: String?
        var episodes: [ShowEpisode]
    }

    /// What to say when no episode is left to watch.
    struct CaughtUp: Decodable, Sendable {
        let label: String
        let title: String
        let detail: String
        /// "In 3 days", as of the day it was said.
        let countdown: String?
    }

    let id: String
    let name: String
    let backdropUrl: URL?
    let metaLine: String?
    let overview: String?
    let network: String?
    let genres: String?
    /// A moment: when the episodes were last checked against TMDB.
    let refreshedAt: Date
    /// Null when the show isn't tracked.
    let status: TrackStatus?
    /// What `status` can be changed to by hand.
    let statusTargets: [TrackStatus]
    var airedCount: Int
    var watchedCount: Int
    /// Every episode out is watched, whatever `status` says.
    let fullyWatched: Bool
    let ratingAverage: Double?
    let ratingCoverage: String?
    /// Which time through this is; null when the past runs couldn't be read.
    let runNumber: Int?
    /// Newest first.
    let pastRuns: [PastRun]?
    let canStartOver: Bool
    let resetHistory: ResetHistory?
    let nextEpisode: ShowEpisode?
    let caughtUp: CaughtUp?
    var seasons: [SeasonSummary]
    /// The season asked for, or the one being watched. Null for a show with no
    /// episodes.
    var season: Season?
    /// Newest first; null when they couldn't be read.
    var lists: [ListMembership]?
}

struct Country: Decodable, Sendable, Identifiable {
    let code: String
    let name: String

    var id: String { code }
}

struct StreamingService: Decodable, Sendable, Identifiable {
    let id: Int
    let name: String
    let logoUrl: URL?
}

/// Where to watch a title, for one country. Credit JustWatch wherever this is
/// shown: TMDB requires it.
struct WatchOptionsResponse: Decodable, Sendable {
    struct Offers: Decodable, Sendable {
        let code: String
        let name: String
        /// TMDB's page for the title in this country.
        let link: URL?
        let stream: [StreamingService]
        let free: [StreamingService]
        let rent: [StreamingService]
        let buy: [StreamingService]
    }

    struct Elsewhere: Decodable, Sendable, Identifiable {
        let code: String
        let name: String
        let services: [StreamingService]

        var id: String { code }
    }

    /// Null when it isn't available anywhere.
    let selected: Offers?
    let countries: [Country]
    /// The account's country, when the title isn't available there.
    let homeUnavailable: Country?
    let elsewhere: [Elsewhere]

    /// Whether this answers for the country asked for last; nil for none.
    func isShowing(_ picked: String?) -> Bool {
        picked == nil || picked == selected?.code
    }
}

struct Trailer: Decodable, Sendable, Identifiable {
    /// Null for a movie's, and for a show's own.
    let seasonNumber: Int?
    let name: String
    let youtubeKey: String

    var id: String { youtubeKey }
    var label: String { seasonNumber.map { "Season \($0)" } ?? "Show" }
    var url: URL? { URL(string: "https://www.youtube.com/watch?v=\(youtubeKey)") }

    /// A page that is only the player, and the one the website uses. The server
    /// lets no key through that isn't letters, digits, "-" and "_".
    var playerPage: String {
        """
        <!doctype html>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
        html, body { margin: 0; height: 100%; background: #000 }
        iframe { display: block; border: 0; width: 100%; height: 100% }
        </style>
        <iframe src="https://www.youtube-nocookie.com/embed/\(youtubeKey)?autoplay=1&playsinline=1&rel=0"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen
          referrerpolicy="strict-origin-when-cross-origin"></iframe>
        """
    }
}

struct ShowAboutResponse: Decodable, Sendable {
    /// The show's own first, then by season. Often empty.
    let trailers: [Trailer]
}

/// A watch of a movie that was archived by "Watch again".
struct PastWatch: Decodable, Sendable, Identifiable {
    /// A moment.
    let watchedAt: Date
    let rating: Int?

    var id: Date { watchedAt }
}

/// The movie page, and the answer to every change made from it.
struct MovieResponse: Decodable, Sendable {
    let id: String
    let title: String
    let backdropUrl: URL?
    let posterUrl: URL?
    let metaLine: String?
    let overview: String?
    /// Null when the movie isn't tracked.
    var status: MovieStatus?
    /// What `status` can be changed to by hand.
    let statusTargets: [MovieStatus]
    /// A moment.
    var watchedAt: Date?
    /// 1 to 10.
    var rating: Int?
    /// Newest first; null when they couldn't be read.
    let pastWatches: [PastWatch]?
    let resetHistory: ResetHistory?
    /// Newest first; null when they couldn't be read.
    var lists: [ListMembership]?
}

/// What comes live from TMDB. Either half can be missing without the other.
struct MovieExtrasResponse: Decodable, Sendable {
    struct Details: Decodable, Sendable {
        let tagline: String?
        /// TMDB's, out of 10.
        let score: Double?
        /// The series of films it belongs to.
        let collection: String?
        let directors: [String]
        /// The first ten, by billing.
        let cast: [CastMember]
        let trailer: Trailer?
    }

    let details: Details?
    let watch: WatchOptionsResponse?
}

struct CastMember: Decodable, Sendable, Identifiable {
    let id: Int
    let name: String
    let character: String?
    let photoUrl: URL?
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

/// The part of the notification settings that is chosen. The time zone is the
/// phone's.
struct NotificationChoices: Encodable {
    let enabled: Bool
    let episodes: Bool
    let movies: Bool
    let premieresOnly: Bool
    let watchlist: Bool
    let hour: Int

    init(_ settings: NotificationSettingsResponse) {
        enabled = settings.enabled
        episodes = settings.episodes
        movies = settings.movies
        premieresOnly = settings.premieresOnly
        watchlist = settings.watchlist
        hour = settings.hour
    }
}
