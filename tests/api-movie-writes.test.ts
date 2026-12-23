import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieDetails: vi.fn(),
}));

const movieRoute = await import("@/app/api/v1/movies/[id]/route");
const status = await import("@/app/api/v1/movies/[id]/status/route");
const rating = await import("@/app/api/v1/movies/[id]/rating/route");
const watchAgain = await import("@/app/api/v1/movies/[id]/watch-again/route");
const { prisma } = await import("@/lib/prisma");
const tmdb = await import("@/lib/tmdb");
const { addSession, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// As in `api-show-writes.test.ts`: the rules are tested with each service.

const NOW = new Date("2026-12-22T15:00:00.000Z");
const WATCHED_AT = "2026-12-19T22:30:00.000Z";
const T = { me: "a".repeat(64), other: "b".repeat(64) };
const as = (token: string) => ({ authorization: `Bearer ${token}` });

interface Options {
  id?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = typeof status.PUT;

const call = (route: Handler, { id = "603", body, headers = as(T.me) }: Options = {}) =>
  route(
    new Request("https://example.test/api/v1/x", {
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  ).then(read);

/** Every write, as a change that goes through for a watched movie. */
const WRITES: Array<[string, Handler, Options]> = [
  ["set status", status.PUT, { body: { status: "watchlist" } }],
  ["untrack", status.DELETE, {}],
  ["rate", rating.PUT, { body: { rating: 3 } }],
  ["clear a rating", rating.DELETE, {}],
  ["watch again", watchAgain.POST, {}],
];

const rowsOf = async (userId: string) => ({
  tracked: await prisma.trackedMovie.findMany({ where: { userId } }),
  past: await prisma.pastMovieWatch.findMany({ where: { userId } }),
});

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  revalidatePath.mockClear();
  vi.mocked(tmdb.getMovieDetails)
    .mockReset()
    .mockRejectedValue(new tmdb.TmdbError("Not found.", 404));
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await prisma.movie.create({ data: { id: "603", title: "Low Tide" } });
  await prisma.trackedMovie.createMany({
    data: ["me", "other"].map((userId) => ({
      userId,
      movieId: "603",
      status: "watched",
      watchedAt: new Date(WATCHED_AT),
      rating: 9,
    })),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("every write from the movie page", () => {
  it.each(WRITES)("%s answers with the page as it now is", async (_, route, options) => {
    const answer = await call(route, options);

    expect(answer.status).toBe(200);
    expect(answer).toEqual(await call(movieRoute.GET));
    expect(revalidatePath).toHaveBeenCalledOnce();
  });

  it.each(WRITES)("%s leaves everyone else's rows alone", async (_, route, options) => {
    const before = await rowsOf("me");
    expect((await call(route, { ...options, headers: as(T.other) })).status).toBe(200);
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
    for (const id of ["../x", "abc", ""]) {
      expect(await call(route, { ...options, id })).toMatchObject({
        status: 404,
        code: "not_found",
      });
    }
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("/api/v1/movies/:id/status", () => {
  it("moves between the statuses, dropping the date and rating with the watch", async () => {
    for (const [next, body] of [
      ["not_interested", { statusTargets: ["watchlist", "watched"], watchedAt: null, rating: null }],
      ["watchlist", { statusTargets: ["watched", "not_interested"], watchedAt: null }],
      ["watched", { watchedAt: NOW.toISOString(), rating: null }],
    ] as const) {
      expect((await call(status.PUT, { body: { status: next } })).body).toMatchObject({
        status: next,
        ...body,
      });
    }
  });

  it("untracks, and tracks a movie nobody has", async () => {
    expect((await call(status.DELETE)).body).toMatchObject({
      status: null,
      statusTargets: ["watchlist", "watched"],
      rating: null,
    });

    vi.mocked(tmdb.getMovieDetails).mockResolvedValue({
      id: 7,
      title: "Brand New",
    } as Awaited<ReturnType<typeof tmdb.getMovieDetails>>);
    expect(
      (await call(status.PUT, { id: "7", body: { status: "watched" } })).body,
    ).toMatchObject({ id: "7", title: "Brand New", status: "watched" });
  });

  it("refuses the status it has, and anything that isn't one", async () => {
    expect(await call(status.PUT, { body: { status: "watched" } })).toMatchObject({
      status: 403,
      code: "not_allowed",
    });
    for (const body of [{ status: "watching" }, { status: null }, {}, [], undefined]) {
      expect(await call(status.PUT, { body })).toMatchObject({ status: 400, code: "invalid" });
    }
    expect((await rowsOf("me")).tracked[0].rating).toBe(9);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says so when TMDB can't be reached for a movie nobody has", async () => {
    vi.mocked(tmdb.getMovieDetails).mockRejectedValue(new tmdb.TmdbError("Down.", 500));
    expect(
      await call(status.PUT, { id: "7", body: { status: "watchlist" } }),
    ).toMatchObject({ status: 502, code: "upstream" });
  });
});

describe("/api/v1/movies/:id/rating", () => {
  it("rates and clears", async () => {
    expect((await call(rating.PUT, { body: { rating: 4 } })).body.rating).toBe(4);
    expect((await call(rating.DELETE)).body).toMatchObject({ status: "watched", rating: null });
  });

  it("refuses an unwatched movie, and what isn't a rating", async () => {
    for (const body of [{ rating: 11 }, { rating: "9" }, { rating: null }, {}]) {
      expect(await call(rating.PUT, { body })).toMatchObject({ status: 400, code: "invalid" });
    }
    expect((await rowsOf("me")).tracked[0].rating).toBe(9);

    await call(status.PUT, { body: { status: "watchlist" } });
    expect(await call(rating.PUT, { body: { rating: 9 } })).toMatchObject({
      status: 403,
      code: "not_allowed",
    });
  });
});

describe("POST /api/v1/movies/:id/watch-again", () => {
  it("keeps the last watch and starts another", async () => {
    expect((await call(watchAgain.POST)).body).toMatchObject({
      status: "watched",
      watchedAt: NOW.toISOString(),
      rating: null,
      pastWatches: [{ watchedAt: WATCHED_AT, rating: 9 }],
    });
  });

  it("refuses a movie that isn't watched", async () => {
    await call(status.DELETE);
    expect(await call(watchAgain.POST)).toMatchObject({ status: 403, code: "not_allowed" });
    expect((await rowsOf("me")).past).toHaveLength(0);
  });
});
