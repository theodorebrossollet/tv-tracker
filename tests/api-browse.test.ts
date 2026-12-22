import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  searchMulti: vi.fn(),
  getRecommendations: vi.fn(),
  getMovieReleaseDates: vi.fn(),
  getMovieDetails: vi.fn(),
  getMovieExtras: vi.fn(),
  getMovieWatchProviders: vi.fn(),
  getShowDetails: vi.fn(),
  getShowCast: vi.fn(),
  getShowTrailer: vi.fn(),
  getWatchProviders: vi.fn(),
  getWatchRegions: vi.fn(),
  getWatchProviderList: vi.fn(),
}));

const { GET: search } = await import("@/app/api/v1/search/route");
const { GET: discover } = await import("@/app/api/v1/discover/route");
const { GET: card } = await import("@/app/api/v1/discover/[kind]/[id]/route");
const { GET: lists } = await import("@/app/api/v1/lists/route");
const { GET: list } = await import("@/app/api/v1/lists/[id]/route");
const { GET: options } = await import("@/app/api/v1/settings/options/route");
const { getDeck, resetDeckThrottleForTests } = await import("@/lib/discover");
const { prisma } = await import("@/lib/prisma");
const tmdb = await import("@/lib/tmdb");
const { addSession, addShow, day, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// Search, Discover, lists and the settings options. As in `api-show.test.ts`:
// the rules are tested where they live. Here, that each response is what the
// app was promised, and is the caller's own.

const T = { me: "a".repeat(64), other: "b".repeat(64) };

const request = (token: string | null, query = "") =>
  new Request(`https://example.test/api/v1/x${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

/** Calls a route with no id in its path. */
const get = (route: typeof search, query = "", token: string | null = T.me) =>
  route(request(token, query), undefined).then(read);

const getCard = (kind: string, id: string, token: string | null = T.me) =>
  card(request(token), { params: Promise.resolve({ kind, id }) }).then(read);

const getList = (id: string, token: string | null = T.me) =>
  list(request(token), { params: Promise.resolve({ id }) }).then(read);

const down = new tmdb.TmdbError("TMDB is unavailable.", 500);

const offers = (code: string, name: string) => ({
  code,
  link: null,
  flatrate: [{ id: 8, name, logoPath: null }],
  free: [],
  rent: [],
  buy: [],
});

const recommendation = (kind: "movie" | "show", id: string, name: string) => ({
  kind,
  id,
  name,
  posterPath: `/poster-${id}.jpg`,
  overview: "Never in a response.",
  year: "2018",
  releaseDate: day("2018-03-01"),
  voteAverage: 8,
  voteCount: 5000,
});

const addMovie = (
  userId: string,
  id: string,
  title: string,
  tracked: { status: string; rating?: number },
) =>
  prisma.movie.create({
    data: {
      id,
      title,
      posterPath: `/poster-${id}.jpg`,
      overview: "Never in a response.",
      releaseDate: day("2019-11-20"),
      runtime: 95,
      tracked: { create: { userId, addedAt: day("2026-11-01"), ...tracked } },
    },
  });

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  resetDeckThrottleForTests();

  vi.mocked(tmdb.searchMulti)
    .mockReset()
    .mockResolvedValue([
      { kind: "tv", id: 603, name: "Harbour Lights", posterPath: "/s.jpg", overview: null, year: "2021" },
      { kind: "movie", id: 603, name: "Low Tide", posterPath: null, overview: null, year: "2019" },
      { kind: "movie", id: 9, name: "High Tide", posterPath: null, overview: null, year: null },
    ]);
  vi.mocked(tmdb.getRecommendations)
    .mockReset()
    .mockImplementation(async (_kind, id) =>
      id === "1"
        ? [recommendation("movie", "50", "Salt"), recommendation("show", "60", "The Pier")]
        : [],
    );
  vi.mocked(tmdb.getMovieReleaseDates).mockReset().mockResolvedValue([]);
  vi.mocked(tmdb.getMovieDetails)
    .mockReset()
    .mockResolvedValue({
      id: 50,
      title: "Salt",
      posterPath: null,
      backdropPath: null,
      overview: "Two brothers and a boat.",
      releaseDate: null,
      runtime: 104,
      status: null,
      genres: "Drama",
    });
  vi.mocked(tmdb.getMovieExtras)
    .mockReset()
    .mockResolvedValue({
      tagline: null,
      score: null,
      voteCount: 0,
      collection: null,
      directors: [],
      cast: [{ id: 1, name: "Lena Voss", character: "Ana", profilePath: "/no.jpg" }],
      trailer: { key: "abc", name: "Official Trailer", type: "Trailer" },
    });
  vi.mocked(tmdb.getMovieWatchProviders)
    .mockReset()
    .mockResolvedValue([offers("BE", "Elsewhere+"), offers("FR", "Streamly")]);
  vi.mocked(tmdb.getWatchRegions)
    .mockReset()
    .mockResolvedValue([
      { code: "BE", name: "Belgium" },
      { code: "FR", name: "France" },
    ]);
  vi.mocked(tmdb.getWatchProviderList)
    .mockReset()
    .mockResolvedValue([
      { id: 8, name: "Streamly", logoPath: "/logo-8.jpg" },
      { id: 11, name: "Rentals", logoPath: null },
    ]);

  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await prisma.settings.create({ data: { userId: "me", country: "FR" } });
});

afterEach(() => vi.restoreAllMocks());

/** A movie and a show that share an id, on a personal and a together list. */
async function seedLists() {
  await addMovie("me", "603", "Low Tide", { status: "watched", rating: 9 });
  await addMovie("me", "604", "Slack Water", { status: "watchlist" });
  await addShow("me", {
    id: "603",
    name: "Harbour Lights",
    status: "watching",
    tmdb: "Ended",
    seasons: [["2021-01-01", "2021-01-08"]],
    watched: [
      ["603-s1e1", "2026-12-01T21:00:00.000Z", 8],
      ["603-s1e2", "2026-12-02T21:00:00.000Z", 7],
    ],
  });
  await prisma.trackedMovie.create({
    data: { userId: "other", movieId: "604", status: "watched", rating: 2 },
  });

  await prisma.list.create({
    data: {
      id: "personal",
      userId: "me",
      name: "Rainy days",
      createdAt: day("2026-11-01"),
      items: {
        create: [
          { id: "p1", movieId: "603", addedAt: day("2026-11-02") },
          { id: "p2", movieId: "604", addedAt: day("2026-11-03") },
          { id: "p3", showId: "603", addedAt: day("2026-11-04") },
        ],
      },
    },
  });
  await prisma.list.create({
    data: {
      id: "together",
      userId: "me",
      name: "With Sam",
      trackSeparately: true,
      createdAt: day("2026-11-05"),
      items: {
        create: [
          { id: "t1", movieId: "603", addedAt: day("2026-11-06") },
          {
            id: "t2",
            movieId: "604",
            addedAt: day("2026-11-07"),
            watchedAt: day("2026-11-08"),
          },
        ],
      },
    },
  });
  await prisma.list.create({
    data: { id: "theirs", userId: "other", name: "Not mine" },
  });
}

/** Three titles rated 8 or more, which is what suggestions need. */
async function seedRatings() {
  await addMovie("me", "1", "The Ferry", { status: "watched", rating: 9 });
  await addMovie("me", "2", "The Quay", { status: "watched", rating: 8 });
  await addMovie("me", "3", "The Buoy", { status: "watched", rating: 8 });
}

describe("GET /api/v1/search", () => {
  it("matches the fixture", async () => {
    await seedLists();

    expect(await get(search, "?q=tide&list=personal")).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("search"),
    });
    expect(tmdb.searchMulti).toHaveBeenLastCalledWith("tide", "all");
  });

  it("shows another account its own statuses, and no list unasked", async () => {
    await seedLists();

    const { body } = await get(search, "?q=tide", T.other);
    expect(
      body.results.map((r: { status: unknown; onList: unknown }) => [r.status, r.onList]),
    ).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it("narrows to one kind, by the name the rest of the API uses", async () => {
    await get(search, "?q=tide&kind=show");
    expect(tmdb.searchMulti).toHaveBeenLastCalledWith("tide", "tv");
    await get(search, "?q=tide&kind=movie");
    expect(tmdb.searchMulti).toHaveBeenLastCalledWith("tide", "movie");
  });

  it("finds nothing for nothing, without asking TMDB", async () => {
    for (const query of ["", "?q=", "?q=%20"]) {
      expect(await get(search, query)).toMatchObject({
        status: 200,
        body: { results: [] },
      });
    }
    expect(tmdb.searchMulti).not.toHaveBeenCalled();
  });

  it("refuses an unknown kind and a list that isn't the caller's", async () => {
    await seedLists();

    expect(await get(search, "?q=tide&kind=tv")).toMatchObject({ status: 400 });
    expect(await get(search, "?q=tide&list=")).toMatchObject({ status: 400 });
    for (const id of ["theirs", "nope"]) {
      expect(await get(search, `?q=tide&list=${id}`)).toMatchObject({
        status: 404,
        code: "not_found",
      });
    }
    expect(tmdb.searchMulti).not.toHaveBeenCalled();
  });

  it("says when TMDB is down", async () => {
    vi.mocked(tmdb.searchMulti).mockRejectedValue(down);
    expect(await get(search, "?q=tide")).toMatchObject({
      status: 502,
      code: "upstream",
    });
  });
});

describe("GET /api/v1/discover", () => {
  it("matches the fixture", async () => {
    await seedRatings();
    await addMovie("me", "4", "Low Tide", { status: "watchlist" });

    expect(await get(discover)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("discover"),
    });
  });

  it("deals the web's cards for the same filters", async () => {
    await seedRatings();
    for (let id = 100; id < 125; id++) {
      await addMovie("me", String(id), `Movie ${id}`, { status: "watchlist" });
    }
    await addShow("me", {
      id: "200",
      name: "A Show",
      status: "watchlist",
      seasons: [["2021-01-01"]],
    });
    await prisma.show.update({
      where: { id: "200" },
      data: { firstAirDate: day("2021-01-01") },
    });

    const dealt: string[] = [];
    for (const [query, filters] of [
      ["", { kind: "any", short: false, shuffle: 0 }],
      ["?kind=show", { kind: "show", short: false, shuffle: 0 }],
      ["?kind=movie&short=1", { kind: "movie", short: true, shuffle: 0 }],
      ["?shuffle=3", { kind: "any", short: false, shuffle: 3 }],
    ] as const) {
      const web = await getDeck("me", filters, { country: "FR" });
      const { body } = await get(discover, query);
      const ids = body.cards.map((c: { kind: string; id: string }) => c.kind + c.id);

      expect(ids.length, query).toBeGreaterThan(0);
      expect(ids, query).toEqual(web.cards.map((c) => c.kind + c.id));
      dealt.push(ids.join());
    }
    // The filters really do change the deck, so matching it means something.
    expect(new Set(dealt).size).toBe(4);
  });

  it("goes by the release date in the caller's own country", async () => {
    await addMovie("me", "4", "Low Tide", { status: "watchlist" });
    vi.mocked(tmdb.getMovieReleaseDates).mockResolvedValue([
      {
        code: "FR",
        name: "France",
        releases: [{ kind: "digital", date: new Date(Date.now() + 86_400_000) }],
      } as never,
    ]);

    expect((await get(discover)).body.cards).toEqual([]);
  });

  it("says why there are no suggestions", async () => {
    await addMovie("me", "4", "Low Tide", { status: "watchlist" });
    expect((await get(discover)).body).toMatchObject({
      cards: [{ id: "4", because: null }],
      needsRatings: true,
      recommendationsUnavailable: false,
    });

    await seedRatings();
    vi.mocked(tmdb.getRecommendations).mockRejectedValue(down);
    expect((await get(discover)).body).toMatchObject({
      cards: [{ id: "4" }],
      needsRatings: false,
      recommendationsUnavailable: true,
    });
  });

  it("deals another account none of my cards", async () => {
    await seedRatings();
    await addMovie("me", "4", "Low Tide", { status: "watchlist" });

    expect((await get(discover, "", T.other)).body).toEqual({
      cards: [],
      needsRatings: true,
      recommendationsUnavailable: false,
    });
  });

  it("refuses an unknown kind", async () => {
    expect(await get(discover, "?kind=tv")).toMatchObject({
      status: 400,
      code: "invalid",
    });
  });
});

describe("GET /api/v1/discover/:kind/:id", () => {
  it("matches the fixture", async () => {
    expect(await getCard("movie", "50")).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("discover-card"),
    });
  });

  it("opens a show, which has no runtime", async () => {
    vi.mocked(tmdb.getShowDetails).mockResolvedValue({
      overview: "A pier.",
      genres: "Drama",
    } as never);
    vi.mocked(tmdb.getShowCast).mockResolvedValue([]);
    vi.mocked(tmdb.getShowTrailer).mockResolvedValue(null);
    vi.mocked(tmdb.getWatchProviders).mockResolvedValue([offers("FR", "Streamly")]);

    expect((await getCard("show", "60")).body).toEqual({
      overview: "A pier.",
      genres: "Drama",
      runtime: null,
      cast: [],
      youtubeKey: null,
      services: ["Streamly"],
    });
  });

  it("names no services to an account with no country", async () => {
    expect((await getCard("movie", "50", T.other)).body.services).toEqual([]);
  });

  it("refuses anything that isn't a title, without asking TMDB", async () => {
    for (const [kind, id] of [
      ["tv", "50"],
      ["movie", "abc"],
      ["movie", "50/credits"],
      ["show", ""],
    ]) {
      expect(await getCard(kind, id), `${kind} ${id}`).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
  });

  it("says when TMDB is down", async () => {
    vi.mocked(tmdb.getMovieDetails).mockRejectedValue(down);
    expect(await getCard("movie", "50")).toMatchObject({
      status: 502,
      code: "upstream",
    });
  });
});

describe("GET /api/v1/lists", () => {
  it("matches the fixture", async () => {
    await seedLists();

    expect(await get(lists)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("lists"),
    });
  });

  it("gives another account only its own", async () => {
    await seedLists();

    expect((await get(lists, "", T.other)).body).toEqual({
      lists: [
        {
          id: "theirs",
          name: "Not mine",
          trackSeparately: false,
          itemCount: 0,
          posterUrls: [],
        },
      ],
    });
  });
});

describe("GET /api/v1/lists/:id", () => {
  it("matches the fixture", async () => {
    await seedLists();

    expect(await getList("personal")).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("list"),
    });
  });

  it("goes by its own ticks on a together list", async () => {
    await seedLists();

    const { body } = await getList("together");
    expect(body).toMatchObject({
      trackSeparately: true,
      toWatch: [{ itemId: "t1", status: "watched", ticked: false }],
      watched: [{ itemId: "t2", status: "watchlist", ticked: true }],
    });
  });

  it("can't tell someone else's list from one that never existed", async () => {
    await seedLists();

    const theirs = await getList("theirs");
    expect(theirs).toMatchObject({ status: 404, code: "not_found" });
    expect(await getList("nope")).toEqual(theirs);
    expect(await getList("personal", T.other)).toEqual(theirs);
  });
});

describe("GET /api/v1/settings/options", () => {
  it("matches the fixture, for the caller's country", async () => {
    expect(await get(options)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("settings-options"),
    });
    expect(tmdb.getWatchProviderList).toHaveBeenLastCalledWith("FR");
  });

  it("offers the US services until a country is picked", async () => {
    await get(options, "", T.other);
    expect(tmdb.getWatchProviderList).toHaveBeenLastCalledWith("US");
  });

  it("loses only the half TMDB couldn't give, and fails without either", async () => {
    const whole = await fixture("settings-options");

    vi.mocked(tmdb.getWatchRegions).mockRejectedValueOnce(down);
    expect((await get(options)).body).toEqual({ ...whole, countries: null });

    vi.mocked(tmdb.getWatchProviderList).mockRejectedValue(down);
    expect((await get(options)).body).toEqual({ ...whole, services: null });

    vi.mocked(tmdb.getWatchRegions).mockRejectedValue(down);
    expect(await get(options)).toMatchObject({ status: 502, code: "upstream" });
  });
});

describe("all of them", () => {
  it("need a session, before anything is fetched", async () => {
    for (const answer of [
      await get(search, "?q=tide", null),
      await get(discover, "", null),
      await getCard("movie", "50", null),
      await get(lists, "", null),
      await getList("personal", null),
      await get(options, "", null),
    ]) {
      expect(answer).toMatchObject({ status: 401, code: "signed_out" });
    }
    for (const call of [tmdb.searchMulti, tmdb.getMovieDetails, tmdb.getWatchRegions]) {
      expect(call).not.toHaveBeenCalled();
    }
  });
});
