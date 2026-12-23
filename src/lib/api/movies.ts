import "server-only";

import type { ServiceResult } from "@/lib/action-result";
import { ApiError } from "@/lib/api/error";
import { unwrap } from "@/lib/api/route";
import { toMovie } from "@/lib/api/shape";
import type { MovieResponse } from "@/lib/api/types";
import { describeError, logger } from "@/lib/logger";
import { getListsForTitle, getMovieDetail } from "@/lib/queries";
import { revalidateShowViews } from "@/lib/revalidate";
import { isTmdbMovieId } from "@/lib/show-id";

// What the `/api/v1/movies/:id` handlers share. See `shows.ts` beside it.

export interface MovieContext {
  params: Promise<{ id: string }>;
}

const noSuchMovie = () =>
  new ApiError("not_found", "We couldn't find that movie.");

/** The id from the path, refused before it can reach TMDB's request path. */
export async function movieIdFrom({ params }: MovieContext): Promise<string> {
  const { id } = await params;
  if (!isTmdbMovieId(id)) throw noSuchMovie();

  return id;
}

/** The movie page, without what comes live from TMDB: that is `extras`. */
export async function readMovie(
  userId: string,
  id: string,
): Promise<MovieResponse> {
  const [movie, lists] = await Promise.all([
    getMovieDetail(userId, id),
    // Secondary, as on the web: a failure drops the button, not the page.
    getListsForTitle(userId, "movie", id).catch((error) => {
      logger.warn("lists.for_title_failed", describeError(error));
      return null;
    }),
  ]);
  if (!movie) throw noSuchMovie();

  return toMovie(movie, lists);
}

/** What every write to a movie ends with: the web's cache, and the page. */
export async function changedMovie(
  userId: string,
  id: string,
  result: ServiceResult<{ changed?: boolean }>,
): Promise<MovieResponse> {
  if (unwrap(result).changed !== false) revalidateShowViews();

  return readMovie(userId, id);
}
