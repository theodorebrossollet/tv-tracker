import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import { prisma } from "@/lib/prisma";
import { MAX_PAST_RUNS, MAX_PAST_WATCHES } from "@/lib/rewatch";
import { isTmdbMovieId, isTmdbShowId } from "@/lib/show-id";

// Watching a show or movie again, and wiping a title's history: the one
// implementation behind the web's server actions (`app/rewatch-actions.ts`)
// and, later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// statement is scoped by `userId`. Refreshing the web's cache is the caller's
// job.

const NOTHING = {
  ok: false,
  code: "not_allowed",
  error: "Nothing to start over.",
} as const;

const RUN_LIMIT = {
  ok: false,
  code: "limited",
  error: `This show has reached the limit of ${MAX_PAST_RUNS} past runs.`,
} as const;

/**
 * Archives the user's current run of a show and clears it, so the show reads
 * as unwatched again and is back in Watching.
 *
 * Four raw statements in ONE array-form `$transaction` (the form `clearAllData`
 * uses; it runs as a single batch on the libSQL adapter), so the copy and the
 * delete see the same rows and a watch mark made mid-restart can never be
 * deleted without having been archived. Raw because the archive is an
 * INSERT ... SELECT, which Prisma cannot express; the run id is generated here
 * and referenced by value, which is what lets the statements be independent.
 *
 * The reads above the transaction are only for friendly messages and a fast
 * path: a concurrent call, or an unmark of the last episode, can invalidate
 * them before the write runs. So the ShowRun insert is itself conditional in
 * SQL (something is watched AND fewer than MAX_PAST_RUNS runs exist), and the
 * other three statements run only if that row exists. Two racing calls
 * therefore produce one run, and a restart with nothing to archive is a no-op
 * rather than an empty run that counts toward the cap. `runNumber` is computed
 * in SQL inside the same transaction; writes are serialized, so the unique
 * constraint is only a backstop.
 *
 * `watchedAt` is copied as stored (ISO text); the one date written here is
 * bound as a JS `Date`, the format Prisma and the driver agree on.
 */
