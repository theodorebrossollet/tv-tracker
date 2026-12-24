import "server-only";

import { cache } from "react";

import { Prisma } from "@/generated/prisma/client";
import { easternDateKey, hasSeriesEnded } from "@/lib/format";
import { isListItemWatched, type ListKind } from "@/lib/lists";
import { describeError, logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { seasonAverage, showAverage } from "@/lib/ratings";
import { ensureShowCached } from "@/lib/shows";
import { getMovieDetails, getMovieReleaseDates, TmdbError } from "@/lib/tmdb";
import type { MovieStatus, TrackStatus } from "@/lib/types";
import { airDay } from "@/lib/upcoming-days";
import { getUpcomingMovieCandidates } from "@/lib/upcoming-movies";

// Every function here takes a userId, and every read through `Show.tracked` or
// `Episode.watched` filters by it. Those two relations are lists now — one
// entry per user — so an unfiltered read silently returns other people's rows
// rather than failing. See docs/technical-design-v2.md section 5.
//
// Two of the reads below are raw SQL, which makes that rule manual rather than
// merely easy to forget: there is no `where: { userId }` to leave out, only a
// join condition to get wrong. Both carry `userId` as a bound parameter and
// `tests/isolation.test.ts` covers them. Read the note above
// `loadShowProgress` for why they aren't Prisma queries.
//
// **Dates bind as `Date`, never as epoch milliseconds.** `DateTime` columns are
// stored as ISO-8601 *text*, so `airDate <= ${Date.now()}` compares text to an
// integer, matches nothing at all, and reports every show as having nothing
// aired — with no error. A bound `Date` is serialised to the same format the
// column holds; verified exact at ±1ms either side of a boundary, against
// Prisma's own typed `lte` as the reference.

export interface TrackedShowSummary {
  showId: string;
  name: string;
  posterPath: string | null;
  /** 16:9 artwork for the Watching hero; null until the show is re-synced. */
  backdropPath: string | null;
  status: TrackStatus;
  /** Episodes that have already aired — the denominator for progress. */
  airedCount: number;
  watchedCount: number;
  /** Every aired episode watched. Drives the "hide finished shows" toggle. */
  fullyWatched: boolean;
  /** TMDB lifecycle, so "caught up" can be told apart from "series over". */
  showStatus: string | null;
  /** Most recent watch on this show, for ordering. Null if never watched. */
  lastWatchedAt: Date | null;
  /** Fallback ordering key for shows with no watch history yet. */
  addedAt: Date;
  /**
   * Mean of this account's per-season rating means; null when no episode is
   * rated. Computed in SQL, and kept equal to `getShowDetail`'s
   * `ratingAverage` by a parity test.
   */
  ratingAverage: number | null;
  nextUnwatched: {
    /**
     * Carried so the dashboard can mark this episode watched in place —
     * `markEpisodeWatched` is keyed by episode id, and without it the row
     * could only link to the show page.
     */
    id: string;
    seasonNumber: number;
    episodeNumber: number;
    name: string | null;
    /** Minutes, when TMDB knows it. */
    runtime: number | null;
    /** A frame from the episode, for the Continue watching thumbnail. */
    stillPath: string | null;
  } | null;
}

/**
 * Lists tracked shows with enough detail to render a card: poster, watch
 * progress, and the next episode to watch.
 *
 * Pass no status to get every tracked show — used by `getShowBuckets`, which
 * needs them all in order to apply precedence.
 */
export async function getTrackedShows(
  userId: string,
  status?: TrackStatus,
): Promise<TrackedShowSummary[]> {
  return summarise(userId, { status });
}

/** The same for one show; null when the account doesn't track it. */
export async function getTrackedShow(
  userId: string,
  showId: string,
): Promise<TrackedShowSummary | null> {
  return (await summarise(userId, { showId })).at(0) ?? null;
}

async function summarise(
  userId: string,
  only: { status?: TrackStatus; showId?: string },
): Promise<TrackedShowSummary[]> {
  const now = new Date();

  // Just the tracked rows and the show columns a card renders. No episodes:
  // everything derived from them is computed by the database below.
  const tracked = await prisma.trackedShow.findMany({
    where: { ...only, userId },
    orderBy: { addedAt: "desc" },
    select: {
      showId: true,
      status: true,
      addedAt: true,
      show: {
        select: { name: true, posterPath: true, backdropPath: true, status: true },
      },
    },
  });

  if (tracked.length === 0) return [];

  const showIds = tracked.map((entry) => entry.showId);

  // Independent, and neither reads the other's rows.
  const [progress, nextUp, ratings] = await Promise.all([
    loadShowProgress(userId, showIds, now),
    loadNextUnwatched(userId, showIds, now),
    loadShowRatings(userId, showIds),
  ]);

  const summaries = tracked.map((entry) => {
    // A show with no episode rows at all produces no group, so it has no entry
    // here — tracked-but-not-yet-synced is a real state, and it has to render
    // as zero rather than as undefined.
    const counts = progress.get(entry.showId);
    const airedCount = counts?.airedCount ?? 0;
    const watchedCount = counts?.watchedCount ?? 0;

    return {
      showId: entry.showId,
      name: entry.show.name,
      posterPath: entry.show.posterPath,
      backdropPath: entry.show.backdropPath,
      status: entry.status as TrackStatus,
      airedCount,
      watchedCount,
      fullyWatched: airedCount > 0 && watchedCount === airedCount,
      showStatus: entry.show.status,
      lastWatchedAt: counts?.lastWatchedAt ?? null,
      addedAt: entry.addedAt,
      ratingAverage: ratings.get(entry.showId) ?? null,
      nextUnwatched: nextUp.get(entry.showId) ?? null,
    };
  });

  return sortByActionability(summaries);
}

interface ShowProgress {
  airedCount: number;
  watchedCount: number;
  lastWatchedAt: Date | null;
}

/**
 * Per-show progress, computed by the database.
 *
 * This used to be a Node loop over every episode of every tracked show, which
 * is what made the payload grow with shows × episodes on every dashboard,
 * watchlist and archive render. Measured on a local file: 75ms → 13ms at 40
 * shows × 120 episodes, 358ms → 44ms at 80 × 250. Production is Turso over the
 * network, where the old shape also has to ship every one of those rows.
 *
 * The round-trip count is the other half. Prisma chunks a nested relation read
 * at 999 bind variables per statement, so the old shape cost
 * `1 + ceil(episodes / 999)` queries — six for a 4,800-episode library, 44 for
 * a 40,000-episode one. This is three, whatever the library holds.
 *
 * (`docs/roadmap.md` used to claim the old read would eventually *throw*, on
 * SQLite's 32,766 bind-variable cap. It would not, and that chunking is why —
 * measured, after the claim was inherited and repeated. The cap is real; this
 * read never reached it.)
 *
 * Raw SQL because neither of the two values that need a join can be expressed
 * in Prisma's `groupBy`: it cannot group by a relation's column, which rules out
 * `MAX(watchedAt)` keyed by `showId`. Splitting the counts into typed `groupBy`
 * calls and leaving only this one raw would mean three round trips computing
 * one row per show each, to avoid writing the join once.
 *
 * Three things this has to preserve, each of which the old loop did and none of
 * which is obvious from the shape:
 *
 *   - "Aired" excludes episodes with no air date at all. TMDB leaves the date
 *     empty for announced-but-unscheduled episodes, and counting them would
 *     make progress permanently short of complete.
 *   - `watchedCount` counts only *aired* episodes that are watched. A watch mark
 *     on an unaired episode is reachable (`markEpisodeWatched` takes an id and
 *     actions are POST-able), and counting it would report 2/1 watched.
 *   - `lastWatchedAt` counts *every* watch mark, aired or not. It answers "when
 *     did you last touch this show", which is a different question from
 *     progress — the old loop read the marks before the aired check for exactly
 *     this reason.
 */
async function loadShowProgress(
  userId: string,
  showIds: string[],
  now: Date,
): Promise<Map<string, ShowProgress>> {
  const rows = await prisma.$queryRaw<
    Array<{
      showId: string;
      airedCount: number;
      watchedCount: number;
      // MAX() erases the column's type, so unlike a plain `airDate` select the
      // driver hands this back as a string rather than a Date.
      lastWatchedAt: string | null;
    }>
  >`
    SELECT
      e."showId" AS "showId",
      SUM(CASE WHEN e."airDate" IS NOT NULL AND e."airDate" <= ${now}
               THEN 1 ELSE 0 END) AS "airedCount",
      SUM(CASE WHEN e."airDate" IS NOT NULL AND e."airDate" <= ${now}
                AND w."id" IS NOT NULL
               THEN 1 ELSE 0 END) AS "watchedCount",
      MAX(w."watchedAt") AS "lastWatchedAt"
    FROM "Episode" e
    LEFT JOIN "WatchedEpisode" w
      ON w."episodeId" = e."id"
     AND w."userId" = ${userId}
    WHERE e."showId" IN (${Prisma.join(showIds)})
    GROUP BY e."showId"
  `;

  return new Map(
    rows.map((row) => [
      row.showId,
      {
        airedCount: Number(row.airedCount),
        watchedCount: Number(row.watchedCount),
        lastWatchedAt: row.lastWatchedAt ? new Date(row.lastWatchedAt) : null,
      },
    ]),
  );
}

/**
 * Each show's rating average: the mean of the caller's per-season means.
 *
 * Averaging per season first (rather than over every rated episode) means a
 * ten-episode season doesn't outweigh a two-episode one; `getShowDetail` does
 * the same in TypeScript via `showAverage`, and a parity test keeps them equal.
 * A season with no rated episode produces no group, so it is left out, and a
 * show with no rated episode is absent from the map.
 *
 * As in `loadShowProgress`, `userId` is a join condition, so dropping
 * `w."userId" = ${userId}` would average the whole household's ratings.
 * AVG() erases the column type, hence `Number(...)`.
 *
 * Exported for Discover's seeds (`lib/discover.ts`), so the show-rating rule
 * still exists only here and in `getShowDetail`. `showIds` must not be empty.
 */
export async function loadShowRatings(
  userId: string,
  showIds: string[],
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<
    Array<{ showId: string; ratingAverage: number | null }>
  >`
    SELECT s."showId" AS "showId", AVG(s."seasonAverage") AS "ratingAverage"
    FROM (
      SELECT e."showId" AS "showId",
             e."seasonNumber" AS "seasonNumber",
             AVG(w."rating") AS "seasonAverage"
      FROM "Episode" e
      JOIN "WatchedEpisode" w
        ON w."episodeId" = e."id"
       AND w."userId" = ${userId}
      WHERE e."showId" IN (${Prisma.join(showIds)})
        AND w."rating" IS NOT NULL
      GROUP BY e."showId", e."seasonNumber"
    ) s
    GROUP BY s."showId"
  `;

  return new Map(
    rows
      .filter((row) => row.ratingAverage !== null)
      .map((row) => [row.showId, Number(row.ratingAverage)]),
  );
}

/**
 * The next episode to watch for each show: the first aired, unwatched one in
 * season-then-episode order.
 *
 * `ROW_NUMBER()` rather than one query per show — the point of this change is
 * that cost stops scaling with the library. Ordering is explicit here because
 * it is the whole answer: "next up" is a position in a sequence, and insertion
 * order is not that sequence.
 */
async function loadNextUnwatched(
  userId: string,
  showIds: string[],
  now: Date,
): Promise<Map<string, TrackedShowSummary["nextUnwatched"]>> {
  const rows = await prisma.$queryRaw<
    Array<{
      showId: string;
      id: string;
      seasonNumber: number;
      episodeNumber: number;
      name: string | null;
      runtime: number | bigint | null;
      stillPath: string | null;
    }>
  >`
    SELECT "showId", "id", "seasonNumber", "episodeNumber", "name", "runtime", "stillPath"
    FROM (
      SELECT
        e."showId" AS "showId",
        e."id" AS "id",
        e."seasonNumber" AS "seasonNumber",
        e."episodeNumber" AS "episodeNumber",
        e."name" AS "name",
        e."runtime" AS "runtime",
        e."stillPath" AS "stillPath",
        ROW_NUMBER() OVER (
          PARTITION BY e."showId"
          ORDER BY e."seasonNumber" ASC, e."episodeNumber" ASC
        ) AS rn
      FROM "Episode" e
      LEFT JOIN "WatchedEpisode" w
        ON w."episodeId" = e."id"
       AND w."userId" = ${userId}
      WHERE e."showId" IN (${Prisma.join(showIds)})
        AND e."airDate" IS NOT NULL
        AND e."airDate" <= ${now}
        AND w."id" IS NULL
    )
    WHERE rn = 1
  `;

  return new Map(
    rows.map((row) => [
      row.showId,
      {
        id: row.id,
        seasonNumber: Number(row.seasonNumber),
        episodeNumber: Number(row.episodeNumber),
        name: row.name,
        runtime: row.runtime === null ? null : Number(row.runtime),
        stillPath: row.stillPath,
      },
    ]),
  );
}

/**
 * Orders a list so the shows you could watch right now come first.
 *
 * Three bands: something unwatched and aired, then caught up but still
 * running, then finished. Add-order alone buried a show with three unwatched
 * episodes underneath one you finished months ago.
 *
 * Within a band, most recent activity first — a show watched last night is more
 * likely the one you want than one last touched in March. Shows never watched
 * fall back to when they were added.
 */
function sortByActionability<
  T extends {
    airedCount: number;
    watchedCount: number;
    fullyWatched: boolean;
    lastWatchedAt: Date | null;
    addedAt: Date;
  },
>(shows: T[]): T[] {
  const band = (show: T) => {
    if (show.fullyWatched) return 2;
    if (show.watchedCount < show.airedCount) return 0;
    // Caught up: nothing aired left, but the show isn't finished either
    // (nothing has aired yet, or the next episode is still upcoming).
    return 1;
  };

  return [...shows].sort((a, b) => {
    const byBand = band(a) - band(b);
    if (byBand !== 0) return byBand;

    const activity = (show: T) =>
      (show.lastWatchedAt ?? show.addedAt).getTime();

    return activity(b) - activity(a);
  });
}

/** Which show an episode is of, and whether this account has watched it. */
export async function getEpisodeMark(
  userId: string,
  episodeId: string,
): Promise<{ showId: string; watched: boolean } | null> {
  const episode = await prisma.episode.findUnique({
    where: { id: episodeId },
    select: {
      showId: true,
      watched: { where: { userId }, select: { id: true } },
    },
  });

  return (
    episode && { showId: episode.showId, watched: episode.watched.length > 0 }
  );
}

export interface ShowBuckets {
  /** In progress: being watched, with something left to watch. */
  watching: TrackedShowSummary[];
  /** Never started. */
  watchlist: TrackedShowSummary[];
  /** Set aside, meaning to return. */
  paused: TrackedShowSummary[];
  /**
   * Every aired episode watched, but the series is still running — so this one
   * comes back to Watching on its own when the next episode airs. Derived, not
   * a stored status.
   */
  caughtUp: TrackedShowSummary[];
  /**
   * Every aired episode watched and TMDB says the series is over. Also derived
   * — a show does leave this bucket if TMDB revives it and a new episode airs.
   */
  finished: TrackedShowSummary[];
  /** Abandoned for good. */
  stopped: TrackedShowSummary[];
}

/**
 * Sorts every tracked show into exactly one bucket.
 *
 * Precedence matters because the categories overlap: a show can be both
 * fully watched and paused, or stopped *and* fully watched. Without a single
 * ordering it would appear twice, in two places that disagree about what it is.
 *
 *   stopped → caught up / finished → paused → watchlist → watching
 *
 * "Stopped" wins over "finished" because abandoning a show is a decision you
 * made, while finishing it is merely a fact about episode counts — and if you
 * stopped watching something you'd happened to complete, the decision is the
 * more useful label.
 *
 * Fully watched splits in two on TMDB's lifecycle, because the two mean
 * opposite things to the reader: a finished series is over and a caught-up one
 * is coming back. They shared a section for a while and it made the Archive
 * read as final when half of it wasn't.
 *
 * One query for all of them: the pages each need a different slice, but the
 * per-show episode data is the expensive part and fetching it repeatedly to
 * answer four questions would be wasteful at any real number of shows.
 */
export async function getShowBuckets(userId: string): Promise<ShowBuckets> {
  const all = await getTrackedShows(userId);

  const buckets: ShowBuckets = {
    watching: [],
    watchlist: [],
    paused: [],
    caughtUp: [],
    finished: [],
    stopped: [],
  };

  for (const show of all) {
    if (show.status === "stopped") buckets.stopped.push(show);
    else if (show.fullyWatched) {
      if (hasSeriesEnded(show.showStatus)) buckets.finished.push(show);
      else buckets.caughtUp.push(show);
    } else if (show.status === "paused") buckets.paused.push(show);
    else if (show.status === "watchlist") buckets.watchlist.push(show);
    else buckets.watching.push(show);
  }

  return buckets;
}

export interface ProfileStats {
  /** Watched episodes plus watched movies, by their TMDB runtimes. */
  minutesWatched: number;
  episodesWatched: number;
  moviesWatched: number;
  /** Shows in the Finished bucket, by `getShowBuckets`' own rule. */
  showsFinished: number;
  memberSince: Date;
}

/**
 * The numbers at the top of the profile page.
 *
 * Current runs only, like everything else that counts: a show started over
 * counts the episodes of the run in progress, not the archived ones. Unknown
 * runtimes add nothing rather than a guess, so the time is a floor.
 *
 * The two sums are raw SQL because Prisma's `aggregate` cannot sum a column of
 * a related row. `userId` is a `WHERE` here, not a join condition — but it is
 * still the one thing standing between this and the household's totals, so
 * `tests/isolation.test.ts` covers it like the others.
 */
export async function getProfileStats(userId: string): Promise<ProfileStats> {
  const [episodes, movies, buckets, user] = await Promise.all([
    prisma.$queryRaw<Array<{ count: number | bigint; minutes: number | bigint | null }>>`
      SELECT COUNT(*) AS "count", SUM(e."runtime") AS "minutes"
      FROM "WatchedEpisode" w
      JOIN "Episode" e ON e."id" = w."episodeId"
      WHERE w."userId" = ${userId}
    `,
    prisma.$queryRaw<Array<{ count: number | bigint; minutes: number | bigint | null }>>`
      SELECT COUNT(*) AS "count", SUM(m."runtime") AS "minutes"
      FROM "TrackedMovie" t
      JOIN "Movie" m ON m."id" = t."movieId"
      WHERE t."userId" = ${userId}
        AND t."status" = 'watched'
    `,
    getShowBuckets(userId),
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { createdAt: true },
    }),
  ]);

  return {
    minutesWatched:
      Number(episodes[0]?.minutes ?? 0) + Number(movies[0]?.minutes ?? 0),
    episodesWatched: Number(episodes[0]?.count ?? 0),
    moviesWatched: Number(movies[0]?.count ?? 0),
    showsFinished: buckets.finished.length,
    memberSince: user.createdAt,
  };
}

