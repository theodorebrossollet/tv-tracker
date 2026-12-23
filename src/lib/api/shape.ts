import type {
  CardDetailsResponse,
  DeckCard as ApiDeckCard,
  LibraryMovie,
  LibraryShow,
  ListItem,
  ListMembership,
  ListResponse,
  ListSummary as ApiListSummary,
  MovieExtrasResponse,
  MovieResponse,
  SearchResult,
  ShowEpisode,
  ShowResponse,
  StreamingService,
  UpcomingMovie as ApiUpcomingMovie,
  UpcomingSection as ApiUpcomingSection,
  WatchingShow,
  WatchOptionsResponse,
} from "@/lib/api/types";
import type { whereToWatch } from "@/lib/availability";
import type { CardDetails, DeckCard } from "@/lib/discover-types";
import {
  countdownTo,
  movieMetaLine,
  relativeAirDate,
  showMetaLine,
} from "@/lib/format";
import { backdropUrl, posterUrl, profileUrl } from "@/lib/images";
import { movieStatusTargets } from "@/lib/movie-status";
import type {
  getShowDetail,
  ListDetail,
  ListItemView,
  ListSummary,
  MovieDetail,
  MovieSummary,
  TitleListMembership,
  TrackedShowSummary,
  UpcomingEpisode,
} from "@/lib/queries";
import { coverageText } from "@/lib/ratings";
import { movieResetHistory, showResetHistoryOf } from "@/lib/rewatch";
import type { SearchSuggestion } from "@/lib/services/search";
import { seasonFrom } from "@/lib/show-tabs";
import { statusTargets } from "@/lib/status-transitions";
import type {
  CountryAvailability,
  TmdbMovieExtras,
  WatchProvider,
} from "@/lib/tmdb";
import { currentSeason, showUpNext } from "@/lib/up-next";
import {
  groupLabel,
  groupRows,
  LATER,
  rowDetail,
  upcomingRows,
} from "@/lib/upcoming-days";
import type { UpcomingMovie } from "@/lib/upcoming-movies";

// What the queries return, turned into what the API promises. Fields are named
// one by one, never spread, so a column added to a query can't slip into a
// response. Nothing here decides anything: rules stay in `lib/queries.ts`.

export function toWatchingShow(show: TrackedShowSummary): WatchingShow {
  const next = show.nextUnwatched;

  return {
    id: show.showId,
    name: show.name,
    status: show.status,
    airedCount: show.airedCount,
    watchedCount: show.watchedCount,
    nextEpisode: next && {
      id: next.id,
      seasonNumber: next.seasonNumber,
      episodeNumber: next.episodeNumber,
      name: next.name,
      runtime: next.runtime,
    },
    // The same fallbacks as the web's `WatchingHero` and `ShowGrid`.
    heroUrl:
      backdropUrl(show.backdropPath, "w1280") ??
      posterUrl(show.posterPath, "w500"),
    thumbnailUrl:
      backdropUrl(next?.stillPath, "w300") ??
      backdropUrl(show.backdropPath, "w300") ??
      posterUrl(show.posterPath, "w185"),
  };
}

export function toUpcomingSections(
  episodes: UpcomingEpisode[],
): ApiUpcomingSection[] {
  return groupRows(upcomingRows(episodes)).map(({ group, rows }) => ({
    day: group === LATER ? null : group,
    label: groupLabel(group),
    rows: rows.map((row) => ({
      showId: row.showId,
      showName: row.showName,
      posterUrl: posterUrl(row.posterPath, "w185"),
      status: row.status,
      airDate: row.episodes[0].airDate.toISOString(),
      detail: rowDetail(row),
      moreCount: row.more,
    })),
  }));
}

export function toUpcomingMovie(movie: UpcomingMovie): ApiUpcomingMovie {
  const release = ({ kind, date }: UpcomingMovie["next"]) => ({
    kind,
    date: date.toISOString(),
  });

  return {
    id: movie.movieId,
    title: movie.title,
    posterUrl: posterUrl(movie.posterPath, "w185"),
    next: release(movie.next),
    later: movie.later && release(movie.later),
    label: relativeAirDate(movie.next.date.toISOString()),
  };
}

/** Posters at the size the grid needs; the rows use the same one. */
export function toLibraryShow(show: TrackedShowSummary): LibraryShow {
  return {
    id: show.showId,
    name: show.name,
    posterUrl: posterUrl(show.posterPath, "w342"),
    status: show.status,
    airedCount: show.airedCount,
    watchedCount: show.watchedCount,
    fullyWatched: show.fullyWatched,
    ratingAverage: show.ratingAverage,
  };
}

