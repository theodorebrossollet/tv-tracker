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

const service = await import("@/lib/services/rewatch");
const actions = await import("@/app/rewatch-actions");
const { MAX_PAST_RUNS, MAX_PAST_WATCHES } = await import("@/lib/rewatch");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow, seedUser, TEST_USER_ID } = await import(
  "./helpers"
);

// What the service adds to what `rewatch-actions.test.ts` already covers
// through the actions: the codes, the checks an API's JSON body needs, and who
// refreshes the web's cache.

const OTHER = "other";
const SHOW = "101";
const MOVIE = "603";
const CALLS = [
  ["startShowOver", SHOW],
  ["watchMovieAgain", MOVIE],
  ["resetShowHistory", SHOW],
  ["resetMovieHistory", MOVIE],
] as const;

/** Everything rewatch can change, for one account. */
async function historyOf(userId: string) {
  const where = { userId };
  return {
    watched: await prisma.watchedEpisode.count({ where }),
    runs: await prisma.showRun.count({ where }),
    shows: await prisma.trackedShow.findMany({ where }),
    movies: await prisma.trackedMovie.findMany({ where }),
    pastWatches: await prisma.pastMovieWatch.count({ where }),
  };
}

function seedPastRuns(count: number) {
  return prisma.showRun.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      userId: TEST_USER_ID,
      showId: SHOW,
      runNumber: i + 1,
    })),
  });
}

function seedPastWatches(count: number) {
  return prisma.pastMovieWatch.createMany({
    data: Array.from({ length: count }, () => ({
      userId: TEST_USER_ID,
      movieId: MOVIE,
      watchedAt: new Date(),
    })),
  });
}

/** Both accounts are part-way through the same show and have seen the movie. */
beforeEach(async () => {
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser();
  await seedUser(OTHER);

  const { episodeIds } = await seedShow({
    offsets: [-5],
    status: "watching",
    watched: [0],
  });
  await prisma.trackedShow.create({
    data: { userId: OTHER, showId: SHOW, status: "watching" },
  });
  await prisma.watchedEpisode.create({
    data: { userId: OTHER, episodeId: episodeIds[0] },
  });
  await prisma.movie.create({ data: { id: MOVIE, title: "Movie" } });
  for (const userId of [TEST_USER_ID, OTHER]) {
    await prisma.trackedMovie.create({
      data: { userId, movieId: MOVIE, status: "watched", watchedAt: new Date() },
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rewatch services", () => {
  it.each(CALLS)("%s changes the given user only", async (name, id) => {
    const [mine, theirs] = [await historyOf(TEST_USER_ID), await historyOf(OTHER)];

    expect(await service[name](TEST_USER_ID, id)).toEqual({ ok: true });

    expect(await historyOf(TEST_USER_ID)).not.toEqual(mine);
    expect(await historyOf(OTHER)).toEqual(theirs);
  });

  // A JSON body can hold any of these. An object is the one that matters most:
  // Prisma would read it as a filter and a reset would delete all it matches.
  it.each(CALLS)("%s calls a malformed id invalid", async (name, id) => {
    const before = await historyOf(TEST_USER_ID);

    for (const bad of [Number(id), `${id}/x`, "", null, undefined, {}, { not: "x" }, [id]]) {
      expect(await service[name](TEST_USER_ID, bad as never)).toEqual({
        ok: false,
        code: "invalid",
        error: id === SHOW ? "Missing show id." : "Missing movie id.",
      });
    }
    expect(await historyOf(TEST_USER_ID)).toEqual(before);
  });

  it("startShowOver: not_found for a show that isn't tracked", async () => {
    await prisma.trackedShow.deleteMany({ where: { userId: TEST_USER_ID } });
    expect(await service.startShowOver(TEST_USER_ID, SHOW)).toEqual({
      ok: false,
      code: "not_found",
      error: "Show isn't on your lists.",
    });
  });

  it("not_allowed when there is nothing to act on", async () => {
    await prisma.watchedEpisode.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.trackedMovie.updateMany({
      where: { userId: TEST_USER_ID },
      data: { status: "watchlist", watchedAt: null },
    });

    const errors = [];
    for (const [name, id] of CALLS) {
      const result = await service[name](TEST_USER_ID, id);
      expect(result).toMatchObject({ ok: false, code: "not_allowed" });
      errors.push(!result.ok && result.error);
    }
    expect(errors).toEqual([
      "Nothing to start over.",
      "Mark it watched first.",
      "Nothing to reset.",
      "Nothing to reset.",
    ]);
  });

  it("limited at the cap, also when only the SQL notices", async () => {
    await seedPastRuns(MAX_PAST_RUNS);
    await seedPastWatches(MAX_PAST_WATCHES);
    const show = {
      ok: false,
      code: "limited",
      error: "This show has reached the limit of 20 past runs.",
    };
    const movie = {
      ok: false,
      code: "limited",
      error: "This movie has reached the limit of 20 past watches.",
    };

    expect(await service.startShowOver(TEST_USER_ID, SHOW)).toEqual(show);
    expect(await service.watchMovieAgain(TEST_USER_ID, MOVIE)).toEqual(movie);

    // The first read is stale, as if another call landed in between.
    vi.spyOn(prisma.showRun, "count").mockResolvedValueOnce(0 as never);
    vi.spyOn(prisma.pastMovieWatch, "count").mockResolvedValueOnce(0 as never);
    expect(await service.startShowOver(TEST_USER_ID, SHOW)).toEqual(show);
    expect(await service.watchMovieAgain(TEST_USER_ID, MOVIE)).toEqual(movie);
  });

  it.each(CALLS)("%s says updating when the database is behind", async (name, id) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(
      new Error("no such table: main.ShowRun"),
    );
    expect(await service[name](TEST_USER_ID, id)).toMatchObject({
      ok: false,
      code: "updating",
    });
  });

  it.each(CALLS)("%s never refreshes the web's cache itself", async (name, id) => {
    await service[name](TEST_USER_ID, id);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("rewatch actions", () => {
  it.each(CALLS)("%s refreshes the cache after a change only", async (name, id) => {
    await actions[name]("999");
    expect(revalidatePath).not.toHaveBeenCalled();

    expect(await actions[name](id)).toEqual({ ok: true });
    expect(revalidatePath.mock.calls).toEqual([["/", "layout"]]);
  });
});
