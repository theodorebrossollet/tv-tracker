import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireOnboardedSession: vi.fn(async () => ({
    sessionId: "test-session",
    user: { id: "test-user", nickname: "test-user", hasPassword: true },
  })),
}));

vi.mock("@/lib/shows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shows")>()),
  syncShowFromTmdb: vi.fn(),
  cacheNewShow: vi.fn(),
  refreshShowDeduped: vi.fn(),
}));
vi.mock("@/lib/movies", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/movies")>()),
  syncMovieFromTmdb: vi.fn(),
  cacheNewMovie: vi.fn(),
}));

const { cacheNewShow, NewShowLimitError, refreshShowDeduped } = await import(
  "@/lib/shows"
);
const { cacheNewMovie, NewMovieLimitError } = await import("@/lib/movies");
const { TmdbError } = await import("@/lib/tmdb");
const service = await import("@/lib/services/library");
const actions = await import("@/app/actions");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow, seedUser, statusOf, TEST_USER_ID } =
  await import("./helpers");

// What the service adds to what `tracking`, `movie-actions`, `refresh-show` and
// `isolation` already cover through the actions: the codes, the checks an API's
// JSON body needs, and who refreshes the web's cache.

const ME = TEST_USER_ID;
const OTHER = "other";
/** Prisma's own method types are too deep for `spyOn` to pick from a list. */
type Spyable = Record<string, () => Promise<unknown>>;
const SHOW = "300";
const MOVIE = "603";
const EPISODE = "300-e1";
const HOUR_MS = 60 * 60 * 1000;

const invalid = (error: string) => ({ ok: false, code: "invalid", error });
const NO_SHOW_ID = invalid("Missing show id.");
const NO_MOVIE_ID = invalid("Missing movie id.");
const NO_EPISODE_ID = invalid("Missing episode id.");
const BAD_CHANGE = invalid("That change isn't available.");

/** A number passes the id's pattern, so it is the one that matters most. */
const BAD_TITLE_IDS = [300, 603, "", "300/x", null, undefined, {}, ["300"]];
/** An object matters most here: Prisma would read it as a filter. */
const BAD_EPISODE_IDS = [
  { not: "x" },
  {},
  ["300-e1"],
  5,
  null,
  undefined,
  "",
  "x".repeat(65),
];

const rows = async () => [
  await prisma.trackedShow.findMany({ orderBy: { id: "asc" } }),
  await prisma.trackedMovie.findMany({ orderBy: { id: "asc" } }),
  await prisma.watchedEpisode.findMany({ orderBy: { id: "asc" } }),
];

