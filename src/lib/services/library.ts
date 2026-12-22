import "server-only";

import {
  isUniqueConstraintError,
  toServiceFailure,
  type ServiceResult,
} from "@/lib/action-result";
import { logger } from "@/lib/logger";
import { movieStatusTargets, watchedAtFor } from "@/lib/movie-status";
import { cacheNewMovie, syncMovieFromTmdb } from "@/lib/movies";
import { prisma } from "@/lib/prisma";
import {
  isEpisodeId,
  isSeasonNumber,
  isTmdbMovieId,
  isTmdbShowId,
} from "@/lib/show-id";
import { cacheNewShow, refreshShowDeduped, syncShowFromTmdb } from "@/lib/shows";
import { isMovieStatus, type MovieStatus } from "@/lib/types";

// The Library: which shows and movies an account tracks, and what it has
// watched. The one implementation behind the web's server actions
// (`app/actions.ts`) and, later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// Prisma call on an account's rows is scoped by `userId` — a forgotten filter
// leaks another account's data on a read, or corrupts it on a write.
//
// Refreshing the web's cache is the caller's job. Where a success can mean
// "it was already so", the result says which with `changed`.

const NO_SHOW_ID = {
  ok: false,
  code: "invalid",
  error: "Missing show id.",
} as const;

const NO_MOVIE_ID = {
  ok: false,
  code: "invalid",
  error: "Missing movie id.",
} as const;

const NO_EPISODE_ID = {
  ok: false,
  code: "invalid",
  error: "Missing episode id.",
} as const;

const BAD_CHANGE = {
  ok: false,
  code: "invalid",
  error: "That change isn't available.",
} as const;

// `regex.test` coerces a number to a string, so the type is checked first.
const isShowId = (id: unknown) => typeof id === "string" && isTmdbShowId(id);
const isMovieId = (id: unknown) => typeof id === "string" && isTmdbMovieId(id);

// ---------------------------------------------------------------------------
// Tracking
//
// There is only one way a show enters your lists: the "+" button puts it on the
// watchlist. It graduates to "watching" on its own the moment you mark any
// episode watched — which is the point at which "watching" becomes true.
// ---------------------------------------------------------------------------

/** Adds a show to the watchlist, caching it from TMDB on the way in. */
export async function addToWatchlist(
  userId: string,
  tmdbShowId: string,
): Promise<ServiceResult<{ changed: boolean }>> {
  // Actions are POST-able directly, so this is an entry point for untrusted
  // input regardless of what the UI sends. The id reaches a TMDB request path
  // from here, via syncShowFromTmdb.
  if (!isShowId(tmdbShowId)) return NO_SHOW_ID;

  try {
    const existing = await prisma.trackedShow.findUnique({
      where: { userId_showId: { userId, showId: tmdbShowId } },
      select: { id: true },
    });

    // Already tracked — don't demote a show you're watching back to the
    // watchlist just because the button was pressed again.
    if (existing) return { ok: true, changed: false };

    // A show another account already cached is only re-synced; one nothing
    // holds yet counts against this account's hourly allowance.
    const cached = await prisma.show.findUnique({
      where: { id: tmdbShowId },
      select: { id: true },
    });

    if (cached) await syncShowFromTmdb(tmdbShowId);
    else await cacheNewShow(tmdbShowId, userId);

    await prisma.trackedShow.create({
      data: { userId, showId: tmdbShowId, status: "watchlist" },
    });
  } catch (error) {
    // The check above and this create aren't atomic, so a double-click can
    // lose the race and hit the unique constraint. The show is tracked either
    // way, which is all the caller asked for — reporting "something went
    // wrong" for a successful add is the actual bug.
    if (isUniqueConstraintError(error)) return { ok: true, changed: false };

    return toServiceFailure(error);
  }

  return { ok: true, changed: true };
}