export interface UpcomingEpisode {
  episodeId: string;
  showId: string;
  showName: string;
  posterPath: string | null;
  status: TrackStatus;
  seasonNumber: number;
  episodeNumber: number;
  name: string | null;
  airDate: Date;
}

/**
 * Episodes airing in the future for any tracked show, soonest first — both the
 * ones being watched and the ones still on the watchlist, so a show you haven't
 * started yet still tells you when its next episode lands.
 */
export async function getUpcomingEpisodes(
  userId: string,
  limit = 50,
): Promise<UpcomingEpisode[]> {
  const episodes = await prisma.episode.findMany({
    where: {
      airDate: { gt: new Date() },
      // `userId` inside `some` is load-bearing, and its absence is the sharpest
      // trap in this migration: `some: { status: {...} }` alone compiles, type
      // checks, and returns episodes for shows that *anyone* tracks — so the
      // home page would list episodes of a show only someone else follows.
      //
      // Set-aside shows are excluded: if you've paused or stopped a show, its
      // next episode isn't something you're waiting for.
      show: {
        tracked: {
          some: { userId, status: { in: ["watching", "watchlist"] } },
        },
      },
    },
    orderBy: { airDate: "asc" },
    take: limit,
    // Field by field, for the same reason `getTrackedShows` above does it: an
    // `include` here dragged every column of each episode's show — `overview`
    // is 500-1500 bytes on its own, plus genres, network and dates — over the
    // wire for up to `limit` rows, to read three values off them.
    select: {
      id: true,
      showId: true,
      seasonNumber: true,
      episodeNumber: true,
      name: true,
      airDate: true,
      show: {
        select: {
          name: true,
          posterPath: true,
          // Filtered again here. The `where` above decides which episodes come
          // back; this decides which tracked rows are attached to them.
          tracked: { where: { userId }, select: { status: true } },
        },
      },
    },
  });

  return episodes.map((episode) => ({
    episodeId: episode.id,
    showId: episode.showId,
    showName: episode.show.name,
    posterPath: episode.show.posterPath,
    // Safe: the query only returns episodes whose show this user tracks, and
    // the include is filtered to that user's single row.
    status: episode.show.tracked[0].status as TrackStatus,
    seasonNumber: episode.seasonNumber,
    episodeNumber: episode.episodeNumber,
    name: episode.name,
    // Safe: the query filters to episodes with an air date.
    airDate: episode.airDate as Date,
  }));
}

