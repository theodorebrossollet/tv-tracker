import "server-only";

import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import {
  isSuggestionKind,
  MAX_DISMISSED,
  type SuggestionKind,
} from "@/lib/discover-limits";
import type { CardDetails } from "@/lib/discover-types";
import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/shows";
import { isTmdbMovieId, isTmdbShowId } from "@/lib/show-id";
import {
  getMovieDetails,
  getMovieExtras,
  getMovieWatchProviders,
  getShowCast,
  getShowDetails,
  getShowTrailer,
  getWatchProviders,
  type CountryAvailability,
} from "@/lib/tmdb";

// Discover's writes and a card's details: the one implementation behind the
// web's server actions (`app/discover-actions.ts`) and, later, the iPhone app's
// API. Building the deck itself is `lib/discover.ts`.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// Prisma call is scoped by `userId`. Refreshing the web's cache is the
// caller's job.

/** Longer than any real TMDB id; bounds what a direct POST can store. */
const MAX_ID_LENGTH = 12;

const BAD_KIND = {
  ok: false,
  code: "invalid",
  error: "Unknown suggestion type.",
} as const;

const BAD_ID = {
  ok: false,
  code: "invalid",
  error: "Invalid title id.",
} as const;

/** `regex.test` coerces a number to a string, so the type is checked first. */
function isTitleId(kind: SuggestionKind, id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length <= MAX_ID_LENGTH &&
    (kind === "movie" ? isTmdbMovieId(id) : isTmdbShowId(id))
  );
}

/**
 * "Never suggest this again." Swiping left calls this and nothing else: the
 * title's real status is untouched. A repeat is a no-op.
 */
export async function dismissSuggestion(
  userId: string,
  kind: string,
  tmdbId: string,
): Promise<ServiceResult> {
  if (!isSuggestionKind(kind)) return BAD_KIND;
  if (!isTitleId(kind, tmdbId)) return BAD_ID;

  try {
    const count = await prisma.dismissedSuggestion.count({
      where: { userId },
    });
    if (count >= MAX_DISMISSED) {
      return {
        ok: false,
        code: "limited",
        error: "Too many hidden suggestions. Show some again in Settings.",
      };
    }

    await prisma.dismissedSuggestion.upsert({
      where: { userId_kind_tmdbId: { userId, kind, tmdbId } },
      create: { userId, kind, tmdbId },
      update: {},
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Brings every hidden suggestion back, for this user only. */
export async function resetDismissedSuggestions(
  userId: string,
): Promise<ServiceResult<{ count: number }>> {
  let count: number;
  try {
    ({ count } = await prisma.dismissedSuggestion.deleteMany({
      where: { userId },
    }));
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true, count };
}

/**
 * A card's streaming line is a nicety: if TMDB can't answer it, the rest of the
 * card's details still load, just without that line.
 */
async function streamingFor(
  lookup: Promise<CountryAvailability[]>,
): Promise<CountryAvailability[]> {
  try {
    return await lookup;
  } catch {
    return [];
  }
}

/**
 * The lazily loaded detail on a card: overview, genres, runtime, cast, trailer
 * and where it streams. Read-only, but callers must still gate it: it spends TMDB
 * requests on the user's behalf. A TMDB failure is a result, never a throw.
 */
export async function loadCardDetails(
  userId: string,
  kind: string,
  id: string,
): Promise<ServiceResult<{ details: CardDetails }>> {
  if (!isSuggestionKind(kind)) return BAD_KIND;
  if (!isTitleId(kind, id)) return BAD_ID;

  try {
    const { country } = await getSettings(userId);

    if (kind === "movie") {
      const [extras, movie, availability] = await Promise.all([
        getMovieExtras(id),
        getMovieDetails(id),
        country ? streamingFor(getMovieWatchProviders(id)) : [],
      ]);
      const here = availability.find((entry) => entry.code === country);
      return {
        ok: true,
        details: {
          overview: movie.overview,
          genres: movie.genres,
          runtime: movie.runtime,
          cast: extras.cast.map(({ id, name, character }) => ({
            id,
            name,
            character,
          })),
          trailerKey: extras.trailer?.key ?? null,
          providers: here?.flatrate.map((provider) => provider.name) ?? [],
        },
      };
    }

    const [show, cast, trailer, availability] = await Promise.all([
      getShowDetails(id),
      getShowCast(id),
      getShowTrailer(id),
      country ? streamingFor(getWatchProviders(id)) : [],
    ]);
    const here = availability.find((entry) => entry.code === country);
    return {
      ok: true,
      details: {
        overview: show.overview,
        genres: show.genres,
        runtime: null,
        cast: cast.map(({ id, name, character }) => ({ id, name, character })),
        trailerKey: trailer?.key ?? null,
        providers: here?.flatrate.map((provider) => provider.name) ?? [],
      },
    };
  } catch (error) {
    // The code says what went wrong; the card only ever says it couldn't load.
    return { ...toServiceFailure(error), error: "Couldn't load details." };
  }
}