export async function startShowOver(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  // `regex.test` coerces a number to a string, so the type is checked first.
  if (typeof showId !== "string" || !isTmdbShowId(showId)) {
    return { ok: false, code: "invalid", error: "Missing show id." };
  }

  try {
    const tracked = await prisma.trackedShow.findUnique({
      where: { userId_showId: { userId, showId } },
      select: { showId: true },
    });
    if (!tracked) {
      return {
        ok: false,
        code: "not_found",
        error: "Show isn't on your lists.",
      };
    }

    const [watched, pastRuns] = await Promise.all([
      prisma.watchedEpisode.count({
        where: { userId, episode: { showId } },
      }),
      prisma.showRun.count({ where: { userId, showId } }),
    ]);
    if (watched === 0) return NOTHING;
    if (pastRuns >= MAX_PAST_RUNS) return RUN_LIMIT;

    const runId = crypto.randomUUID();
    const archivedAt = new Date();

    const ran = Prisma.sql`EXISTS (SELECT 1 FROM "ShowRun" WHERE "id" = ${runId})`;
    const [inserted] = await prisma.$transaction([
      prisma.$executeRaw`
        INSERT INTO "ShowRun" ("id", "userId", "showId", "runNumber", "archivedAt")
        SELECT ${runId}, ${userId}, ${showId}, n, ${archivedAt}
        FROM (
          SELECT COALESCE(MAX("runNumber"), 0) + 1 AS n, COUNT(*) AS c
          FROM "ShowRun"
          WHERE "userId" = ${userId} AND "showId" = ${showId}
        )
        WHERE c < ${MAX_PAST_RUNS}
          AND EXISTS (
            SELECT 1 FROM "WatchedEpisode" w
            JOIN "Episode" e ON e."id" = w."episodeId"
            WHERE w."userId" = ${userId} AND e."showId" = ${showId}
          )
      `,
      prisma.$executeRaw`
        INSERT INTO "ArchivedEpisodeWatch" ("id", "runId", "episodeId", "watchedAt", "rating")
        SELECT lower(hex(randomblob(16))), ${runId}, w."episodeId", w."watchedAt", w."rating"
        FROM "WatchedEpisode" w
        JOIN "Episode" e ON e."id" = w."episodeId"
        WHERE w."userId" = ${userId} AND e."showId" = ${showId}
          AND ${ran}
      `,
      prisma.$executeRaw`
        DELETE FROM "WatchedEpisode"
        WHERE "userId" = ${userId}
          AND "episodeId" IN (SELECT "id" FROM "Episode" WHERE "showId" = ${showId})
          AND ${ran}
      `,
      prisma.$executeRaw`
        UPDATE "TrackedShow" SET "status" = 'watching'
        WHERE "userId" = ${userId} AND "showId" = ${showId}
          AND ${ran}
      `,
    ]);

    if (inserted === 0) {
      // Lost a race after the reads above. Tell the two causes apart.
      const left = await prisma.watchedEpisode.count({
        where: { userId, episode: { showId } },
      });
      return left === 0 ? NOTHING : RUN_LIMIT;
    }
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

const MARK_WATCHED_FIRST = {
  ok: false,
  code: "not_allowed",
  error: "Mark it watched first.",
} as const;

const WATCH_LIMIT = {
  ok: false,
  code: "limited",
  error: `This movie has reached the limit of ${MAX_PAST_WATCHES} past watches.`,
} as const;

/**
 * Archives the user's current watch of a movie and starts a new one: the
 * date and rating move to `PastMovieWatch`, and the tracked row gets
 * `watchedAt = now` and no rating. The status stays `watched`.
 *
 * Same shape as `startShowOver`: the reads above the transaction are only for
 * friendly messages, the archive INSERT is itself conditional in SQL (still
 * watched AND fewer than MAX_PAST_WATCHES past watches), and the UPDATE runs
 * only if that archive row exists, so a racing call, a status change or the
 * cap can never clear a watch without it having been archived. Both statements
 * are in ONE array-form `$transaction`. Dates written here are bound as JS
 * `Date`s; the archived `watchedAt` is copied as stored.
 */
export async function watchMovieAgain(
  userId: string,
  movieId: string,
): Promise<ServiceResult> {
  // `regex.test` coerces a number to a string, so the type is checked first.
  if (typeof movieId !== "string" || !isTmdbMovieId(movieId)) {
    return { ok: false, code: "invalid", error: "Missing movie id." };
  }

  try {
    const [tracked, past] = await Promise.all([
      prisma.trackedMovie.findUnique({
        where: { userId_movieId: { userId, movieId } },
        select: { status: true },
      }),
      prisma.pastMovieWatch.count({ where: { userId, movieId } }),
    ]);
    if (!tracked || tracked.status !== "watched") return MARK_WATCHED_FIRST;
    if (past >= MAX_PAST_WATCHES) return WATCH_LIMIT;

    const pastId = crypto.randomUUID();
    const now = new Date();

    const [inserted] = await prisma.$transaction([
      prisma.$executeRaw`
        INSERT INTO "PastMovieWatch" ("id", "userId", "movieId", "watchedAt", "rating", "archivedAt")
        SELECT ${pastId}, "userId", "movieId", COALESCE("watchedAt", "addedAt"), "rating", ${now}
        FROM "TrackedMovie"
        WHERE "userId" = ${userId} AND "movieId" = ${movieId}
          AND "status" = 'watched'
          AND (
            SELECT COUNT(*) FROM "PastMovieWatch"
            WHERE "userId" = ${userId} AND "movieId" = ${movieId}
          ) < ${MAX_PAST_WATCHES}
      `,
      prisma.$executeRaw`
        UPDATE "TrackedMovie" SET "watchedAt" = ${now}, "rating" = NULL
        WHERE "userId" = ${userId} AND "movieId" = ${movieId}
          AND "status" = 'watched'
          AND EXISTS (SELECT 1 FROM "PastMovieWatch" WHERE "id" = ${pastId})
      `,
    ]);

    if (inserted === 0) {
      // Lost a race after the reads above. Tell the two causes apart.
      const again = await prisma.trackedMovie.findUnique({
        where: { userId_movieId: { userId, movieId } },
        select: { status: true },
      });
      if (!again || again.status !== "watched") return MARK_WATCHED_FIRST;
      return WATCH_LIMIT;
    }
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

const RESET_NOTHING = {
  ok: false,
  code: "not_allowed",
  error: "Nothing to reset.",
} as const;

/**
 * Permanently deletes the user's whole history of one show: the current
 * watches (their ratings live on those rows), every archived run (its
 * `ArchivedEpisodeWatch` rows go by the `onDelete: Cascade` on `runId`), and
 * moves a `watching` show back to the watchlist, since nothing is watched any
 * more. Paused, stopped and watchlist shows keep their status, and an untracked
 * show simply has no row to update, so this works whether or not it is tracked.
 *
 * Three Prisma statements in ONE array-form `$transaction`. Unlike the restart,
 * nothing needs to be conditional in SQL: deletes are idempotent, so a double
 * submit or a race is harmless (the second call finds nothing and is refused).
 * The read above is only for that friendly refusal. Every statement carries
 * `userId`, because the Show and Episode rows are shared between accounts and
 * another account's marks, runs and archive on the same show must survive.
 */
export async function resetShowHistory(
  userId: string,
  showId: string,
): Promise<ServiceResult> {
  // `regex.test` coerces a number to a string, so the type is checked first.
  if (typeof showId !== "string" || !isTmdbShowId(showId)) {
    return { ok: false, code: "invalid", error: "Missing show id." };
  }

  try {
    const [watched, runs] = await Promise.all([
      prisma.watchedEpisode.count({
        where: { userId, episode: { showId } },
      }),
      prisma.showRun.count({ where: { userId, showId } }),
    ]);
    if (watched === 0 && runs === 0) return RESET_NOTHING;

    await prisma.$transaction([
      prisma.showRun.deleteMany({ where: { userId, showId } }),
      prisma.watchedEpisode.deleteMany({
        where: { userId, episode: { showId } },
      }),
      prisma.trackedShow.updateMany({
        where: { userId, showId, status: "watching" },
        data: { status: "watchlist" },
      }),
    ]);
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Permanently deletes the user's whole history of one movie: every past
 * watch, and, when the movie is currently `watched`, the current watch too —
 * the row goes back to the watchlist with no date and no rating. Other statuses
 * are left as they are, and an untracked movie with past watches only loses
 * them. Same shape and reasoning as `resetShowHistory`: ONE array-form
 * `$transaction`, idempotent, every statement scoped by `userId`.
 */
export async function resetMovieHistory(
  userId: string,
  movieId: string,
): Promise<ServiceResult> {
  // `regex.test` coerces a number to a string, so the type is checked first.
  if (typeof movieId !== "string" || !isTmdbMovieId(movieId)) {
    return { ok: false, code: "invalid", error: "Missing movie id." };
  }

  try {
    const [tracked, past] = await Promise.all([
      prisma.trackedMovie.findUnique({
        where: { userId_movieId: { userId, movieId } },
        select: { status: true },
      }),
      prisma.pastMovieWatch.count({ where: { userId, movieId } }),
    ]);
    if (tracked?.status !== "watched" && past === 0) return RESET_NOTHING;

    await prisma.$transaction([
      prisma.pastMovieWatch.deleteMany({ where: { userId, movieId } }),
      prisma.trackedMovie.updateMany({
        where: { userId, movieId, status: "watched" },
        data: { status: "watchlist", watchedAt: null, rating: null },
      }),
    ]);
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
