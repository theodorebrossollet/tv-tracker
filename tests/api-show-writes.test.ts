import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getShowDetails: vi.fn(),
  getAllEpisodes: vi.fn(),
}));

const showRoute = await import("@/app/api/v1/shows/[id]/route");
const status = await import("@/app/api/v1/shows/[id]/status/route");
const startOver = await import("@/app/api/v1/shows/[id]/start-over/route");
const refresh = await import("@/app/api/v1/shows/[id]/refresh/route");
const season = await import("@/app/api/v1/shows/[id]/seasons/[season]/watched/route");
const rating = await import("@/app/api/v1/episodes/[id]/rating/route");
const { prisma } = await import("@/lib/prisma");
const tmdb = await import("@/lib/tmdb");
const { addSession, addShow, read } = await import("./api-helpers");
const { resetDatabase, seedUser, statusOf } = await import("./helpers");

// The rules of each write are tested with its service. Here: that the right one
// is called, that the answer is the page as it now is, whose rows change, and
// that the website hears about it.

const NOW = new Date("2026-12-22T15:00:00.000Z");
const T = { me: "a".repeat(64), other: "b".repeat(64) };
const as = (token: string) => ({ authorization: `Bearer ${token}` });

interface Options {
  id?: string;
  season?: string;
  query?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = (
  request: Request,
  context: { params: Promise<{ id: string; season: string }> },
) => Promise<Response>;

const call = (route: Handler, options: Options = {}) =>
  route(
    new Request(`https://example.test/api/v1/x${options.query ?? ""}`, {
      method: "POST",
      headers: options.headers ?? as(T.me),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    {
      params: Promise.resolve({
        id: options.id ?? "100",
        season: options.season ?? "2",
      }),
    },
  ).then(read);

/** Every write, as a change that would go through for "me". */
const WRITES: Array<[string, Handler, Options]> = [
  ["set status", status.PUT, { body: { status: "paused" } }],
  ["untrack", status.DELETE, {}],
  ["start over", startOver.POST, {}],
  ["refresh", refresh.POST, {}],
  ["mark a season", season.PUT, {}],
  ["unmark a season", season.DELETE, { season: "1" }],
  ["rate", rating.PUT, { id: "100-s1e1", body: { rating: 3 } }],
  ["clear a rating", rating.DELETE, { id: "100-s1e2" }],
];

/** Everything one account has that these writes can touch. */
const rowsOf = async (userId: string) => ({
  tracked: await prisma.trackedShow.findMany({ where: { userId } }),
  watched: await prisma.watchedEpisode.findMany({
    where: { userId },
    orderBy: { episodeId: "asc" },
  }),
  runs: await prisma.showRun.findMany({ where: { userId } }),
});

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  revalidatePath.mockClear();
  vi.mocked(tmdb.getShowDetails)
    .mockReset()
    .mockRejectedValue(new tmdb.TmdbError("Not found.", 404));
  vi.mocked(tmdb.getAllEpisodes).mockReset().mockResolvedValue([]);
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await addShow("me", {
    id: "100",
    name: "Harbour Lights",
    status: "watching",
    seasons: [
      ["2024-03-01", "2024-03-08"],
      ["2026-12-08", "2026-12-15", "2026-12-24"],
    ],
    watched: [
      ["100-s1e1", "2026-12-18T20:15:00.000Z"],
      ["100-s1e2", "2026-12-19T20:15:00.000Z", 7],
    ],
  });
  await prisma.trackedShow.create({
    data: { userId: "other", showId: "100", status: "watching" },
  });
  await prisma.watchedEpisode.createMany({
    data: ["100-s1e1", "100-s1e2"].map((episodeId) => ({
      userId: "other",
      episodeId,
      rating: 2,
    })),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("every write from the show page", () => {
  it.each(WRITES)("%s answers with the page as it now is", async (_, route, options) => {
    const answer = await call(route, { ...options, query: "?season=1" });

    expect(answer.status).toBe(200);
    expect(answer.body.season.seasonNumber).toBe(1);
    expect(answer).toEqual(await call(showRoute.GET as Handler, { query: "?season=1" }));
  });

  it.each(WRITES)("%s leaves everyone else's rows alone", async (_, route, options) => {
    const before = await rowsOf("me");
    await call(route, { ...options, headers: as(T.other) });
    expect(await rowsOf("me")).toEqual(before);
  });

  it.each(WRITES)("%s needs a bearer token, cookie or not", async (_, route, options) => {
    const before = await rowsOf("me");
    for (const cookie of ["", `tvt_session=${T.me}`]) {
      expect(await call(route, { ...options, headers: { cookie } })).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
    expect(await rowsOf("me")).toEqual(before);
  });

  it.each(WRITES)("%s refuses what isn't an id", async (_, route, options) => {
    const { status: code } = await call(route, { ...options, id: "../x" });
    expect([400, 403, 404]).toContain(code);
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("/api/v1/shows/:id/status", () => {
  it("moves between the statuses on offer", async () => {
    for (const [next, targets] of [
      ["paused", ["watching", "stopped"]],
      ["stopped", ["watching", "paused"]],
      ["watching", ["paused", "stopped"]],
    ] as const) {
      revalidatePath.mockClear();
      expect((await call(status.PUT, { body: { status: next } })).body).toMatchObject({
        status: next,
        statusTargets: targets,
      });
      expect(revalidatePath).toHaveBeenCalledOnce();
    }
  });

  it("untracks, keeping what was watched, and tracks again", async () => {
    expect((await call(status.DELETE)).body).toMatchObject({
      status: null,
      statusTargets: ["watchlist"],
      watchedCount: 2,
    });
    expect(await statusOf("100", "me")).toBeNull();

    // Adding a show checks TMDB first, as on the web.
    vi.mocked(tmdb.getShowDetails).mockResolvedValue({
      id: 100,
      name: "Harbour Lights",
      seasonNumbers: [1, 2],
    } as Awaited<ReturnType<typeof tmdb.getShowDetails>>);
    expect((await call(status.PUT, { body: { status: "watchlist" } })).body.status).toBe(
      "watchlist",
    );
  });

  it("refuses a move the service doesn't have", async () => {
    expect(await call(status.PUT, { body: { status: "watching" } })).toMatchObject({
      status: 403,
      code: "not_allowed",
    });
    // Already tracked, so nothing changes and the website isn't told.
    expect((await call(status.PUT, { body: { status: "watchlist" } })).body.status).toBe(
      "watching",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses anything that isn't a status", async () => {
    for (const body of [{ status: "constructor" }, { status: null }, {}, [], undefined]) {
      expect(await call(status.PUT, { body })).toMatchObject({ status: 400, code: "invalid" });
    }
  });
});

describe("/api/v1/shows/:id/seasons/:season/watched", () => {
  it("marks what is out, and unmarks it", async () => {
    expect((await call(season.PUT)).body).toMatchObject({
      watchedCount: 4,
      fullyWatched: true,
      seasons: [{ allWatched: true }, { watchedCount: 2, allWatched: true }],
    });
    expect(revalidatePath).toHaveBeenCalledOnce();
    expect((await call(season.DELETE)).body).toMatchObject({
      watchedCount: 2,
      seasons: [{ watchedCount: 2 }, { watchedCount: 0 }],
    });
  });

  it("refuses a season that isn't a number", async () => {
    for (const bad of ["", "two", "-1", "1e1", "99999"]) {
      expect(await call(season.PUT, { season: bad })).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
  });
});

describe("/api/v1/episodes/:id/rating", () => {
  it("rates and clears", async () => {
    const rate = (body: unknown) => call(rating.PUT, { id: "100-s1e1", query: "?season=1", body });

    expect((await rate({ rating: 9 })).body).toMatchObject({
      ratingAverage: 8,
      season: { ratingAverage: 8, episodes: [{ rating: 9 }, { rating: 7 }] },
    });
    expect(revalidatePath).toHaveBeenCalledOnce();
    const cleared = await call(rating.DELETE, { id: "100-s1e1", query: "?season=1" });
    expect(cleared.body.season.episodes[0].rating).toBeNull();
  });

  it("refuses an unwatched episode, and what isn't a rating", async () => {
    expect(await call(rating.PUT, { id: "100-s2e1", body: { rating: 9 } })).toMatchObject({
      status: 403,
      code: "not_allowed",
    });
    for (const body of [{ rating: 11 }, { rating: "9" }, { rating: null }, {}]) {
      expect(await call(rating.PUT, { id: "100-s1e2", body })).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
    expect((await rowsOf("me")).watched[1].rating).toBe(7);
  });
});

describe("POST /api/v1/shows/:id/start-over", () => {
  it("archives this run and begins the next, once", async () => {
    expect((await call(startOver.POST)).body).toMatchObject({
      watchedCount: 0,
      runNumber: 2,
      canStartOver: false,
      pastRuns: [{ runNumber: 1, episodeCount: 2, ratingAverage: 7 }],
      season: { seasonNumber: 1 },
    });
    expect(await call(startOver.POST)).toMatchObject({ status: 403, code: "not_allowed" });
    expect((await rowsOf("me")).runs).toHaveLength(1);
  });
});

describe("POST /api/v1/shows/:id/refresh", () => {
  it("does nothing moments after the last one", async () => {
    expect((await call(refresh.POST)).status).toBe(200);
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says so when TMDB can't be reached", async () => {
    await prisma.show.update({
      where: { id: "100" },
      data: { lastSynced: new Date("2026-12-22T09:00:00.000Z") },
    });
    vi.mocked(tmdb.getShowDetails).mockRejectedValue(new tmdb.TmdbError("Down.", 500));

    expect(await call(refresh.POST)).toMatchObject({ status: 502, code: "upstream" });
  });
});
