import type {
  LibraryMovie,
  LibraryShow,
  UpcomingMovie as ApiUpcomingMovie,
  UpcomingSection as ApiUpcomingSection,
  WatchingShow,
} from "@/lib/api/types";
import { relativeAirDate } from "@/lib/format";
import { backdropUrl, posterUrl } from "@/lib/images";
import type {
  MovieSummary,
  TrackedShowSummary,
  UpcomingEpisode,
} from "@/lib/queries";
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