/**
 * Whether an episode is available to watch.
 *
 * The one definition. "Aired" excludes episodes with no air date at all — TMDB
 * leaves the date empty for announced-but-unscheduled episodes, and counting
 * those as available would leave progress permanently short of complete.
 *
 * The list queries express the same rule in SQL, because they have to; that is
 * the one place this exists twice, and `tests/queries.test.ts` asserts the two
 * agree rather than trusting them to. Nothing above this layer should be
 * writing the comparison a third time.
 */
function isAired(airDate: Date | null, now: Date): boolean {
  return airDate !== null && airDate <= now;
}

/** Every aired episode watched. Derived, never stored — see AGENTS.md. */
function isFinished(airedCount: number, watchedCount: number): boolean {
  return airedCount > 0 && watchedCount === airedCount;
}

/** One archived run of a show, as the show page's history lists it. */
export interface PastRun {
  runNumber: number;
  archivedAt: Date;
  /** Earliest and latest archived watch; null when the run has no rows. */
  firstWatchedAt: Date | null;
  lastWatchedAt: Date | null;
  episodeCount: number;
  /** Mean of the run's season averages; null when it had no ratings. */
  ratingAverage: number | null;
}

/**
 * This account's archived runs of a show, newest first; `null` means the read
 * failed (logged), which callers must treat as "unavailable", not "none".
 *
 * Secondary to the page, like the title pages' list read: code deployed before
 * the rewatch migration drops the history instead of taking the page down.
 * Filtered by the run's `userId`, and archived watches are reached ONLY through
 * those runs: `Show` and `Episode` are shared between accounts. Nothing here
 * feeds current progress; `WatchedEpisode` does that.
 */
