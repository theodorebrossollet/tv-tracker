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
  settings: {
    notifyEnabled: boolean;
    /** ISO 3166-1 alpha-2, or null until one is picked. */
    country: string | null;
    /** TMDB ids of the streaming services the account has. */
    providerIds: number[];
  };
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