export function toLibraryMovie(movie: MovieSummary): LibraryMovie {
  return {
    id: movie.movieId,
    title: movie.title,
    posterUrl: posterUrl(movie.posterPath, "w342"),
    status: movie.status,
    releaseDate: movie.releaseDate?.toISOString() ?? null,
    runtime: movie.runtime,
    watchedAt: movie.watchedAt?.toISOString() ?? null,
    rating: movie.rating,
  };
}

type ShowDetail = NonNullable<Awaited<ReturnType<typeof getShowDetail>>>;

function toEpisode(
  episode: ShowDetail["seasons"][number]["episodes"][number],
): ShowEpisode {
  return {
    id: episode.id,
    seasonNumber: episode.seasonNumber,
    episodeNumber: episode.episodeNumber,
    name: episode.name,
    overview: episode.overview,
    stillUrl: backdropUrl(episode.stillPath, "w780"),
    runtime: episode.runtime,
    airDate: episode.airDate?.toISOString() ?? null,
    aired: episode.aired,
    watched: episode.watched,
    rating: episode.rating,
  };
}

const toMembership = (list: TitleListMembership): ListMembership => ({
  listId: list.listId,
  name: list.name,
  onList: list.onList,
  itemId: list.itemId,
});

/** `requestedSeason` is the query's, unchecked: `seasonFrom` settles it. */
export function toShow(
  show: ShowDetail,
  lists: TitleListMembership[] | null,
  requestedSeason: string | undefined,
): ShowResponse {
  const { queue, nextUnaired, nextScheduled, state } = showUpNext(show);
  const nextEpisode = queue.at(0) ?? null;
  const seasonNumber = seasonFrom(
    { season: requestedSeason },
    show.seasons.map((entry) => entry.seasonNumber),
    currentSeason(show.seasons, nextEpisode?.seasonNumber),
  );
  const season = show.seasons.find(
    (entry) => entry.seasonNumber === seasonNumber,
  );

  return {
    id: show.id,
    name: show.name,
    backdropUrl: backdropUrl(show.backdropPath, "w1280"),
    posterUrl: posterUrl(show.posterPath, "w500"),
    metaLine: showMetaLine(show),
    overview: show.overview,
    network: show.network,
    genres: show.genres,
    refreshedAt: show.lastSynced.toISOString(),

    status: show.status,
    statusTargets: statusTargets(show.status),
    airedCount: show.airedCount,
    watchedCount: show.watchedCount,
    fullyWatched: show.finished,
    ratingAverage: show.ratingAverage,
    ratingCoverage: coverageText(
      show.ratedCount,
      show.watchedEpisodeCount,
      "show",
    ),

    runNumber: show.pastRuns && show.runNumber,
    pastRuns:
      show.pastRuns?.map((run) => ({
        runNumber: run.runNumber,
        firstWatchedAt: run.firstWatchedAt?.toISOString() ?? null,
        lastWatchedAt: run.lastWatchedAt?.toISOString() ?? null,
        episodeCount: run.episodeCount,
        ratingAverage: run.ratingAverage,
      })) ?? null,
    canStartOver: show.watchedCount > 0,
    resetHistory: showResetHistoryOf(show),
    lists: lists && lists.map(toMembership),

    nextAiring: nextScheduled && {
      seasonNumber: nextScheduled.seasonNumber,
      episodeNumber: nextScheduled.episodeNumber,
      airDate: nextScheduled.airDate.toISOString(),
    },
    nextEpisode: nextEpisode && toEpisode(nextEpisode),
    caughtUp: nextEpisode
      ? null
      : {
          icon: state.icon,
          label: state.label,
          title: state.title,
          detail: state.detail,
          // To the episode the card describes, not the next one with a date.
          countdown: nextUnaired?.airDate
            ? countdownTo(nextUnaired.airDate.toISOString())
            : null,
        },

    seasons: show.seasons.map((entry) => ({
      seasonNumber: entry.seasonNumber,
      airedCount: entry.airedCount,
      watchedCount: entry.watchedCount,
      allWatched: entry.allWatched,
    })),
    season: season
      ? {
          seasonNumber: season.seasonNumber,
          ratingAverage: season.ratingAverage,
          ratingCoverage: coverageText(
            season.ratedCount,
            season.watchedEpisodeCount,
            "season",
          ),
          episodes: season.episodes.map(toEpisode),
        }
      : null,
  };
}

