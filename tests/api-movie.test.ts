import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieDetails: vi.fn(),
  getMovieExtras: vi.fn(),
  getMovieWatchProviders: vi.fn(),
  getWatchRegions: vi.fn(),
}));

const { GET: movie } = await import("@/app/api/v1/movies/[id]/route");
const { GET: extras } = await import("@/app/api/v1/movies/[id]/extras/route");
const { prisma } = await import("@/lib/prisma");
const tmdb = await import("@/lib/tmdb");
const { addSession, day, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// As in `api-show.test.ts`: the rules are tested where they live. Here, that
// each response is what the app was promised, and is the caller's own.

const T = { me: "a".repeat(64), other: "b".repeat(64) };
const ROUTES = [movie, extras];

const get = (
  route: typeof movie,
  token: string | null = T.me,
  query = "",
  id = "603",
) =>
  route(
    new Request(`https://example.test/api/v1/x${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    { params: Promise.resolve({ id }) },
  ).then(read);

const service = (id: number, name: string) => ({
  id,
  name,
  logoPath: `/logo-${id}.jpg`,
});
const country = (code: string, offers: object) => ({
  code,
  link: `https://www.themoviedb.org/movie/603/watch?locale=${code}`,
  flatrate: [],
  free: [],
  rent: [],
  buy: [],
  ...offers,
});
const down = new tmdb.TmdbError("TMDB is unavailable.", 500);

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  vi.mocked(tmdb.getMovieDetails)
    .mockReset()
    .mockRejectedValue(new tmdb.TmdbError("Not found.", 404));
  vi.mocked(tmdb.getMovieExtras)
    .mockReset()
    .mockResolvedValue({
      tagline: "The tide always knows.",
      score: 7.8,
      voteCount: 1200,
      collection: "The Harbour Collection",
      directors: ["Ada Moreau"],
      cast: [
        { id: 1, name: "Lena Voss", character: "The Keeper", profilePath: "/lena.jpg" },
        { id: 2, name: "Tom Reyes", character: null, profilePath: null },
      ],
      trailer: { key: "abc", name: "Official Trailer", type: "Trailer" },
    });
  vi.mocked(tmdb.getMovieWatchProviders)
    .mockReset()
    .mockResolvedValue([
      country("BE", { flatrate: [service(8, "Streamly")] }),
      country("FR", { rent: [service(11, "Rentals")] }),
    ]);
  vi.mocked(tmdb.getWatchRegions)
    .mockReset()
    .mockResolvedValue([
      { code: "BE", name: "Belgium" },
      { code: "FR", name: "France" },
    ]);

  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await prisma.settings.create({
    data: { userId: "me", country: "FR", providerIds: "8" },
  });
});

afterEach(() => vi.restoreAllMocks());

async function seedEverything() {
  await prisma.movie.create({
    data: {
      id: "603",
      title: "Low Tide",
      posterPath: "/poster-603.jpg",
      backdropPath: "/backdrop-603.jpg",
      overview: "A lighthouse keeper takes a lodger.",
      releaseDate: day("2019-11-20"),
      runtime: 95,
      genres: "Drama",
      tracked: {
        create: {
          userId: "me",
          status: "watched",
          watchedAt: new Date("2026-12-19T22:30:00.000Z"),
          rating: 9,
        },
      },
      pastWatches: {
        create: [
          { userId: "me", watchedAt: new Date("2020-02-01T21:00:00.000Z"), rating: 7 },
          { userId: "me", watchedAt: new Date("2023-05-05T21:00:00.000Z") },
        ],
      },
    },
  });
  await prisma.list.create({
    data: {
      id: "list-1",
      userId: "me",
      name: "Rainy days",
      items: { create: { id: "item-1", movieId: "603" } },
    },
  });
}

