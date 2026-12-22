import "server-only";

import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import { prisma } from "@/lib/prisma";
import { isRating } from "@/lib/ratings";
import { isEpisodeId, isTmdbMovieId } from "@/lib/show-id";

// Rating a watched movie or episode: the one implementation behind the web's
// server actions (`app/rating-actions.ts`) and, later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// Prisma call is scoped by `userId`. Refreshing the web's cache is the
// caller's job.
//
// Rating never creates a record. Only an existing watched row can carry a
// rating, so "rate" can't be used to mark something watched; and a rating goes
// away with the watched mark (see `setMovieStatus`, `unmarkEpisodeWatched` and
// `setSeasonWatched` in `app/actions.ts`).

const NOT_WATCHED = {
  ok: false,
  code: "not_allowed",
  error: "Mark it watched first.",
} as const;

const BAD_RATING = {
  ok: false,
  code: "invalid",
  error: "That rating isn't available.",
} as const;

/** `null` clears a rating; anything else must be a whole number 1 to 10. */
function isRatingOrNull(value: unknown): value is number | null {
  return value === null || isRating(value);
}

/**
 * Sets or clears (null) the user's rating of a movie they have watched.
 * Refuses a movie that isn't tracked as watched; never creates a row.
 */
export async function rateMovie(
  userId: string,
  movieId: string,
  rating: number | null,
): Promise<ServiceResult> {
  // `regex.test` coerces a number to a string, so the type is checked first.
  if (typeof movieId !== "string" || !isTmdbMovieId(movieId)) {
    return { ok: false, code: "invalid", error: "Missing movie id." };
  }
  if (!isRatingOrNull(rating)) return BAD_RATING;

  try {
    const existing = await prisma.trackedMovie.findUnique({
      where: { userId_movieId: { userId, movieId } },
      select: { status: true },
    });
    if (!existing || existing.status !== "watched") return NOT_WATCHED;

    // `updateMany` so a row removed in another tab is a refusal rather than a
    // thrown P2025; the status filter re-checks what was read above.
    const { count } = await prisma.trackedMovie.updateMany({
      where: { userId, movieId, status: "watched" },
      data: { rating },
    });
    if (count === 0) return NOT_WATCHED;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Sets or clears (null) the user's rating of an episode they have watched.
 * An unwatched episode, an unknown id and another account's watched episode
 * all get the same refusal, code included, so nothing is leaked; never creates
 * a row.
 */
export async function rateEpisode(
  userId: string,
  episodeId: string,
  rating: number | null,
): Promise<ServiceResult> {
  if (!isEpisodeId(episodeId)) {
    return { ok: false, code: "invalid", error: "Missing episode id." };
  }
  if (!isRatingOrNull(rating)) return BAD_RATING;

  try {
    const { count } = await prisma.watchedEpisode.updateMany({
      where: { userId, episodeId },
      data: { rating },
    });
    if (count === 0) return NOT_WATCHED;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