async function loadPastRuns(
  userId: string,
  showId: string,
): Promise<PastRun[] | null> {
  try {
    const runs = await prisma.showRun.findMany({
      where: { userId, showId },
      orderBy: { runNumber: "desc" },
      include: {
        archivedWatches: {
          select: {
            watchedAt: true,
            rating: true,
            episode: { select: { seasonNumber: true } },
          },
        },
      },
    });

    return runs.map((run) => {
      const times = run.archivedWatches.map((w) => w.watchedAt.getTime());
      const bySeason = new Map<number, number[]>();
      for (const w of run.archivedWatches) {
        if (w.rating === null) continue;
        const bucket = bySeason.get(w.episode.seasonNumber);
        if (bucket) bucket.push(w.rating);
        else bySeason.set(w.episode.seasonNumber, [w.rating]);
      }
      return {
        runNumber: run.runNumber,
        archivedAt: run.archivedAt,
        firstWatchedAt: times.length ? new Date(Math.min(...times)) : null,
        lastWatchedAt: times.length ? new Date(Math.max(...times)) : null,
        episodeCount: run.archivedWatches.length,
        ratingAverage: showAverage(
          [...bySeason.values()].map((ratings) => seasonAverage(ratings)),
        ),
      };
    });
  } catch (error) {
    logger.warn("rewatch.past_runs_failed", describeError(error));
    return null;
  }
}