describe("GET /api/v1/movies/:id", () => {
  it("matches the fixture", async () => {
    await seedEverything();

    expect(await get(movie)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("movie"),
    });
  });

  it("gives another account the movie with none of my history", async () => {
    await seedEverything();

    const mine = await fixture("movie");
    expect((await get(movie, T.other)).body).toEqual({
      ...mine,
      status: null,
      statusTargets: ["watchlist", "watched"],
      watchedAt: null,
      rating: null,
      pastWatches: [],
      resetHistory: null,
      lists: [],
    });
  });

  it("shows a movie nobody has, without keeping it", async () => {
    vi.mocked(tmdb.getMovieDetails).mockResolvedValue({
      id: 603,
      title: "Brand New",
      posterPath: null,
      backdropPath: "/new.jpg",
      overview: null,
      releaseDate: null,
      runtime: null,
      status: null,
      genres: null,
    });

    expect((await get(movie)).body).toMatchObject({
      id: "603",
      title: "Brand New",
      backdropUrl: "https://image.tmdb.org/t/p/w1280/new.jpg",
      posterUrl: null,
      metaLine: null,
      releaseDate: null,
      status: null,
    });
    expect(await prisma.movie.count()).toBe(0);
  });

  it("arrives without the lists or past watches when they can't be read", async () => {
    await seedEverything();
    vi.spyOn(prisma.list, "findMany").mockRejectedValue(new Error("no table"));
    vi.spyOn(prisma.pastMovieWatch, "findMany").mockRejectedValue(
      new Error("no table"),
    );

    expect((await get(movie)).body).toEqual({
      ...(await fixture("movie")),
      lists: null,
      pastWatches: null,
      resetHistory: { watched: true, pastWatches: null },
    });
  });
});

describe("GET /api/v1/movies/:id/extras", () => {
  it("matches the fixture", async () => {
    expect(await get(extras)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("movie-extras"),
    });
  });

  it("browses another country, and uses the caller's own settings", async () => {
    expect((await get(extras, T.me, "?country=BE")).body.watch).toMatchObject({
      selected: { code: "BE" },
      elsewhere: [{ code: "BE" }],
    });
    // No country set, so the first one, and nowhere is "elsewhere".
    expect((await get(extras, T.other)).body.watch).toMatchObject({
      selected: { code: "BE" },
      elsewhere: [],
    });
  });

  it("loses only the half TMDB couldn't give", async () => {
    const whole = await fixture("movie-extras");

    vi.mocked(tmdb.getMovieExtras).mockRejectedValueOnce(down);
    expect((await get(extras)).body).toEqual({ ...whole, details: null });

    vi.mocked(tmdb.getWatchRegions).mockRejectedValueOnce(down);
    expect((await get(extras)).body).toEqual({ ...whole, watch: null });
  });

  it("is an error when it has neither", async () => {
    vi.mocked(tmdb.getMovieExtras).mockRejectedValue(down);
    vi.mocked(tmdb.getMovieWatchProviders).mockRejectedValue(down);
    expect(await get(extras)).toMatchObject({ status: 502, code: "upstream" });
  });
});

describe("both", () => {
  it("need a session, before anything is fetched", async () => {
    for (const route of ROUTES) {
      expect(await get(route, null)).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
    expect(tmdb.getMovieExtras).not.toHaveBeenCalled();
  });

  it("refuse anything that isn't an id without asking TMDB", async () => {
    for (const route of ROUTES) {
      for (const id of ["abc", "1/credits", "1?x=y", "-1", ""]) {
        expect(await get(route, T.me, "", id), id).toMatchObject({
          status: 404,
          code: "not_found",
        });
      }
    }
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
    expect(tmdb.getMovieExtras).not.toHaveBeenCalled();
  });

  it("are not found when TMDB doesn't know the id", async () => {
    const unknown = new tmdb.TmdbError("Not found.", 404);
    vi.mocked(tmdb.getMovieExtras).mockRejectedValue(unknown);
    vi.mocked(tmdb.getMovieWatchProviders).mockRejectedValue(unknown);

    for (const route of ROUTES) {
      expect(await get(route)).toMatchObject({ status: 404, code: "not_found" });
    }
  });
});