/** Both accounts are watching the show, with one episode and the movie seen. */
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await prisma.movie.create({ data: { id: MOVIE, title: "A Movie" } });
  for (const userId of [ME, OTHER]) {
    await seedUser(userId);
    await seedShow({
      showId: SHOW,
      offsets: [-3, -2, 5],
      status: "watching",
      watched: [0],
      userId,
    });
    await prisma.trackedMovie.create({
      data: { userId, movieId: MOVIE, status: "watched", watchedAt: new Date() },
    });
  }
  // Long enough ago for a refresh to go ahead.
  await prisma.show.update({
    where: { id: SHOW },
    data: { lastSynced: new Date(Date.now() - HOUR_MS) },
  });
  vi.mocked(refreshShowDeduped).mockImplementation(async (id) => {
    await prisma.show.update({ where: { id }, data: { lastSynced: new Date() } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("library services", () => {
  it("change the given user's rows only", async () => {
    const theirs = async () =>
      (await rows()).map((table) => table.filter((r) => r.userId === OTHER));
    const before = await theirs();
    const ok = { ok: true };
    const changed = { ok: true, changed: true };

    expect(await service.markEpisodeWatched(ME, "300-e2")).toEqual(ok);
    expect(await service.unmarkEpisodeWatched(ME, EPISODE)).toEqual(ok);
    expect(await service.setSeasonWatched(ME, SHOW, 1, true)).toEqual(ok);
    expect(await service.setSeasonWatched(ME, SHOW, 1, false)).toEqual(ok);
    expect(await statusOf(SHOW, ME)).toBe("watchlist");
    await service.markEpisodeWatched(ME, EPISODE);
    expect(await service.pauseShow(ME, SHOW)).toEqual(ok);
    expect(await statusOf(SHOW, ME)).toBe("paused");
    expect(await service.stopShow(ME, SHOW)).toEqual(ok);
    expect(await statusOf(SHOW, ME)).toBe("stopped");
    expect(await service.resumeShow(ME, SHOW)).toEqual(ok);
    expect(await service.removeShow(ME, SHOW)).toEqual(ok);
    expect(await service.addToWatchlist(ME, SHOW)).toEqual(changed);
    expect(await service.setMovieStatus(ME, MOVIE, "watchlist")).toEqual(changed);
    expect(await service.removeMovie(ME, MOVIE)).toEqual(ok);
    expect(await service.addMovieToWatchlist(ME, MOVIE)).toEqual(changed);
    expect(await service.refreshShow(ME, SHOW)).toEqual(changed);

    expect(await theirs()).toEqual(before);
  });

  it("call a title id that isn't text, or isn't an id, invalid", async () => {
    const before = await rows();

    for (const bad of BAD_TITLE_IDS as never[]) {
      for (const run of [
        service.addToWatchlist,
        service.removeShow,
        service.pauseShow,
        service.stopShow,
        service.resumeShow,
        service.refreshShow,
      ]) {
        expect(await run(ME, bad), run.name).toEqual(NO_SHOW_ID);
      }
      expect(await service.setSeasonWatched(ME, bad, 1, true)).toEqual(NO_SHOW_ID);
      expect(await service.addMovieToWatchlist(ME, bad)).toEqual(NO_MOVIE_ID);
      expect(await service.setMovieStatus(ME, bad, "watchlist")).toEqual(
        NO_MOVIE_ID,
      );
      expect(await service.removeMovie(ME, bad)).toEqual(NO_MOVIE_ID);
    }
    expect(await rows()).toEqual(before);
    expect(cacheNewShow).not.toHaveBeenCalled();
    expect(cacheNewMovie).not.toHaveBeenCalled();
  });

  it("call an episode id that isn't sensible text invalid", async () => {
    const before = await rows();

    for (const bad of BAD_EPISODE_IDS as never[]) {
      expect(await service.markEpisodeWatched(ME, bad)).toEqual(NO_EPISODE_ID);
      expect(await service.unmarkEpisodeWatched(ME, bad)).toEqual(NO_EPISODE_ID);
    }
    expect(await rows()).toEqual(before);
  });

  it("call a malformed season, flag or status invalid", async () => {
    const before = await rows();

    for (const bad of ["1", 1.5, -1, 10_000, NaN, null, undefined, { gte: 0 }]) {
      for (const watched of [true, false]) {
        expect(
          await service.setSeasonWatched(ME, SHOW, bad as never, watched),
        ).toEqual(invalid("Missing season number."));
      }
    }
    for (const bad of ["false", "", 0, 1, null, undefined, {}] as never[]) {
      expect(await service.setSeasonWatched(ME, SHOW, 1, bad)).toEqual(BAD_CHANGE);
    }
    for (const bad of ["seen", "", 1, null, undefined, {}, ["watchlist"]]) {
      expect(await service.setMovieStatus(ME, MOVIE, bad as never)).toEqual(
        BAD_CHANGE,
      );
    }
    expect(await rows()).toEqual(before);
  });

  it("take season 0, where TMDB keeps the specials", async () => {
    await prisma.episode.update({
      where: { id: "300-e2" },
      data: { seasonNumber: 0 },
    });
    expect(await service.setSeasonWatched(ME, SHOW, 0, true)).toEqual({ ok: true });
    expect(
      await prisma.watchedEpisode.count({
        where: { userId: ME, episodeId: "300-e2" },
      }),
    ).toBe(1);
  });

  it("not_found: an episode or show nothing has cached", async () => {
    expect(await service.markEpisodeWatched(ME, "nope")).toEqual({
      ok: false,
      code: "not_found",
      error: "Unknown episode.",
    });
    expect(await service.refreshShow(ME, "999")).toEqual({
      ok: false,
      code: "not_found",
      error: "Unknown show.",
    });
  });

  it("not_allowed: a move the current status rules out", async () => {
    expect(await service.setMovieStatus(ME, MOVIE, "watched")).toEqual({
      ...BAD_CHANGE,
      code: "not_allowed",
    });
    expect(await service.resumeShow(ME, SHOW)).toEqual({
      ok: false,
      code: "not_allowed",
      error: "That show isn't paused or stopped.",
    });
    await service.removeShow(ME, SHOW);
    for (const run of [service.pauseShow, service.stopShow]) {
      expect(await run(ME, SHOW)).toEqual({
        ok: false,
        code: "not_allowed",
        error: "Only a show you've started can be set aside.",
      });
    }
  });

  it("a code for each way fetching from TMDB fails", async () => {
    for (const [showError, movieError, code] of [
      [new NewShowLimitError(), new NewMovieLimitError(), "limited"],
      [new TmdbError("down"), new TmdbError("down"), "upstream"],
      [new TmdbError("no", 404), new TmdbError("no", 404), "not_found"],
    ] as const) {
      vi.mocked(cacheNewShow).mockRejectedValueOnce(showError);
      vi.mocked(cacheNewMovie).mockRejectedValue(movieError);
      for (const result of [
        await service.addToWatchlist(ME, "999"),
        await service.addMovieToWatchlist(ME, "999"),
        await service.setMovieStatus(ME, "999", "watched"),
      ]) {
        expect(result).toMatchObject({ ok: false, code });
      }
    }

    // `refreshShowDeduped` never rejects; the date not moving is the failure.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(refreshShowDeduped).mockResolvedValueOnce(undefined);
    expect(await service.refreshShow(ME, SHOW)).toEqual({
      ok: false,
      code: "upstream",
      error: "Couldn't reach TMDB. Please try again.",
    });
  });

  it("say so when there was nothing to change", async () => {
    const already = { ok: true, changed: false };
    expect(await service.addToWatchlist(ME, SHOW)).toEqual(already);
    expect(await service.addMovieToWatchlist(ME, MOVIE)).toEqual(already);
    await service.refreshShow(ME, SHOW);
    expect(await service.refreshShow(ME, SHOW)).toEqual(already);

    // And when a double click lost the race to the same row.
    const race = Object.assign(new Error("unique"), { code: "P2002" });
    await prisma.trackedShow.deleteMany({ where: { userId: ME } });
    await prisma.trackedMovie.deleteMany({ where: { userId: ME } });
    vi.spyOn(prisma.trackedShow, "create").mockRejectedValue(race);
    vi.spyOn(prisma.trackedMovie, "create").mockRejectedValue(race);
    expect(await service.addToWatchlist(ME, SHOW)).toEqual(already);
    expect(await service.addMovieToWatchlist(ME, MOVIE)).toEqual(already);
    expect(await service.setMovieStatus(ME, MOVIE, "watched")).toEqual(already);
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.TrackedShow");
    for (const [table, method] of [
      [prisma.trackedShow, "findUnique"],
      [prisma.trackedShow, "deleteMany"],
      [prisma.trackedShow, "updateMany"],
      [prisma.trackedMovie, "findUnique"],
      [prisma.trackedMovie, "deleteMany"],
      [prisma.watchedEpisode, "upsert"],
      [prisma.watchedEpisode, "deleteMany"],
      [prisma.episode, "findMany"],
      [prisma.show, "findUnique"],
    ] as const) {
      vi.spyOn(table as unknown as Spyable, method).mockRejectedValue(behind);
    }
    for (const result of [
      await service.addToWatchlist(ME, SHOW),
      await service.removeShow(ME, SHOW),
      await service.addMovieToWatchlist(ME, MOVIE),
      await service.setMovieStatus(ME, MOVIE, "watchlist"),
      await service.removeMovie(ME, MOVIE),
      await service.markEpisodeWatched(ME, EPISODE),
      await service.unmarkEpisodeWatched(ME, EPISODE),
      await service.setSeasonWatched(ME, SHOW, 1, true),
      await service.pauseShow(ME, SHOW),
      await service.stopShow(ME, SHOW),
      await service.resumeShow(ME, SHOW),
      await service.refreshShow(ME, SHOW),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "updating" });
    }
  });
});

describe("library actions", () => {
  it("refresh the web's cache after a real change only, and send only `ok`", async () => {
    const quiet = async (run: () => Promise<unknown>, answer: object) => {
      expect(await run()).toEqual(answer);
      expect(revalidatePath).not.toHaveBeenCalled();
    };
    await service.markEpisodeWatched(ME, "300-e2");
    expect(revalidatePath).not.toHaveBeenCalled();
    await quiet(() => actions.addToWatchlist(SHOW), { ok: true });
    await quiet(() => actions.addMovieToWatchlist(MOVIE), { ok: true });
    await quiet(() => actions.resumeShow(SHOW), {
      ok: false,
      error: "That show isn't paused or stopped.",
    });

    for (const run of [
      () => actions.refreshShow(SHOW),
      () => actions.markEpisodeWatched(EPISODE),
      () => actions.unmarkEpisodeWatched(EPISODE),
      () => actions.setSeasonWatched(SHOW, 1, true),
      () => actions.pauseShow(SHOW),
      () => actions.stopShow(SHOW),
      () => actions.resumeShow(SHOW),
      () => actions.removeShow(SHOW),
      () => actions.addToWatchlist(SHOW),
      () => actions.setMovieStatus(MOVIE, "watchlist"),
      () => actions.removeMovie(MOVIE),
      () => actions.addMovieToWatchlist(MOVIE),
    ]) {
      revalidatePath.mockClear();
      expect(await run(), String(run)).toEqual({ ok: true });
      expect(revalidatePath.mock.calls, String(run)).toEqual([["/", "layout"]]);
    }

    revalidatePath.mockClear();
    await quiet(() => actions.refreshShow(SHOW), { ok: true });
  });
});