/**
 * Full detail for one show, with episodes grouped into seasons.
 *
 * Falls back to fetching from TMDB when the show isn't in the local cache yet,
 * so search results can link straight through to a show page before it has been
 * added to any list. Returns null only when TMDB doesn't know the id either.
 *
 * Memoized per request with React's `cache`, because the show page calls this
 * from both `generateMetadata` and the component — two full show + episode
 * loads per view, and, for a stale or uncached show, two concurrent
 * `syncShowFromTmdb` runs racing each other through hundreds of upserts.
 * Next only deduplicates `fetch` on its own; everything else needs this.
 *
 * Returns the progress counts as well as the episodes. The show page used to
 * derive them itself, which meant "aired" and "finished" had two independent
 * implementations — one here for the lists, one there for the detail view — and
 * `StatusMenu` was handed `finished` from whichever happened to be nearer. They
 * agreed, but nothing made them: drift would have shown a "Finished" pill on a
 * show the Library filed under Watching, with no error anywhere.
 */
export const getShowDetail = cache(async function getShowDetail(
  userId: string,
  showId: string,
) {
  // Runs first so it can also refresh a cached-but-stale show, not just fetch
  // a missing one.
  const cached = await ensureShowCached(showId, userId);
  if (!cached) return null;

  const show = await loadShow(userId, showId);
  if (!show) return null;

  const pastRuns = await loadPastRuns(userId, showId);

  // One clock reading for the whole derivation, so two episodes either side of
  // "now" can't be judged against different instants.
  const now = new Date();

  // `watched` is resolved to a boolean here rather than handed to the page as
  // a relation. It is a *list* now — one row per user — so `!== null` is true
  // for every episode, including unwatched ones, and TypeScript is happy to
  // compare an array to null. That shipped: every episode on the show page
  // rendered as watched, for everyone. Collapsing it at the query boundary
  // means callers cannot make that mistake again.
  //
  // `aired` is resolved here for the same reason: it is a rule, and a rule the
  // caller re-implements is a rule that can disagree.
  const episodes = show.episodes.map(({ watched, ...episode }) => ({
    ...episode,
    watched: watched.length > 0,
    // The caller's own rating (the include is filtered to them); null when
    // unwatched or unrated.
    rating: watched[0]?.rating ?? null,
    aired: isAired(episode.airDate, now),
  }));

  const seasons = new Map<number, typeof episodes>();
  for (const episode of episodes) {
    const bucket = seasons.get(episode.seasonNumber);
    if (bucket) {
      bucket.push(episode);
    } else {
      seasons.set(episode.seasonNumber, [episode]);
    }
  }

  let airedCount = 0;
  let watchedCount = 0;
  let ratedCount = 0;
  let watchedEpisodeCount = 0;

  const seasonSummaries = [...seasons.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNumber, episodes]) => {
      const aired = episodes.filter((episode) => episode.aired);
      const watched = aired.filter((episode) => episode.watched);

      airedCount += aired.length;
      watchedCount += watched.length;

      // Ratings and watch totals count every watched episode, aired or not.
      const ratings = episodes.flatMap((episode) =>
        episode.rating === null ? [] : [episode.rating],
      );
      const watchedInSeason = episodes.filter((episode) => episode.watched);
      ratedCount += ratings.length;
      watchedEpisodeCount += watchedInSeason.length;

      return {
        ratingAverage: seasonAverage(ratings),
        ratedCount: ratings.length,
        watchedEpisodeCount: watchedInSeason.length,
        seasonNumber,
        episodes,
        airedCount: aired.length,
        watchedCount: watched.length,
        /** Every aired episode of *this* season watched. */
        allWatched: isFinished(aired.length, watched.length),
      };
    });

  return {
    id: show.id,
    name: show.name,
    posterPath: show.posterPath,
    backdropPath: show.backdropPath,
    overview: show.overview,
    lastSynced: show.lastSynced,
    status: (show.tracked[0]?.status ?? null) as TrackStatus | null,
    firstAirDate: show.firstAirDate,
    lastAirDate: show.lastAirDate,
    showStatus: show.status,
    network: show.network,
    genres: show.genres,
    airedCount,
    watchedCount,
    finished: isFinished(airedCount, watchedCount),
    // Each season counts equally; seasons with no rating are left out.
    ratingAverage: showAverage(seasonSummaries.map((s) => s.ratingAverage)),
    ratedCount,
    watchedEpisodeCount,
    seasons: seasonSummaries,
    /** Past runs + 1; 1 too when the history is unavailable. */
    runNumber: (pastRuns?.length ?? 0) + 1,
    pastRuns,
  };
});

