import "server-only";

import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import { describeError, logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  searchMulti,
  type SearchFilter,
  type TmdbMultiSearchResult,
} from "@/lib/tmdb";
import type { MovieStatus, TrackStatus } from "@/lib/types";

// Search suggestions: TMDB's results, badged with the account's own statuses.
// The one implementation behind the web's server action (`app/actions.ts`) and,
// later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// read of an account's rows is scoped by `userId`, directly or through a list
// already checked to be the user's.

const NOT_FOUND = {
  ok: false,
  code: "not_found",
  error: "List not found.",
} as const;

interface SuggestionBase {
  id: string;
  name: string;
  posterPath: string | null;
  /** First air year for a show, release year for a movie. */
  year: string | null;
}

/** TMDB numbers shows and movies separately, so `kind` is part of the identity. */
export type SearchSuggestion =
  | (SuggestionBase & {
      kind: "tv";
      status: TrackStatus | null;
      /** Present only when a list was given: is this title already on it? */
      onList?: boolean;
    })
  | (SuggestionBase & {
      kind: "movie";
      status: MovieStatus | null;
      onList?: boolean;
    });

/**
 * Backs the search overlay's as-you-type suggestions. Results aren't cached in
 * the database until a show or movie is actually opened or added.
 */
export async function searchSuggestions(
  userId: string,
  query: string,
  listId?: string,
  filter: SearchFilter = "all",
): Promise<ServiceResult<{ results: SearchSuggestion[] }>> {
  // Checked before anything else, even for an empty query, so a list that
  // isn't the caller's is always refused and never reaches TMDB. Actions are
  // POST-able directly, so a non-string id is possible.
  let listItems: { movieId: string | null; showId: string | null }[] | null =
    null;
  if (listId !== undefined) {
    if (typeof listId !== "string" || !listId.trim()) {
      return { ...NOT_FOUND, code: "invalid" };
    }
    try {
      const list = await prisma.list.findFirst({
        where: { id: listId, userId },
        select: { id: true },
      });
      if (!list) return NOT_FOUND;
    } catch (error) {
      return toServiceFailure(error);
    }
  }

  if (typeof query !== "string") {
    return { ok: false, code: "invalid", error: "That search isn't available." };
  }

  // Capped rather than rejected: TMDB has nothing useful to say about a pasted
  // wall of text, and sending it verbatim helps no one.
  const trimmed = query.trim().slice(0, 200);
  if (!trimmed) return { ok: true, results: [] };

  let found: TmdbMultiSearchResult[];
  try {
    // Actions are POST-able directly, so anything but the two known kinds
    // falls back to the mixed search.
    found = await searchMulti(
      trimmed,
      filter === "tv" || filter === "movie" ? filter : "all",
    );
  } catch (error) {
    return toServiceFailure(error);
  }

  // `searchMulti` already caps the list; the lookups below cover just those.
  const results = found;

  // Deliberately NOT guarded, unlike the cosmetic movie badges below: the
  // overlay uses this to decide what can still be added, so a failure that
  // quietly reported "nothing is on the list" would invite duplicate adds.
  // Surfacing it as an error result is the honest outcome.
  if (listId !== undefined) {
    try {
      listItems = await prisma.listItem.findMany({
        where: { listId },
        select: { movieId: true, showId: true },
      });
    } catch (error) {
      return toServiceFailure(error);
    }
  }
  const onListMovies = new Set(listItems?.map((i) => i.movieId));
  const onListShows = new Set(listItems?.map((i) => i.showId));
  const idsOf = (kind: "tv" | "movie") =>
    results.filter((r) => r.kind === kind).map((r) => String(r.id));

  // One scoped query per kind for the whole page, rather than one per row.
  // Shows and movies are separate tables with overlapping ids, so each kind
  // reads its own.
  let trackedShows: { showId: string; status: string }[];
  let trackedMovies: { movieId: string; status: string }[];
  try {
    [trackedShows, trackedMovies] = await Promise.all([
      prisma.trackedShow.findMany({
        where: { userId, showId: { in: idsOf("tv") } },
        select: { showId: true, status: true },
      }),
      // Search is app-wide, so a missing Movie table (migration not yet applied)
      // must not take show search down with it: badges are cosmetic here.
      prisma.trackedMovie
        .findMany({
          where: { userId, movieId: { in: idsOf("movie") } },
          select: { movieId: true, status: true },
        })
        .catch((error: unknown) => {
          logger.warn("search.movie_status_failed", describeError(error));
          return [];
        }),
    ]);
  } catch (error) {
    return toServiceFailure(error);
  }
  const statusByShow = new Map(trackedShows.map((r) => [r.showId, r.status]));
  const statusByMovie = new Map(
    trackedMovies.map((r) => [r.movieId, r.status]),
  );

  return {
    ok: true,
    results: results.map((result): SearchSuggestion => {
      const id = String(result.id);
      const base = {
        id,
        name: result.name,
        posterPath: result.posterPath,
        year: result.year,
      };

      return result.kind === "tv"
        ? {
            kind: "tv",
            ...base,
            status: (statusByShow.get(id) ?? null) as TrackStatus | null,
            ...(listItems && { onList: onListShows.has(id) }),
          }
        : {
            kind: "movie",
            ...base,
            status: (statusByMovie.get(id) ?? null) as MovieStatus | null,
            ...(listItems && { onList: onListMovies.has(id) }),
          };
    }),
  };
}
