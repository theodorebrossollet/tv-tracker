import type { ApiErrorCode } from "@/lib/api/error";
import type { MovieStatus, TrackStatus } from "@/lib/types";

// The API's contract, typed once. What the iPhone app decodes.
//
// `tests/api-fixtures/*.json` holds one real response per type here, checked
// against the handlers by vitest and decoded by the Swift tests, so a field
// renamed on one side fails a test on the other. Installed builds linger for
// months: add fields freely, and never rename or remove one within `/api/v1`.
//
// Dates are ISO 8601 strings, of two kinds. An *air or release date* is a
// calendar date: format it in UTC and never convert it. A *moment* (`watchedAt`,
// `memberSince`) happened at a time, and is shown in the phone's time zone.
//
// Images are complete URLs, or null when TMDB has none.

/** Every response that isn't a success. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** A sentence safe to show the user. */
    message: string;
  };
}

/** `POST /api/v1/auth/login`, from `{ nickname, password }`. */
export interface LoginResponse {
  /** Sent once. The app keeps it in the Keychain; the server only has a hash. */
  token: string;
}

/** `GET /api/v1/me` */
export interface MeResponse {
  nickname: string;
  stats: {
    minutesWatched: number;
    episodesWatched: number;
    moviesWatched: number;
    showsFinished: number;
    memberSince: string;
  };
  settings: SettingsResponse;
}

/** An account's preferences. */
export interface SettingsResponse {
  notifyEnabled: boolean;
  /** ISO 3166-1 alpha-2, or null until one is picked. */
  country: string | null;
  /** TMDB ids of the streaming services the account has. */
  providerIds: number[];
}

/** An episode ready to be marked watched. */
export interface NextEpisode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  name: string | null;
  /** Minutes. */
  runtime: number | null;
}

/** A show in progress. */
export interface WatchingShow {
  id: string;
  name: string;
  status: TrackStatus;
  /** Episodes out so far, and how many of those are watched. */
  airedCount: number;
  watchedCount: number;
  /** Null when no episode has aired yet. */
  nextEpisode: NextEpisode | null;
  /**
   * The artwork for each place the show can appear, with the fallbacks already
   * applied. Both on every show, because marking an episode can move one from
   * the list into the hero before the next refresh.
   */
  heroUrl: string | null;
  thumbnailUrl: string | null;
}

/** One show's episodes on one day. */
export interface UpcomingRow {
  showId: string;
  showName: string;
  posterUrl: string | null;
  status: TrackStatus;
  /** Air date. */
  airDate: string;
  /** "S02E03 · Name", or "S01E05–E08 · 4 episodes". */
  detail: string;
  /** Only past the week: how many more of this show are scheduled after these. */
  moreCount: number;
}

export interface UpcomingSection {
  /** `YYYY-MM-DD`, or null for everything past the week. */
  day: string | null;
  /** "Today", "Tomorrow", "Friday" or "Later", by the US Eastern date. */
  label: string;
  rows: UpcomingRow[];
}

export interface MovieRelease {
  kind: "cinema" | "digital";
  /** Release date. */
  date: string;
}

export interface UpcomingMovie {
  id: string;
  title: string;
  posterUrl: string | null;
  next: MovieRelease;
  /** The other kind of release, when that is still ahead too. */
  later: MovieRelease | null;
  /** When `next` is: "Today", "In 3 days", then a date. */
  label: string;
}

/** `GET /api/v1/watching` */
export interface WatchingResponse {
  /** The show to feature; null when nothing is ready to watch. */
  hero: WatchingShow | null;
  /** Every other show in progress. */
  continueWatching: WatchingShow[];
  upcoming: UpcomingSection[];
  /** Empty when TMDB is slow or down: the rest of the screen still arrives. */
  upcomingMovies: UpcomingMovie[];
}

/** `PUT` and `DELETE /api/v1/episodes/:id/watched`: how things stand after it. */
export interface EpisodeWatchedResponse {
  episodeId: string;
  watched: boolean;
  showId: string;
  /**
   * The episode's show as Watching has it, with the next episode in place.
   * Null when the show isn't tracked, which only unmarking can leave it.
   */
  show: WatchingShow | null;
}

export interface LibraryShow {
  id: string;
  name: string;
  posterUrl: string | null;
  status: TrackStatus;
  airedCount: number;
  watchedCount: number;
  /** Every episode out is watched, whatever `status` says. */
  fullyWatched: boolean;
  /** 1 to 10, unrounded; null when no episode is rated. */
  ratingAverage: number | null;
}