/** The seasons a cached show has episodes in. No account's data is read. */
export async function getSeasonNumbers(showId: string): Promise<number[]> {
  const rows = await prisma.episode.groupBy({
    by: ["seasonNumber"],
    where: { showId },
    orderBy: { seasonNumber: "asc" },
  });

  return rows.map((row) => row.seasonNumber);
}

function loadShow(userId: string, showId: string) {
  return prisma.show.findUnique({
    where: { id: showId },
    include: {
      tracked: { where: { userId } },
      episodes: {
        orderBy: [{ seasonNumber: "asc" }, { episodeNumber: "asc" }],
        // Only the id and rating: the caller collapses these rows to
        // `watched.length > 0` and the user's rating, so `watchedAt` and the
        // foreign keys were being fetched for every episode of the show.
        include: {
          watched: { where: { userId }, select: { id: true, rating: true } },
        },
      },
    },
  });
}

export interface MovieSummary {
  movieId: string;
  title: string;
  posterPath: string | null;
  releaseDate: Date | null;
  /** Minutes. */
  runtime: number | null;
  status: MovieStatus;
  watchedAt: Date | null;
  addedAt: Date;
  /** This account's 1-10 rating; null when unrated. */
  rating: number | null;
}

export interface MovieBuckets {
  watchlist: MovieSummary[];
  watched: MovieSummary[];
  notInterested: MovieSummary[];
}

/**
 * The account's movies, one list per status.
 *
 * Unlike shows there is nothing derived: the stored status *is* the bucket. The
 * read is scoped to `userId` on the `TrackedMovie` side, which is the only
 * place a movie belongs to anyone — `Movie` itself is shared.
 *
 * Watchlist and not-interested list newest-added first; watched lists newest
 * *watched* first, since that is the date the row shows.
 */
export async function getMovieBuckets(userId: string): Promise<MovieBuckets> {
  const rows = await prisma.trackedMovie.findMany({
    where: { userId },
    include: { movie: true },
    orderBy: { addedAt: "desc" },
  });

  const buckets: MovieBuckets = {
    watchlist: [],
    watched: [],
    notInterested: [],
  };

  for (const row of rows) {
    const summary: MovieSummary = {
      movieId: row.movieId,
      title: row.movie.title,
      posterPath: row.movie.posterPath,
      releaseDate: row.movie.releaseDate,
      runtime: row.movie.runtime,
      status: row.status as MovieStatus,
      watchedAt: row.watchedAt,
      addedAt: row.addedAt,
      rating: row.rating,
    };

    if (row.status === "watched") buckets.watched.push(summary);
    else if (row.status === "not_interested")
      buckets.notInterested.push(summary);
    else buckets.watchlist.push(summary);
  }

  const watchedOn = (m: MovieSummary) => (m.watchedAt ?? m.addedAt).getTime();
  buckets.watched.sort((a, b) => watchedOn(b) - watchedOn(a));

  return buckets;
}

/** An earlier watch of a movie, archived by Watch again. */
export interface PastWatch {
  watchedAt: Date;
  rating: number | null;
}

export interface MovieDetail {
  id: string;
  title: string;
  posterPath: string | null;
  backdropPath: string | null;
  overview: string | null;
  releaseDate: Date | null;
  /** Minutes. */
  runtime: number | null;
  genres: string | null;
  /** This user's list for the movie; null when they don't track it. */
  status: MovieStatus | null;
  watchedAt: Date | null;
  /** This account's 1-10 rating; null when unrated, untracked or uncached. */
  rating: number | null;
  /**
   * This account's earlier watches, newest first. `[]` when none, and for an
   * untracked or uncached movie (a past watch needs a cached `Movie` row);
   * `null` only when the read failed, which is logged.
   */
  pastWatches: PastWatch[] | null;
}

/**
 * One movie for the movie page: the cached row plus THIS user's tracked row.
 *
 * An uncached movie is fetched from TMDB and returned untracked, and nothing is
 * written. Viewing must not create a `Movie` row: that would spend the account's
 * new-movies-per-hour allowance on a page view and fill the cache with movies
 * nobody tracks. Tracking (including marking watched from here) caches it via
 * the actions. Callers validate the id first; `getMovieDetails` does not.
 *
 * Memoized per request because both `generateMetadata` and the page ask.
 */
