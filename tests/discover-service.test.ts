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

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getShowDetails: vi.fn(),
  getShowCast: vi.fn(async () => []),
  getShowTrailer: vi.fn(async () => null),
  getWatchProviders: vi.fn(),
  getMovieDetails: vi.fn(),
  getMovieExtras: vi.fn(),
}));

const tmdb = await import("@/lib/tmdb");
const service = await import("@/lib/services/discover");
const actions = await import("@/app/discover-actions");
const { MAX_DISMISSED } = await import("@/lib/discover-limits");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedUser, TEST_USER_ID } = await import("./helpers");

// What the service adds to what `discover-actions.test.ts` and
// `discover-details.test.ts` already cover through the actions: the codes, the
// checks an API's JSON body needs, and who refreshes the web's cache.

const OTHER = "other";
const BY_KIND = ["dismissSuggestion", "loadCardDetails"] as const;

const hidden = (userId: string) =>
  prisma.dismissedSuggestion.count({ where: { userId } });

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await seedUser();
  await seedUser(OTHER);
  vi.mocked(tmdb.getShowDetails).mockResolvedValue({
    overview: "A show.",
    genres: "Drama",
  } as never);
  vi.mocked(tmdb.getWatchProviders).mockResolvedValue(
    ["FR", "US"].map((code) => ({
      code,
      link: null,
      flatrate: [{ id: 1, name: `Service ${code}`, logoPath: null }],
      free: [],
      rent: [],
      buy: [],
    })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Discover services", () => {
  it("act for the given user only", async () => {
    await service.dismissSuggestion(OTHER, "movie", "603");
    expect(await service.dismissSuggestion(TEST_USER_ID, "movie", "603")).toEqual({
      ok: true,
    });
    expect([await hidden(TEST_USER_ID), await hidden(OTHER)]).toEqual([1, 1]);

    expect(await service.resetDismissedSuggestions(TEST_USER_ID)).toEqual({
      ok: true,
      count: 1,
    });
    expect([await hidden(TEST_USER_ID), await hidden(OTHER)]).toEqual([0, 1]);

    // Where a title streams depends on the account's own country.
    await prisma.settings.create({ data: { userId: TEST_USER_ID, country: "FR" } });
    await prisma.settings.create({ data: { userId: OTHER, country: "US" } });
    const mine = await service.loadCardDetails(TEST_USER_ID, "show", "1399");
    const theirs = await service.loadCardDetails(OTHER, "show", "1399");
    expect(mine).toMatchObject({ details: { providers: ["Service FR"] } });
    expect(theirs).toMatchObject({ details: { providers: ["Service US"] } });
  });

  // A JSON body can hold any of these. The last id can't be turned into text,
  // so a pattern check that ran before the type check would throw.
  it.each(BY_KIND)("%s calls a malformed kind or id invalid", async (name) => {
    for (const bad of ["tv", "", null, undefined, 1, {}, ["movie"]]) {
      expect(await service[name](TEST_USER_ID, bad as never, "603")).toEqual({
        ok: false,
        code: "invalid",
        error: "Unknown suggestion type.",
      });
    }
    for (const kind of ["movie", "show"]) {
      for (const bad of [
        603,
        "603/x",
        "",
        "1".repeat(13),
        null,
        undefined,
        {},
        ["603"],
        { toString: null, valueOf: null },
      ]) {
        expect(await service[name](TEST_USER_ID, kind, bad as never)).toEqual({
          ok: false,
          code: "invalid",
          error: "Invalid title id.",
        });
      }
    }
    expect(await hidden(TEST_USER_ID)).toBe(0);
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
  });

  it("dismissSuggestion: limited at the cap", async () => {
    await prisma.dismissedSuggestion.createMany({
      data: Array.from({ length: MAX_DISMISSED }, (_, i) => ({
        userId: TEST_USER_ID,
        kind: "movie",
        tmdbId: String(i + 1),
      })),
    });
    expect(
      await service.dismissSuggestion(TEST_USER_ID, "movie", "999999"),
    ).toEqual({
      ok: false,
      code: "limited",
      error: "Too many hidden suggestions. Show some again in Settings.",
    });
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.DismissedSuggestion");
    const table = prisma.dismissedSuggestion;
    vi.spyOn(table, "upsert").mockRejectedValueOnce(behind);
    vi.spyOn(table, "deleteMany").mockRejectedValueOnce(behind);

    const updating = { ok: false, code: "updating" };
    expect(
      await service.dismissSuggestion(TEST_USER_ID, "movie", "603"),
    ).toMatchObject(updating);
    expect(await service.resetDismissedSuggestions(TEST_USER_ID)).toMatchObject(
      updating,
    );
  });

  it("loadCardDetails: one message, but a code for each cause", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    for (const [cause, code] of [
      [new tmdb.TmdbError("down"), "upstream"],
      [new Error("no such column: main.Settings.country"), "updating"],
      [new Error("boom"), "unexpected"],
    ] as const) {
      vi.mocked(tmdb.getShowDetails).mockRejectedValueOnce(cause);
      expect(await service.loadCardDetails(TEST_USER_ID, "show", "1399")).toEqual(
        { ok: false, code, error: "Couldn't load details." },
      );
    }
  });

  it("never refresh the web's cache themselves", async () => {
    await service.dismissSuggestion(TEST_USER_ID, "movie", "603");
    await service.resetDismissedSuggestions(TEST_USER_ID);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("Discover actions", () => {
  it("refresh the web's cache after a change only", async () => {
    await actions.dismissSuggestion("tv", "603");
    await actions.loadCardDetails("show", "1399");
    expect(revalidatePath).not.toHaveBeenCalled();

    await actions.dismissSuggestion("movie", "603");
    expect(revalidatePath.mock.calls).toEqual([["/", "layout"]]);
    await actions.resetDismissedSuggestions();
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });
});