export interface LibraryMovie {
  id: string;
  title: string;
  posterUrl: string | null;
  status: MovieStatus;
  /** Release date. */
  releaseDate: string | null;
  /** Minutes. */
  runtime: number | null;
  /** A moment. */
  watchedAt: string | null;
  /** 1 to 10. */
  rating: number | null;
}

/** `GET /api/v1/library?type=shows` */
export interface LibraryShowsResponse {
  type: "shows";
  watchlist: {
    ready: LibraryShow[];
    notOutYet: LibraryShow[];
    paused: LibraryShow[];
  };
  archive: {
    caughtUp: LibraryShow[];
    finished: LibraryShow[];
    stopped: LibraryShow[];
  };
}

/** `GET /api/v1/library?type=movies` */
export interface LibraryMoviesResponse {
  type: "movies";
  watchlist: { released: LibraryMovie[]; notReleasedYet: LibraryMovie[] };
  archive: { watched: LibraryMovie[]; notInterested: LibraryMovie[] };
}

export interface ShowEpisode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  name: string | null;
  overview: string | null;
  /** A frame from the episode. */
  stillUrl: string | null;
  /** Minutes. */
  runtime: number | null;
  /** Air date; null when none is announced. */
  airDate: string | null;
  /** Out already. One that isn't can't be marked watched. */
  aired: boolean;
  watched: boolean;
  /** 1 to 10. */
  rating: number | null;
}

export interface ShowSeason {
  seasonNumber: number;
  airedCount: number;
  watchedCount: number;
  /** Every episode out is watched. False when none is out. */
  allWatched: boolean;
}

/** A time through the show that was archived by "Start over". */
export interface PastRun {
  runNumber: number;
  /** Moments; null when the run had no episodes. */
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  episodeCount: number;
  ratingAverage: number | null;
}

/** One of the account's lists, and whether the title is on it. */
export interface ListMembership {
  listId: string;
  name: string;
  onList: boolean;
  /** What to remove to take the title off; null when it isn't on the list. */
  itemId: string | null;
}

/**
 * `GET /api/v1/shows/:id`, or `?season=2` for another season's episodes.
 *
 * Also the answer to every write made from the show page, which take the same
 * `?season=`:
 * - `PUT`/`DELETE /api/v1/shows/:id/seasons/:n/watched`, only what has aired
 * - `PUT /api/v1/shows/:id/status` with `{ status }`, one of `statusTargets`,
 *   and `DELETE` to stop tracking it
 * - `POST /api/v1/shows/:id/start-over`
 * - `POST /api/v1/shows/:id/refresh`, from TMDB
 * - `PUT /api/v1/episodes/:id/rating` with `{ rating }`, 1 to 10, and `DELETE`
 */
export interface ShowResponse {
  id: string;
  name: string;
  backdropUrl: string | null;
  posterUrl: string | null;
  /** "2022–present · HBO · Drama" */
  metaLine: string | null;
  overview: string | null;
  network: string | null;
  genres: string | null;
  /** A moment: when the episodes were last checked against TMDB. */
  refreshedAt: string;

  /** Null when the show isn't tracked. */
  status: TrackStatus | null;
  /** What `status` can be changed to by hand, in the order to list them. */
  statusTargets: TrackStatus[];
  airedCount: number;
  watchedCount: number;
  /** Every episode out is watched, whatever `status` says. */
  fullyWatched: boolean;
  /** 1 to 10, unrounded; null when no episode is rated. */
  ratingAverage: number | null;
  /** "3 of 12 watched episodes rated"; null when there is nothing to add. */
  ratingCoverage: string | null;

  /** Which time through this is; null when the past runs couldn't be read. */
  runNumber: number | null;
  /** Newest first; null when they couldn't be read. */
  pastRuns: PastRun[] | null;
  canStartOver: boolean;
  /** What "Reset history" would delete; null when there is nothing to. */
  resetHistory: {
    watched: number;
    /** Null when the past runs couldn't be read. */
    pastRuns: number | null;
  } | null;
  /** Null when they couldn't be read: leave the button out. */
  lists: ListMembership[] | null;

  /** The next episode with an air date still ahead. */
  nextAiring: {
    seasonNumber: number;
    episodeNumber: number;
    /** Air date. */
    airDate: string;
  } | null;
  /** The next episode to watch, in whichever season it is. */
  nextEpisode: ShowEpisode | null;
  /** What to say in its place; null exactly when there is a `nextEpisode`. */
  caughtUp: {
    icon: "check" | "clock";
    label: string;
    title: string;
    detail: string;
    /** Until the episode it describes: "In 3 days". Null without a date. */
    countdown: string | null;
  } | null;