/** Removes a show from your lists. The cached show/episode rows stay. */
export async function removeShow(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  // Never reaches TMDB, but the guard holds the invariant uniformly: every
  // showId an action accepts is an id, not just the ones that hit the network.
  // Real rows can't have a non-id key, so this rejects nothing legitimate.
  if (!isShowId(showId)) return NO_SHOW_ID;

  try {
    // `userId` is what keeps this from removing the show for everyone who
    // tracks it. In v1 the filter was incidentally unique; now it is the only
    // thing scoping the delete.
    await prisma.trackedShow.deleteMany({ where: { userId, showId } });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Movies
//
// A movie has no progress to protect, so every status can reach every other and
// "watched" is just a status — there is no separate mark-watched action.
// ---------------------------------------------------------------------------

/**
 * Caches a movie from TMDB, then creates the caller's row with `status`.
 *
 * Shared by "+" and by setting a status on a movie that isn't tracked yet. A
 * movie another account already cached is only re-synced; one nothing holds yet
 * counts against this account's hourly movie allowance. Throws on failure, so
 * the caller's `try` decides how that reads.
 */
async function cacheAndTrackMovie(
  userId: string,
  movieId: string,
  status: MovieStatus,
): Promise<void> {
  const cached = await prisma.movie.findUnique({
    where: { id: movieId },
    select: { id: true },
  });

  if (cached) await syncMovieFromTmdb(movieId);
  else await cacheNewMovie(movieId, userId);

  await prisma.trackedMovie.create({
    data: { userId, movieId, status, watchedAt: watchedAtFor(status, new Date()) },
  });
}

/** Adds a movie to the watchlist, caching it from TMDB on the way in. */
export async function addMovieToWatchlist(
  userId: string,
  tmdbMovieId: string,
): Promise<ServiceResult<{ changed: boolean }>> {
  // POST-able directly, and the id reaches a TMDB request path from here.
  if (!isMovieId(tmdbMovieId)) return NO_MOVIE_ID;

  try {
    const existing = await prisma.trackedMovie.findUnique({
      where: { userId_movieId: { userId, movieId: tmdbMovieId } },
      select: { id: true },
    });

    // Already tracked — don't demote a watched movie back to the watchlist.
    if (existing) return { ok: true, changed: false };

    await cacheAndTrackMovie(userId, tmdbMovieId, "watchlist");
  } catch (error) {
    // A double-click can lose the race to the unique constraint; the movie is
    // tracked either way, which is all the caller asked for.
    if (isUniqueConstraintError(error)) return { ok: true, changed: false };

    return toServiceFailure(error);
  }

  return { ok: true, changed: true };
}

/**
 * Moves a movie to `status`, including "watched" from a movie that isn't
 * tracked yet. The allowed moves are `movieStatusTargets`; anything else,
 * including the status it is already in, is refused.
 */
export async function setMovieStatus(
  userId: string,
  movieId: string,
  status: MovieStatus,
): Promise<ServiceResult<{ changed: boolean }>> {
  // Both arguments are untrusted: the id reaches TMDB, and a status outside
  // the three would be written to the row as-is.
  if (!isMovieId(movieId)) return NO_MOVIE_ID;
  if (!isMovieStatus(status)) return BAD_CHANGE;

  try {
    const existing = await prisma.trackedMovie.findUnique({
      where: { userId_movieId: { userId, movieId } },
      select: { status: true },
    });

    const current = (existing?.status ?? null) as MovieStatus | null;
    if (!movieStatusTargets(current).includes(status)) {
      return { ...BAD_CHANGE, code: "not_allowed" };
    }

    if (existing) {
      // `updateMany` so a row removed in another tab is a no-op rather than a
      // thrown P2025; userId scopes it to the caller.
      await prisma.trackedMovie.updateMany({
        where: { userId, movieId },
        data: {
          status,
          watchedAt: watchedAtFor(status, new Date()),
          // A rating belongs to a watched movie: leaving "watched" drops it,
          // and moving to "watched" doesn't touch it.
          ...(status === "watched" ? {} : { rating: null }),
        },
      });
    } else {
      await cacheAndTrackMovie(userId, movieId, status);
    }
  } catch (error) {
    // Lost the double-click race: the row exists, so the movie is tracked.
    if (isUniqueConstraintError(error)) return { ok: true, changed: false };

    return toServiceFailure(error);
  }

  return { ok: true, changed: true };
}

/** Removes a movie from your lists. The cached movie row stays. */
export async function removeMovie(
  userId: string,
  movieId: string,
): Promise<ServiceResult> {
  if (!isMovieId(movieId)) return NO_MOVIE_ID;

  try {
    // `userId` is the only thing keeping this from removing the movie for
    // everyone who tracks it.
    await prisma.trackedMovie.deleteMany({
      where: { userId, movieId },
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Watch progress
// ---------------------------------------------------------------------------

/**
 * Marks an episode watched and promotes its show to "watching".
 *
 * The promotion also covers shows that were never added at all: marking an
 * episode watched is a clearer statement of intent than pressing "+", so it
 * creates the tracked row rather than silently recording progress for a show
 * that appears on no list.
 *
 * It also un-pauses. Watching an episode of a paused show is the clearest
 * possible signal you've picked it back up, so there's no separate "resume"
 * action to find.
 */
export async function markEpisodeWatched(
  userId: string,
  episodeId: string,
): Promise<ServiceResult> {
  if (!isEpisodeId(episodeId)) return NO_EPISODE_ID;

  try {
    const episode = await prisma.episode.findUnique({
      where: { id: episodeId },
      select: { showId: true },
    });

    if (!episode) {
      return { ok: false, code: "not_found", error: "Unknown episode." };
    }

    // Concurrent, because they touch different rows and neither reads what the
    // other writes. Turso is a network hop per statement, and this is the most
    // tapped action in the app.
    //
    // The ordering that *does* matter is `previous` versus the upsert below:
    // it exists to spot a show coming back from paused or stopped, and the
    // upsert overwrites exactly the status it reads. Reading it after would
    // report every resumed show as already "watching" and the log would
    // silently stop firing — so it stays here, before the write.
    const [, previous] = await Promise.all([
      prisma.watchedEpisode.upsert({
        where: { userId_episodeId: { userId, episodeId } },
        create: { userId, episodeId },
        update: {},
      }),
      prisma.trackedShow.findUnique({
        where: { userId_showId: { userId, showId: episode.showId } },
        select: { status: true },
      }),
    ]);

    await prisma.trackedShow.upsert({
      where: { userId_showId: { userId, showId: episode.showId } },
      create: { userId, showId: episode.showId, status: "watching" },
      update: { status: "watching" },
    });

    if (previous?.status === "paused" || previous?.status === "stopped") {
      logger.info("show.resumed", {
        userId,
        showId: episode.showId,
        via: "watched_episode",
        from: previous.status,
      });
    }

  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Drops a show back to the watchlist once it has no watched episodes left.
 *
 * This is the exact inverse of the promotion rule: "watching" means at least
 * one episode watched, so undoing the last one has to undo the move as well.
 * Without it, marking an episode by mistake left the show stuck under Watching
 * with zero progress and no way back short of removing and re-adding it.
 *
 * Shows already on the watchlist are untouched, and a show that isn't tracked
 * at all is left alone rather than being added.
 */
async function demoteIfNothingWatched(userId: string, showId: string) {
  const remaining = await prisma.watchedEpisode.count({
    where: { userId, episode: { showId } },
  });

  if (remaining > 0) return;

  // Scoped to "watching" on purpose. A paused show with no watched episodes
  // left is a contradiction anyway, but silently moving it would undo an
  // explicit choice the user made — leave their decision alone.
  const { count } = await prisma.trackedShow.updateMany({
    where: { userId, showId, status: "watching" },
    data: { status: "watchlist" },
  });

  if (count > 0) logger.info("show.demoted_to_watchlist", { userId, showId });
}

/**
 * Sets a started show aside without losing its history.
 *
 * `paused` and `stopped` differ only in intent — coming back versus not — but
 * that intent is the whole point: it's what makes the two lists worth scanning
 * separately months later.
 *
 * Only meaningful from "watching" (or from the other set-aside state, so you
 * can change your mind about which one it is). Setting aside something never
 * started is what the watchlist already is, and doing it to an untracked show
 * would create a tracked row for something never added.
 */
async function setAside(
  userId: string,
  showId: string,
  status: "paused" | "stopped",
): Promise<ServiceResult> {
  // Same uniform-invariant guard as removeShow.
  if (!isShowId(showId)) return NO_SHOW_ID;

  const other = status === "paused" ? "stopped" : "paused";

  try {
    const { count } = await prisma.trackedShow.updateMany({
      where: { userId, showId, status: { in: ["watching", other] } },
      data: { status },
    });

    if (count === 0) {
      return {
        ok: false,
        code: "not_allowed",
        error: "Only a show you've started can be set aside.",
      };
    }

    logger.info(`show.${status}`, { userId, showId });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * How recently a show can have been synced before a manual refresh declines to
 * do it again.
 *
 * This is the rate limit as well as the answer. `syncShowFromTmdb` is the most
 * expensive thing in the app — a request per season, then hundreds of writes —
 * and a server action is POST-able directly, so *something* has to bound it;
 * a cooldown that doubles as "you're already up to date" costs no extra
 * infrastructure and no extra table.
 *
 * Note `lastSynced` is global rather than per-user: the Show/Episode cache is
 * shared. If someone else refreshed the same show two minutes ago, this
 * returns success without fetching, which is correct — the data really is
 * fresh — but it is worth knowing before it reads as a bug.
 */
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

/**
 * Re-syncs one show from TMDB, on demand.
 *
 * The cron visits tracked shows daily and `ensureShowCached` re-syncs an
 * untracked one on view once it is a day stale; neither is something the reader
 * can ask for. This is, and it is the only path that blocks on the result.
 *
 * Success is decided by whether `lastSynced` moved, not by catching an error.
 * `refreshShowDeduped` never rejects, and a sync that lost the primary-key race
 * against another instance still left the timestamp advanced — treating that as
 * a failure would report "couldn't reach TMDB" for a refresh that worked.
 */
export async function refreshShow(
  userId: string,
  showId: string,
): Promise<ServiceResult<{ changed: boolean }>> {
  // Same uniform-invariant guard as removeShow. This one does reach TMDB.
  if (!isShowId(showId)) return NO_SHOW_ID;

  try {
    const before = await prisma.show.findUnique({
      where: { id: showId },
      select: { lastSynced: true },
    });

    // Nothing cached means nothing to refresh — opening the show is what
    // fetches it in the first place.
    if (!before) {
      return { ok: false, code: "not_found", error: "Unknown show." };
    }

    if (Date.now() - before.lastSynced.getTime() < REFRESH_COOLDOWN_MS) {
      return { ok: true, changed: false };
    }

    await refreshShowDeduped(showId);

    const refreshed = await prisma.show.findUnique({
      where: { id: showId },
      select: { lastSynced: true },
    });

    if (refreshed?.lastSynced.getTime() === before.lastSynced.getTime()) {
      logger.warn("show.refresh_failed", { userId, showId });
      return {
        ok: false,
        code: "upstream",
        error: "Couldn't reach TMDB. Please try again.",
      };
    }

    logger.info("show.refreshed", { userId, showId });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true, changed: true };
}

/** Set aside, meaning to come back to it. */
export async function pauseShow(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  return setAside(userId, showId, "paused");
}

/** Set aside for good. */
export async function stopShow(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  return setAside(userId, showId, "stopped");
}

/**
 * Puts a paused or stopped show back on the watching list without marking
 * anything watched — resuming a show you're behind on shouldn't require
 * pretending you've seen an episode.
 */
export async function resumeShow(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  // Same uniform-invariant guard as removeShow.
  if (!isShowId(showId)) return NO_SHOW_ID;

  try {
    const { count } = await prisma.trackedShow.updateMany({
      where: { userId, showId, status: { in: ["paused", "stopped"] } },
      data: { status: "watching" },
    });

    if (count === 0) {
      return {
        ok: false,
        code: "not_allowed",
        error: "That show isn't paused or stopped.",
      };
    }

    logger.info("show.resumed", { userId, showId, via: "explicit" });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Unmarks an episode, and returns the show to the watchlist if that was the
 * last watched episode.
 */
export async function unmarkEpisodeWatched(
  userId: string,
  episodeId: string,
): Promise<ServiceResult> {
  // An object here would reach the filters below as a filter, not an id.
  if (!isEpisodeId(episodeId)) return NO_EPISODE_ID;

  try {
    // Independent: the delete is keyed by user and episode id, so it doesn't
    // need the lookup's answer. Only the demotion check that follows does.
    const [episode] = await Promise.all([
      prisma.episode.findUnique({
        where: { id: episodeId },
        select: { showId: true },
      }),
      prisma.watchedEpisode.deleteMany({
        where: { userId, episodeId },
      }),
    ]);

    if (episode) await demoteIfNothingWatched(userId, episode.showId);

  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Marks every already-aired episode of a season watched, or clears them all. */
export async function setSeasonWatched(
  userId: string,
  showId: string,
  seasonNumber: number,
  watched: boolean,
): Promise<ServiceResult> {
  // Same uniform-invariant guard as removeShow.
  if (!isShowId(showId)) return NO_SHOW_ID;
  if (!isSeasonNumber(seasonNumber)) {
    return { ok: false, code: "invalid", error: "Missing season number." };
  }
  // Anything truthy would mark the season, and anything falsy would clear it.
  if (typeof watched !== "boolean") return BAD_CHANGE;

  try {
    // The caller's own watch marks come back with the episodes rather than in
    // a second query — which is what the separate "already watched" read below
    // used to be. Scoped by userId, or it would carry everyone's marks and
    // decide there was nothing left to insert.
    const episodes = await prisma.episode.findMany({
      where: {
        showId,
        seasonNumber,
        airDate: { not: null, lte: new Date() },
      },
      select: {
        id: true,
        watched: { where: { userId }, select: { id: true } },
      },
    });

    const episodeIds = episodes.map((episode) => episode.id);

    if (watched) {
      // SQLite doesn't support `skipDuplicates`, so filter out the episodes
      // that are already marked instead of relying on conflict handling.
      const missing = episodes
        .filter((episode) => episode.watched.length === 0)
        .map((episode) => episode.id);

      // Concurrent rather than sequential: different rows, and neither reads
      // the other. Not a `$transaction` — the insert tolerates a lost race and
      // the promotion must survive one, but a transaction would roll the
      // promotion back along with it.
      await Promise.all([
        // Same race as addToWatchlist: another click can mark an episode
        // between the read above and this insert. The season ends up fully
        // marked either way, so a lost race isn't a failure worth reporting.
        missing.length > 0
          ? prisma.watchedEpisode
              .createMany({
                data: missing.map((episodeId) => ({
                  userId,
                  episodeId,
                })),
              })
              .catch((error) => {
                if (!isUniqueConstraintError(error)) throw error;
              })
          : null,

        // Same promotion rule as marking a single episode.
        episodeIds.length > 0
          ? prisma.trackedShow.upsert({
              where: { userId_showId: { userId, showId } },
              create: { userId, showId, status: "watching" },
              update: { status: "watching" },
            })
          : null,
      ]);
    } else {
      await prisma.watchedEpisode.deleteMany({
        where: { userId, episodeId: { in: episodeIds } },
      });

      // Same rule as unmarking a single episode.
      await demoteIfNothingWatched(userId, showId);
    }
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
