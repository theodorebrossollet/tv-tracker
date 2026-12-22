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

const service = await import("@/lib/services/ratings");
const actions = await import("@/app/rating-actions");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow, seedUser, TEST_USER_ID } = await import(
  "./helpers"
);

// What the service adds to what `rating-actions.test.ts` already covers through
// the actions: the codes, the checks an API's JSON body needs, and who
// refreshes the web's cache.

const OTHER = "other";
const NOT_WATCHED = {
  ok: false,
  code: "not_allowed",
  error: "Mark it watched first.",
};
const BAD_RATING = {
  ok: false,
  code: "invalid",
  error: "That rating isn't available.",
};

let episodeId: string;

async function ratingsOf(userId: string) {
  const movie = await prisma.trackedMovie.findUnique({
    where: { userId_movieId: { userId, movieId: "603" } },
  });
  const episode = await prisma.watchedEpisode.findUnique({
    where: { userId_episodeId: { userId, episodeId } },
  });
  return [movie?.rating, episode?.rating];
}

/** Both accounts have watched the same movie and episode, rated 4. */
beforeEach(async () => {
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser();
  await seedUser(OTHER);

  ({
    episodeIds: [episodeId],
  } = await seedShow({ offsets: [-5], status: "watching", watched: [0] }));
  await prisma.movie.create({ data: { id: "603", title: "Movie 603" } });
  for (const userId of [TEST_USER_ID, OTHER]) {
    await prisma.trackedMovie.create({
      data: {
        userId,
        movieId: "603",
        status: "watched",
        watchedAt: new Date(),
        rating: 4,
      },
    });
    await prisma.watchedEpisode.upsert({
      where: { userId_episodeId: { userId, episodeId } },
      create: { userId, episodeId, rating: 4 },
      update: { rating: 4 },
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rating services", () => {
  it("rate for the given user only", async () => {
    expect(await service.rateMovie(TEST_USER_ID, "603", 9)).toEqual({ ok: true });
    expect(await service.rateEpisode(TEST_USER_ID, episodeId, 8)).toEqual({
      ok: true,
    });
    expect(await ratingsOf(TEST_USER_ID)).toEqual([9, 8]);
    expect(await ratingsOf(OTHER)).toEqual([4, 4]);
  });

  // A JSON body can hold any of these. An object is the one that matters most:
  // Prisma would read it as a filter and rate every episode it matches.
  it.each([603, "12/x", "", null, undefined, {}, { not: "x" }, ["603"]])(
    "call the id %j invalid and change nothing",
    async (bad) => {
      expect(await service.rateMovie(TEST_USER_ID, bad as never, 5)).toEqual({
        ok: false,
        code: "invalid",
        error: "Missing movie id.",
      });
      // Free text is a well-formed episode id, just not a known one.
      expect(await service.rateEpisode(TEST_USER_ID, bad as never, 5)).toEqual(
        bad === "12/x"
          ? NOT_WATCHED
          : { ok: false, code: "invalid", error: "Missing episode id." },
      );
      expect(await ratingsOf(TEST_USER_ID)).toEqual([4, 4]);
    },
  );

  it.each([0, 11, 5.5, "7", true, undefined, { increment: 1 }])(
    "call the rating %j invalid and change nothing",
    async (bad) => {
      expect(await service.rateMovie(TEST_USER_ID, "603", bad as never)).toEqual(
        BAD_RATING,
      );
      expect(
        await service.rateEpisode(TEST_USER_ID, episodeId, bad as never),
      ).toEqual(BAD_RATING);
      expect(await ratingsOf(TEST_USER_ID)).toEqual([4, 4]);
    },
  );

  it("don't allow rating what isn't watched, known or not", async () => {
    await prisma.trackedMovie.updateMany({
      where: { userId: TEST_USER_ID },
      data: { status: "watchlist", rating: null },
    });
    await prisma.watchedEpisode.deleteMany({ where: { userId: TEST_USER_ID } });

    // The same answer for "you haven't watched it" (though the other account
    // has) and "no such thing", so neither leaks.
    expect(await service.rateMovie(TEST_USER_ID, "603", 5)).toEqual(NOT_WATCHED);
    expect(await service.rateMovie(TEST_USER_ID, "999", 5)).toEqual(NOT_WATCHED);
    expect(await service.rateEpisode(TEST_USER_ID, episodeId, 5)).toEqual(
      NOT_WATCHED,
    );
    expect(await service.rateEpisode(TEST_USER_ID, "nope", 5)).toEqual(
      NOT_WATCHED,
    );
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such column: main.rating");
    vi.spyOn(prisma.trackedMovie, "updateMany").mockRejectedValueOnce(behind);
    vi.spyOn(prisma.watchedEpisode, "updateMany").mockRejectedValueOnce(behind);

    expect(await service.rateMovie(TEST_USER_ID, "603", 5)).toMatchObject({
      ok: false,
      code: "updating",
    });
    expect(await service.rateEpisode(TEST_USER_ID, episodeId, 5)).toMatchObject({
      ok: false,
      code: "updating",
    });
  });

  it("never refresh the web's cache themselves", async () => {
    await service.rateMovie(TEST_USER_ID, "603", 9);
    await service.rateEpisode(TEST_USER_ID, episodeId, 9);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("rating actions", () => {
  it("refresh the web's cache after a rating, and not after a refusal", async () => {
    await actions.rateMovie("603", 0);
    await actions.rateEpisode("nope", 5);
    expect(revalidatePath).not.toHaveBeenCalled();

    await actions.rateMovie("603", 9);
    expect(revalidatePath.mock.calls).toEqual([["/", "layout"]]);
    await actions.rateEpisode(episodeId, 9);
    expect(revalidatePath.mock.calls).toEqual([
      ["/", "layout"],
      ["/", "layout"],
    ]);
  });
});