  /** Ascending. */
  seasons: ShowSeason[];
  /**
   * The season asked for, or the one being watched when none was, or when the
   * show has no such season. Null for a show with no episodes.
   */
  season: {
    seasonNumber: number;
    ratingAverage: number | null;
    /** "3 of 8 rated"; null when there is nothing to add. */
    ratingCoverage: string | null;
    episodes: ShowEpisode[];
  } | null;
}

export interface Country {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
}

export interface StreamingService {
  /** TMDB's id, as in `settings.providerIds`. */
  id: number;
  name: string;
  logoUrl: string | null;
}

/**
 * Where to watch a show or a movie, for one country.
 * `GET /api/v1/shows/:id/watch`, or `?country=GB` to browse another.
 * Credit JustWatch wherever this is shown: TMDB requires it.
 */
export interface WatchOptionsResponse {
  /**
   * The country asked for, or the account's own when none was, or when the
   * title isn't available there, or the first one it is available in. Null
   * when it isn't available anywhere.
   */
  selected:
    | (Country & {
        /** TMDB's page for the title in this country. */
        link: string | null;
        /** With a subscription. */
        stream: StreamingService[];
        free: StreamingService[];
        rent: StreamingService[];
        buy: StreamingService[];
      })
    | null;
  /** Every country that can be asked for. */
  countries: Country[];
  /** The account's country, when the title isn't available there. */
  homeUnavailable: Country | null;
  /** Other countries where a service the account has carries the title. */
  elsewhere: Array<Country & { services: StreamingService[] }>;
}

export interface Trailer {
  /** Null for a movie's, and for a show's own. */
  seasonNumber: number | null;
  name: string;
  youtubeKey: string;
}

/** `GET /api/v1/shows/:id/about`. The text is in `ShowResponse` already. */
export interface ShowAboutResponse {
  /** The show's own first, then by season. Often empty. */
  trailers: Trailer[];
}

/**
 * `GET /api/v1/movies/:id`, and the answer to every write made from that page:
 *
 * - `PUT /api/v1/movies/:id/status` with `{ status }`, one of `statusTargets`,
 *   and `DELETE` to stop tracking it
 * - `PUT /api/v1/movies/:id/rating` with `{ rating }`, 1 to 10, and `DELETE`
 * - `POST /api/v1/movies/:id/watch-again`, which logs another watch each time
 */
export interface MovieResponse {
  id: string;
  title: string;
  backdropUrl: string | null;
  posterUrl: string | null;
  /** "2019 · 1h 35m · Drama" */
  metaLine: string | null;
  overview: string | null;
  /** Release date. */
  releaseDate: string | null;

  /** Null when the movie isn't tracked. */
  status: MovieStatus | null;
  /** What `status` can be changed to by hand, in the order to list them. */
  statusTargets: MovieStatus[];
  /** A moment. */
  watchedAt: string | null;
  /** 1 to 10. */
  rating: number | null;

  /** Newest first; null when they couldn't be read. */
  pastWatches: Array<{
    /** A moment. */
    watchedAt: string;
    rating: number | null;
  }> | null;
  /** What "Reset history" would delete; null when there is nothing to. */
  resetHistory: {
    /** Watched now, so the movie also returns to the watchlist. */
    watched: boolean;
    /** Null when the past watches couldn't be read. */
    pastWatches: number | null;
  } | null;
  /** Null when they couldn't be read: leave the button out. */
  lists: ListMembership[] | null;
}

export interface CastMember {
  id: number;
  name: string;
  character: string | null;
  photoUrl: string | null;
}

/**
 * `GET /api/v1/movies/:id/extras`, or `?country=GB` to browse another country.
 * Each half is null when TMDB couldn't give it; losing both is an error.
 */
export interface MovieExtrasResponse {
  details: {
    tagline: string | null;
    /** TMDB's, out of 10, to one decimal; null until there are votes. */
    score: number | null;
    /** The series of films it belongs to. */
    collection: string | null;
    directors: string[];
    /** The first ten, by billing. */
    cast: CastMember[];
    trailer: Trailer | null;
  } | null;
  watch: WatchOptionsResponse | null;
}

/** A show or a movie. TMDB numbers them apart, so an id means nothing alone. */
export type TitleKind = "movie" | "show";

export interface SearchResult {
  kind: TitleKind;
  id: string;
  title: string;
  posterUrl: string | null;
  /** Of release, or of the first episode. */
  year: string | null;
  /** Null when it isn't tracked. */
  status: TrackStatus | MovieStatus | null;
  /** Already on the list given as `?list=`; null when none was. */
  onList: boolean | null;
}