export const toService = (provider: WatchProvider): StreamingService => ({
  id: provider.id,
  name: provider.name,
  logoUrl: posterUrl(provider.logoPath, "w185"),
});

export function toWatchOptions({
  selected,
  options,
  homeUnavailable,
  elsewhere,
}: ReturnType<typeof whereToWatch<CountryAvailability>>): WatchOptionsResponse {
  return {
    selected: selected && {
      code: selected.code,
      name: selected.name,
      link: selected.link,
      stream: selected.flatrate.map(toService),
      free: selected.free.map(toService),
      rent: selected.rent.map(toService),
      buy: selected.buy.map(toService),
    },
    countries: options,
    // With nothing available anywhere, `selected: null` has said it.
    homeUnavailable: selected && homeUnavailable,
    elsewhere: elsewhere.map(({ code, name, providers }) => ({
      code,
      name,
      services: providers.map(toService),
    })),
  };
}

export function toMovie(
  movie: MovieDetail,
  lists: TitleListMembership[] | null,
): MovieResponse {
  return {
    id: movie.id,
    title: movie.title,
    backdropUrl: backdropUrl(movie.backdropPath, "w1280"),
    posterUrl: posterUrl(movie.posterPath, "w500"),
    metaLine: movieMetaLine(movie),
    overview: movie.overview,
    releaseDate: movie.releaseDate?.toISOString() ?? null,

    status: movie.status,
    statusTargets: movieStatusTargets(movie.status),
    watchedAt: movie.watchedAt?.toISOString() ?? null,
    rating: movie.rating,

    pastWatches:
      movie.pastWatches?.map((watch) => ({
        watchedAt: watch.watchedAt.toISOString(),
        rating: watch.rating,
      })) ?? null,
    resetHistory: movieResetHistory(movie.status, movie.pastWatches),
    lists: lists && lists.map(toMembership),
  };
}

export function toMovieDetails(
  extras: TmdbMovieExtras,
): NonNullable<MovieExtrasResponse["details"]> {
  return {
    tagline: extras.tagline,
    score: extras.score,
    collection: extras.collection,
    directors: extras.directors,
    cast: extras.cast.map((person) => ({
      id: person.id,
      name: person.name,
      character: person.character,
      photoUrl: profileUrl(person.profilePath),
    })),
    trailer: extras.trailer && {
      seasonNumber: null,
      name: extras.trailer.name,
      youtubeKey: extras.trailer.key,
    },
  };
}

/** The web says "tv" in search and "show" everywhere else; the API, "show". */
export function toSearchResult(result: SearchSuggestion): SearchResult {
  return {
    kind: result.kind === "tv" ? "show" : "movie",
    id: result.id,
    title: result.name,
    posterUrl: posterUrl(result.posterPath, "w185"),
    year: result.year,
    status: result.status,
    onList: result.onList ?? null,
  };
}

/** A poster large enough to fill the card. */
export function toDeckCard(card: DeckCard): ApiDeckCard {
  return {
    kind: card.kind,
    id: card.id,
    title: card.title,
    posterUrl: posterUrl(card.posterPath, "w500"),
    year: card.year,
    because:
      card.source === "recommended"
        ? { title: card.becauseTitle, rating: card.becauseRating }
        : null,
  };
}

export function toCardDetails(details: CardDetails): CardDetailsResponse {
  return {
    overview: details.overview,
    genres: details.genres,
    runtime: details.runtime,
    cast: details.cast.map(({ id, name, character }) => ({
      id,
      name,
      character,
    })),
    youtubeKey: details.trailerKey,
    services: details.providers,
  };
}

export function toListSummary(list: ListSummary): ApiListSummary {
  return {
    id: list.id,
    name: list.name,
    trackSeparately: list.trackSeparately,
    itemCount: list.itemCount,
    posterUrls: list.posterPaths.flatMap((path) => posterUrl(path, "w185") ?? []),
  };
}

const toListItem = (item: ListItemView): ListItem => ({
  itemId: item.itemId,
  kind: item.kind,
  id: item.titleId,
  title: item.title,
  posterUrl: posterUrl(item.posterPath, "w342"),
  year: item.year,
  status: item.status,
  finished: item.finished,
  ticked: item.tickedAt !== null,
  rating: item.rating,
});

/** `items` arrives in order, and filtering keeps it. */
export function toList(list: ListDetail): ListResponse {
  return {
    id: list.id,
    name: list.name,
    trackSeparately: list.trackSeparately,
    toWatch: list.items.filter((item) => !item.watched).map(toListItem),
    watched: list.items.filter((item) => item.watched).map(toListItem),
  };
}