export const getMovieDetail = cache(async function getMovieDetail(
  userId: string,
  movieId: string,
): Promise<MovieDetail | null> {
  const cached = await prisma.movie.findUnique({
    where: { id: movieId },
    // `tracked` is a list, one row per user: filter by userId or this returns
    // someone else's status.
    include: { tracked: { where: { userId } } },
  });

  if (cached) {
    const mine = cached.tracked[0];
    // Narrow try/catch around the new-table read only; see `loadPastRuns`.
    // Filtered by `userId`: the movie is shared.
    let pastWatches: PastWatch[] | null;
    try {
      pastWatches = await prisma.pastMovieWatch.findMany({
        where: { userId, movieId },
        orderBy: { watchedAt: "desc" },
        select: { watchedAt: true, rating: true },
      });
    } catch (error) {
      logger.warn("rewatch.past_watches_failed", describeError(error));
      pastWatches = null;
    }
    return {
      id: cached.id,
      title: cached.title,
      posterPath: cached.posterPath,
      backdropPath: cached.backdropPath,
      overview: cached.overview,
      releaseDate: cached.releaseDate,
      runtime: cached.runtime,
      genres: cached.genres,
      status: mine ? (mine.status as MovieStatus) : null,
      watchedAt: mine?.watchedAt ?? null,
      rating: mine?.rating ?? null,
      pastWatches,
    };
  }

  try {
    const fetched = await getMovieDetails(movieId);
    return {
      id: movieId,
      title: fetched.title,
      posterPath: fetched.posterPath,
      backdropPath: fetched.backdropPath,
      overview: fetched.overview,
      releaseDate: fetched.releaseDate,
      runtime: fetched.runtime,
      genres: fetched.genres,
      status: null,
      watchedAt: null,
      rating: null,
      pastWatches: [],
    };
  } catch (error) {
    if (error instanceof TmdbError && error.status === 404) return null;
    throw error;
  }
});

export interface ListSummary {
  id: string;
  name: string;
  trackSeparately: boolean;
  itemCount: number;
  /**
   * Posters of the most recently added titles, newest first, at most
   * `LIST_COVER_POSTERS`: the fan on the Lists screen. Titles without a poster
   * are skipped rather than drawn as blanks.
   */
  posterPaths: string[];
}

export const LIST_COVER_POSTERS = 3;

/**
 * The account's lists, newest first, each with how many titles it holds and
 * a few of their posters.
 */
export async function getLists(userId: string): Promise<ListSummary[]> {
  const rows = await prisma.list.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      _count: { select: { items: true } },
      // A few more than are drawn, so items with no poster don't leave the
      // fan short. The list is already the caller's (`where` above), so its
      // items need no userId of their own.
      items: {
        orderBy: [{ addedAt: "desc" }, { id: "desc" }],
        take: LIST_COVER_POSTERS * 2,
        select: {
          movie: { select: { posterPath: true } },
          show: { select: { posterPath: true } },
        },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    trackSeparately: row.trackSeparately,
    itemCount: row._count.items,
    posterPaths: row.items
      .map((item) => item.movie?.posterPath ?? item.show?.posterPath ?? null)
      .filter((path): path is string => path !== null)
      .slice(0, LIST_COVER_POSTERS),
  }));
}

export interface ListItemView {
  itemId: string;
  kind: ListKind;
  titleId: string;
  title: string;
  posterPath: string | null;
  /** UTC year of the movie's release date / the show's first air date. */
  year: string | null;
  /** The account's own tracking for the title; null when it doesn't track it. */
  status: MovieStatus | TrackStatus | null;
  /** Shows only: the Library's derived "finished". False for movies. */
  finished: boolean;
  /**
   * The item's stored tick, returned as stored even when the list doesn't
   * track separately (it is kept across flag changes). `watched` is what
   * decides whether it counts.
   */
  tickedAt: Date | null;
  watched: boolean;
  addedAt: Date;
  /**
   * A movie: the account's own rating. A show: the average of its season
   * averages (`ratingAverage`). Null when unrated or untracked.
   */
  rating: number | null;
}

export interface ListDetail {
  id: string;
  name: string;
  trackSeparately: boolean;
  items: ListItemView[];
}

/**
 * One of the account's lists with its titles, or null when the list doesn't
 * exist or belongs to someone else.
 *
 * Titles the account hasn't watched come first, newest added first, then the
 * watched ones in the same order. "Watched" is `isListItemWatched`; a show's
 * "finished" is taken from `getTrackedShows` (the Library's own derivation)
 * rather than worked out here.
 *
 * Memoized per request with React's `cache`, like `getShowDetail`: the list
 * page calls this from both `generateMetadata` and the component, and each
 * call loads every tracked show when the list holds one.
 */
export const getListDetail = cache(async function getListDetail(
  userId: string,
  listId: string,
): Promise<ListDetail | null> {
  const list = await prisma.list.findFirst({
    where: { id: listId, userId },
    include: {
      items: {
        // `id` breaks ties between items added in the same instant.
        orderBy: [{ addedAt: "desc" }, { id: "desc" }],
        include: {
          movie: { include: { tracked: { where: { userId } } } },
          show: { include: { tracked: { where: { userId } } } },
        },
      },
    },
  });

  if (!list) return null;

  const hasShows = list.items.some((item) => item.showId !== null);
  const trackedShows = hasShows ? await getTrackedShows(userId) : [];
  const ratingByShow = new Map(
    trackedShows.map((show) => [show.showId, show.ratingAverage]),
  );
  const finishedByShow = new Map(
    trackedShows.map((show) => [
      show.showId,
      // The Library's "finished": all aired episodes watched AND the series is
      // over. A caught-up show that is still running is not finished.
      show.fullyWatched && hasSeriesEnded(show.showStatus),
    ]),
  );

  const items: ListItemView[] = [];

  for (const item of list.items) {
    if (item.movie) {
      const mine = item.movie.tracked[0];
      const status = mine ? (mine.status as MovieStatus) : null;
      items.push({
        itemId: item.id,
        kind: "movie",
        titleId: item.movie.id,
        title: item.movie.title,
        posterPath: item.movie.posterPath,
        year: utcYear(item.movie.releaseDate),
        status,
        finished: false,
        tickedAt: item.watchedAt,
        watched: isListItemWatched({
          trackSeparately: list.trackSeparately,
          tickedAt: item.watchedAt,
          kind: "movie",
          movieStatus: status,
          showFinished: false,
        }),
        addedAt: item.addedAt,
        rating: mine?.rating ?? null,
      });
    } else if (item.show) {
      const mine = item.show.tracked[0];
      const finished = finishedByShow.get(item.show.id) ?? false;
      items.push({
        itemId: item.id,
        kind: "show",
        titleId: item.show.id,
        title: item.show.name,
        posterPath: item.show.posterPath,
        year: utcYear(item.show.firstAirDate),
        status: mine ? (mine.status as TrackStatus) : null,
        finished,
        tickedAt: item.watchedAt,
        watched: isListItemWatched({
          trackSeparately: list.trackSeparately,
          tickedAt: item.watchedAt,
          kind: "show",
          movieStatus: null,
          showFinished: finished,
        }),
        addedAt: item.addedAt,
        rating: ratingByShow.get(item.show.id) ?? null,
      });
    }
  }

  items.sort(
    (a, b) =>
      Number(a.watched) - Number(b.watched) ||
      b.addedAt.getTime() - a.addedAt.getTime() ||
      (a.itemId < b.itemId ? 1 : a.itemId > b.itemId ? -1 : 0),
  );

  return {
    id: list.id,
    name: list.name,
    trackSeparately: list.trackSeparately,
    items,
  };
});