/** `GET /api/v1/search?q=`, with `&kind=movie` or `show`, and `&list=<id>`. */
export interface SearchResponse {
  results: SearchResult[];
}

export interface DeckCard {
  kind: TitleKind;
  id: string;
  title: string;
  posterUrl: string | null;
  year: string | null;
  /** Why it is suggested; null for a title from the account's own watchlist. */
  because: {
    title: string;
    /** 1 to 10, unrounded: a show's is an average. */
    rating: number;
  } | null;
}

/** `GET /api/v1/discover`, with `?kind=`, `?short=1` and `?shuffle=<n>`. */
export interface DiscoverResponse {
  cards: DeckCard[];
  /** Too few titles are rated to suggest any: only own titles are dealt. */
  needsRatings: boolean;
  /** Suggestions were wanted and couldn't be had just now. */
  recommendationsUnavailable: boolean;
}

/** `GET /api/v1/discover/:kind/:id` */
export interface CardDetailsResponse {
  overview: string | null;
  genres: string | null;
  /** Minutes; null for a show. */
  runtime: number | null;
  cast: Array<{ id: number; name: string; character: string | null }>;
  youtubeKey: string | null;
  /** Names of the services streaming it in the account's country. */
  services: string[];
}

/**
 * `PUT /api/v1/discover/:kind/:id/dismissed`. The deck itself isn't in the
 * answer: dealing one asks TMDB about every highly rated title.
 */
export interface DismissedResponse {
  kind: TitleKind;
  id: string;
}

export interface ListSummary {
  id: string;
  name: string;
  /** A "together" list: only its own ticks count, not what was watched. */
  trackSeparately: boolean;
  itemCount: number;
  /** Up to three, newest title first. */
  posterUrls: string[];
}

/** `GET /api/v1/lists`, and the answer to deleting one. */
export interface ListsResponse {
  /** Newest first. */
  lists: ListSummary[];
}

export interface ListItem {
  /** What to tick or remove. */
  itemId: string;
  kind: TitleKind;
  id: string;
  title: string;
  posterUrl: string | null;
  year: string | null;
  /** The account's own; null when it isn't tracked. */
  status: TrackStatus | MovieStatus | null;
  /** A show that is over and fully watched. False for a movie. */
  finished: boolean;
  /** Ticked off on this list. Means something only on a "together" list. */
  ticked: boolean;
  /** 1 to 10, unrounded: a show's is an average. */
  rating: number | null;
}

/** `GET /api/v1/lists/:id`, and the answer to every other change to a list. */
export interface ListResponse {
  id: string;
  name: string;
  trackSeparately: boolean;
  /** Both newest first. */
  toWatch: ListItem[];
  watched: ListItem[];
}

/**
 * `GET /api/v1/settings/options`. Each half is null when TMDB couldn't give
 * it; losing both is an error.
 */
export interface SettingsOptionsResponse {
  /** By name. */
  countries: Country[] | null;
  /** In the account's country, best known first. Several hundred. */
  services: StreamingService[] | null;
}

/**
 * `GET /api/v1/settings/notifications`, and the answer to changing any of it
 * with `PUT` and only the fields that change. Also the answer to
 * `PUT /api/v1/devices` with `{ token, environment, timeZone }`.
 */
export interface NotificationSettingsResponse {
  /** The master switch, `settings.notifyEnabled` in `MeResponse`. */
  enabled: boolean;
  episodes: boolean;
  /** Digital releases, in the account's country. None without a country. */
  movies: boolean;
  /** Only the first episode of a season. */
  premieresOnly: boolean;
  /** Shows on the watchlist too, not only the ones being watched. */
  watchlist: boolean;
  /** 0 to 23, in `timeZone`. Alerts come once a day, after this hour. */
  hour: number;
  /** "Europe/Paris". Null until a phone has sent one: no alerts until then. */
  timeZone: string | null;
}

/** `POST /api/v1/devices/test`, one a minute. */
export interface TestNotificationResponse {
  /** How many of the account's phones Apple accepted it for. */
  sent: number;
}

/** What a notification carries, as Apple delivers it to the app. */
export interface PushPayload {
  aps: {
    alert: { title: string; body: string };
    sound: "default";
    /** What iOS groups by: one thread per title. */
    "thread-id"?: string;
    /**
     * Which actions to offer. `EPISODE` has "Mark watched", for `episodeId`:
     * the show's only aired episode left to watch. `TITLE` only opens it.
     */
    category?: "EPISODE" | "TITLE";
  };
  /** The title to open; a test notification has none. */
  kind?: TitleKind;
  id?: string;
  /** Only with `EPISODE`. */
  episodeId?: string;
}