function utcYear(date: Date | null): string | null {
  return date ? String(date.getUTCFullYear()) : null;
}

export interface TitleListMembership {
  listId: string;
  name: string;
  onList: boolean;
  /** The list item's id when `onList`, so a toggle can remove it. */
  itemId: string | null;
}

/**
 * All of the account's lists, newest first, flagged by whether they hold this
 * title. A movie and a show can share a numeric id, so membership matches the
 * kind as well as the id.
 */
export async function getListsForTitle(
  userId: string,
  kind: ListKind,
  titleId: string,
): Promise<TitleListMembership[]> {
  const rows = await prisma.list.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      items: {
        where: kind === "movie" ? { movieId: titleId } : { showId: titleId },
        select: { id: true },
      },
    },
  });

  return rows.map((row) => ({
    listId: row.id,
    name: row.name,
    onList: row.items.length > 0,
    itemId: row.items[0]?.id ?? null,
  }));
}

/** How many days before today still count as new, so a missed run is made up. */
const NEW_LOOK_BACK_DAYS = 2;

/**
 * The first date ("2026-11-20") a notification may be about: today's Eastern
 * date or one of the two before it, and never one from before the account had a
 * phone to notify.
 */
export function newSince(now: Date, registeredAt: Date): string {
  const first = new Date(`${easternDateKey(now)}T00:00:00.000Z`);
  first.setUTCDate(first.getUTCDate() - NEW_LOOK_BACK_DAYS);

  const lookBack = airDay(first);
  const registered = easternDateKey(registeredAt);
  return registered > lookBack ? registered : lookBack;
}

export interface NewEpisode {
  episodeId: string;
  showId: string;
  showName: string;
  seasonNumber: number;
  episodeNumber: number;
  name: string | null;
  airDate: Date;
}

/**
 * Episodes to announce: aired since `since`, not watched, of shows this account
 * is watching (or has on its watchlist, when that was asked for). Whether one
 * was announced already is the caller's to check, by claiming it.
 *
 * Both filters carry `userId`. Without it the first announces what someone else
 * follows, and the second stays silent about what someone else has watched.
 */
export async function getNewEpisodes(
  userId: string,
  options: {
    now: Date;
    since: string;
    premieresOnly: boolean;
    includeWatchlist: boolean;
  },
): Promise<NewEpisode[]> {
  const statuses = options.includeWatchlist
    ? ["watching", "watchlist"]
    : ["watching"];

  const episodes = await prisma.episode.findMany({
    where: {
      // An air date's UTC calendar date is its broadcast date.
      airDate: {
        gte: new Date(`${options.since}T00:00:00.000Z`),
        lte: options.now,
      },
      ...(options.premieresOnly && { episodeNumber: 1 }),
      show: { tracked: { some: { userId, status: { in: statuses } } } },
      watched: { none: { userId } },
    },
    orderBy: [
      { showId: "asc" },
      { seasonNumber: "asc" },
      { episodeNumber: "asc" },
    ],
    select: {
      id: true,
      showId: true,
      seasonNumber: true,
      episodeNumber: true,
      name: true,
      airDate: true,
      show: { select: { name: true } },
    },
  });

  return episodes.map(({ id, show, airDate, ...episode }) => ({
    ...episode,
    episodeId: id,
    showName: show.name,
    // Safe: the query filters to episodes with an air date.
    airDate: airDate as Date,
  }));
}

export interface NewMovie {
  movieId: string;
  title: string;
  /** Its digital release in the account's country. */
  releaseDate: Date;
}

/**
 * Watchlist movies whose digital release in `country` came since `since`. The
 * first digital date is the one that counts: a later one is a reissue.
 *
 * A movie TMDB can't answer for is left out, and looked up again tomorrow.
 */
export async function getNewMovies(
  userId: string,
  country: string | null,
  options: { now: Date; since: string },
): Promise<NewMovie[]> {
  if (!country) return [];

  const candidates = await getUpcomingMovieCandidates(userId, options.now);
  const lookups = await Promise.allSettled(
    candidates.map(({ movieId }) => getMovieReleaseDates(movieId)),
  );

  return lookups.flatMap((lookup, index) => {
    if (lookup.status === "rejected") {
      logger.warn("notify.movie_dates_failed", describeError(lookup.reason));
      return [];
    }

    const releaseDate = lookup.value
      .find(({ code }) => code === country)
      ?.releases.filter(({ kind }) => kind === "digital")
      .map(({ date }) => date)
      .sort((a, b) => a.getTime() - b.getTime())
      .at(0);
    if (
      !releaseDate ||
      !isAired(releaseDate, options.now) ||
      airDay(releaseDate) < options.since
    ) {
      return [];
    }

    const { movieId, title } = candidates[index];
    return [{ movieId, title, releaseDate }];
  });
}
