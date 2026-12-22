import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SeedShow } from "./api-helpers";

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getShowDetails: vi.fn(),
  getAllEpisodes: vi.fn(),
  getWatchProviders: vi.fn(),
  getWatchRegions: vi.fn(),
  getShowTrailer: vi.fn(),
  getSeasonTrailers: vi.fn(),
}));

const { GET: show } = await import("@/app/api/v1/shows/[id]/route");
const { GET: watch } = await import("@/app/api/v1/shows/[id]/watch/route");
const { GET: about } = await import("@/app/api/v1/shows/[id]/about/route");
const { prisma } = await import("@/lib/prisma");
const { NEW_SHOWS_PER_HOUR } = await import("@/lib/shows");
const tmdb = await import("@/lib/tmdb");
const { addSession, addShow, day, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// The rules these screens show are tested where they live. Here: that each
// response is exactly what the app was promised, and is the caller's own.

const NOW = new Date("2026-12-22T15:00:00.000Z");
const T = { me: "a".repeat(64), other: "b".repeat(64) };
const ROUTES = [show, watch, about];

const get = (
  route: typeof show,
  token: string | null = T.me,
  query = "",
  id = "100",
) =>
  route(
    new Request(`https://example.test/api/v1/x${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    { params: Promise.resolve({ id }) },
  ).then(read);

/** Midway through season 2, with a third season announced. */
const SHOW: SeedShow = {
  id: "100",
  name: "Harbour Lights",
  status: "watching",
  art: true,
  seasons: [
    ["2024-03-01", "2024-03-08"],
    ["2026-12-08", "2026-12-15", "2026-12-24"],
    [null],
  ],
  watched: [
    ["100-s1e1", "2026-12-18T20:15:00.000Z", 8],
    ["100-s1e2", "2026-12-19T20:15:00.000Z"],
    ["100-s2e1", "2026-12-20T20:15:00.000Z", 9],
  ],
};

const service = (id: number, name: string) => ({
  id,
  name,
  logoPath: `/logo-${id}.jpg`,
});
const country = (code: string, offers: object) => ({
  code,
  link: `https://www.themoviedb.org/tv/100/watch?locale=${code}`,
  flatrate: [],
  free: [],
  rent: [],
  buy: [],
  ...offers,
});

beforeEach(async () => {
  // Only the clock: real timers keep Prisma working.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  vi.mocked(tmdb.getShowDetails)
    .mockReset()
    .mockRejectedValue(new tmdb.TmdbError("Not found.", 404));
  vi.mocked(tmdb.getAllEpisodes).mockReset().mockResolvedValue([]);
  vi.mocked(tmdb.getWatchProviders)
    .mockReset()
    .mockResolvedValue([
      country("BE", { flatrate: [service(8, "Streamly"), service(9, "Other")] }),
      country("FR", {
        flatrate: [service(9, "Other")],
        free: [service(10, "Freebie")],
        rent: [service(11, "Rentals")],
        buy: [service(12, "Shop")],
      }),
      country("GB", { free: [service(8, "Streamly")] }),
    ]);
  vi.mocked(tmdb.getWatchRegions)
    .mockReset()
    .mockResolvedValue([
      { code: "BE", name: "Belgium" },
      { code: "FR", name: "France" },
      { code: "ES", name: "Spain" },
    ]);
  vi.mocked(tmdb.getShowTrailer)
    .mockReset()
    .mockResolvedValue({ key: "abc", name: "Official Trailer", type: "Trailer" });
  vi.mocked(tmdb.getSeasonTrailers)
    .mockReset()
    .mockResolvedValue([
      { key: "def", name: "Season 2 Trailer", type: "Trailer", seasonNumber: 2 },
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedEverything() {
  await addShow("me", SHOW);
  await prisma.show.update({
    where: { id: "100" },
    data: {
      overview: "A lighthouse keeper takes a lodger.",
      network: "HBO",
      genres: "Drama",
      firstAirDate: day("2024-03-01"),
      lastSynced: new Date("2026-12-22T12:00:00.000Z"),
    },
  });
  await prisma.showRun.create({
    data: {
      userId: "me",
      showId: "100",
      runNumber: 1,
      archivedAt: new Date("2025-06-01T10:00:00.000Z"),
      archivedWatches: {
        create: [
          { episodeId: "100-s1e1", watchedAt: new Date("2025-04-01T20:00:00.000Z"), rating: 7 },
          { episodeId: "100-s1e2", watchedAt: new Date("2025-04-02T20:00:00.000Z") },
        ],
      },
    },
  });
  await prisma.list.create({
    data: {
      id: "list-1",
      userId: "me",
      name: "Rainy days",
      createdAt: day("2026-11-01"),
      items: { create: { id: "item-1", showId: "100" } },
    },
  });
  await prisma.list.create({
    data: { id: "list-2", userId: "me", name: "Later", createdAt: day("2026-10-01") },
  });
}

describe("GET /api/v1/shows/:id", () => {
  it("matches the fixture", async () => {
    await seedEverything();

    expect(await get(show)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("show"),
    });
  });

  it("gives another season's episodes when asked, and nothing else changes", async () => {
    await seedEverything();
    const { season, ...rest } = (await get(show)).body;
    const asked = (await get(show, T.me, "?season=1")).body;

    expect(season.seasonNumber).toBe(2);
    expect(asked.season).toMatchObject({
      seasonNumber: 1,
      ratingAverage: 8,
      ratingCoverage: "1 of 2 rated",
      episodes: [{ id: "100-s1e1" }, { id: "100-s1e2" }],
    });
    expect(asked).toMatchObject(rest);

    for (const query of ["?season=99", "?season=x", "?season=1.5", "?season=-1"]) {
      expect((await get(show, T.me, query)).body.season.seasonNumber, query).toBe(2);
    }
  });

  it("says why there is nothing to watch, counting down to that episode", async () => {
    await seedEverything();
    await prisma.watchedEpisode.create({
      data: { userId: "me", episodeId: "100-s2e2" },
    });

    expect((await get(show)).body).toMatchObject({
      nextEpisode: null,
      fullyWatched: true,
      caughtUp: {
        icon: "check",
        label: "Up to date with season 2",
        title: "Season 2 continues 24 Dec 2026",
        detail: "S02E03 · Part 3",
        countdown: "In 2 days",
      },
    });

    // The next episode has no date, and a later one does: no countdown.
    await prisma.episode.update({
      where: { id: "100-s2e3" },
      data: { airDate: null },
    });
    await prisma.episode.update({
      where: { id: "100-s3e1" },
      data: { airDate: day("2027-02-01") },
    });
    expect((await get(show)).body).toMatchObject({
      nextAiring: { seasonNumber: 3, episodeNumber: 1 },
      caughtUp: { countdown: null },
    });
  });

  it("answers for a show that has no episodes", async () => {
    await addShow("me", { id: "100", name: "Someday", status: "watchlist", seasons: [] });

    expect((await get(show)).body).toMatchObject({
      seasons: [],
      season: null,
      nextEpisode: null,
      nextAiring: null,
      canStartOver: false,
      resetHistory: null,
      statusTargets: [],
      caughtUp: { title: "No release date yet", countdown: null },
    });
  });

  it("arrives without the lists or the past runs when they can't be read", async () => {
    await seedEverything();
    vi.spyOn(prisma.list, "findMany").mockRejectedValue(new Error("no table"));
    vi.spyOn(prisma.showRun, "findMany").mockRejectedValue(new Error("no table"));

    const { status, body } = await get(show);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      name: "Harbour Lights",
      lists: null,
      runNumber: null,
      pastRuns: null,
      resetHistory: { watched: 3, pastRuns: null },
    });
  });

  it("gives another account the show with none of my history", async () => {
    await seedEverything();

    const { body } = await get(show, T.other);
    expect(body).toMatchObject({
      name: "Harbour Lights",
      status: null,
      statusTargets: ["watchlist"],
      airedCount: 4,
      watchedCount: 0,
      ratingAverage: null,
      ratingCoverage: null,
      runNumber: 1,
      pastRuns: [],
      canStartOver: false,
      resetHistory: null,
      lists: [],
      nextEpisode: { id: "100-s1e1", watched: false, rating: null },
      season: { seasonNumber: 1, ratingAverage: null },
    });
  });
});

describe("GET /api/v1/shows/:id/watch", () => {
  it("matches the fixture", async () => {
    await seedEverything();

    expect(await get(watch)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("show-watch"),
    });
  });

  it("browses another country without changing what counts as home", async () => {
    await seedEverything();
    const home = (await get(watch)).body;
    const { selected, ...rest } = (await get(watch, T.me, "?country=GB")).body;

    // TMDB has no name for GB here, so the code stands in.
    expect(selected).toMatchObject({ code: "GB", name: "GB", stream: [] });
    expect(home).toMatchObject(rest);
    expect((await get(watch, T.me, "?country=ZZ")).body).toEqual(home);
  });

  it("says when the account's country has nothing, and when nowhere does", async () => {
    await seedEverything();
    await prisma.settings.update({ where: { userId: "me" }, data: { country: "ES" } });
    expect((await get(watch)).body).toMatchObject({
      selected: { code: "BE" },
      homeUnavailable: { code: "ES", name: "Spain" },
    });

    vi.mocked(tmdb.getWatchProviders).mockResolvedValue([]);
    expect((await get(watch)).body).toEqual({
      selected: null,
      countries: [],
      homeUnavailable: null,
      elsewhere: [],
    });
  });

  it("uses the caller's own country and services", async () => {
    await seedEverything();

    expect((await get(watch, T.other)).body).toMatchObject({
      selected: { code: "BE" },
      homeUnavailable: null,
      elsewhere: [],
    });
  });
});

describe("GET /api/v1/shows/:id/about", () => {
  it("matches the fixture, having asked about the seasons the show has", async () => {
    await seedEverything();
    // Another show's fourth season must not be asked about.
    await addShow("me", { ...SHOW, id: "200", watched: [], seasons: [[null], [null], [null], [null]] });

    expect(await get(about)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("show-about"),
    });
    expect(tmdb.getSeasonTrailers).toHaveBeenCalledWith("100", [1, 2, 3]);
  });

  it("is empty when there are no trailers", async () => {
    await seedEverything();
    vi.mocked(tmdb.getShowTrailer).mockResolvedValue(null);
    vi.mocked(tmdb.getSeasonTrailers).mockResolvedValue([]);

    expect((await get(about)).body).toEqual({ trailers: [] });
  });
});

describe("all three", () => {
  it("need a session, before anything is fetched", async () => {
    for (const route of ROUTES) {
      expect(await get(route, null)).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
  });

  it("refuse anything that isn't an id without asking TMDB", async () => {
    for (const route of ROUTES) {
      for (const id of ["abc", "1/season/2", "1?x=y", "-1", ""]) {
        expect(await get(route, T.me, "", id), id).toMatchObject({
          status: 404,
          code: "not_found",
        });
      }
    }
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
  });

  it("are not found when TMDB doesn't know the id", async () => {
    for (const route of ROUTES) {
      expect(await get(route)).toMatchObject({ status: 404, code: "not_found" });
    }
    expect(tmdb.getWatchProviders).not.toHaveBeenCalled();
    expect(tmdb.getShowTrailer).not.toHaveBeenCalled();
  });

  it("stop at the hourly allowance of new shows", async () => {
    await prisma.show.createMany({
      data: Array.from({ length: NEW_SHOWS_PER_HOUR }, (_, i) => ({
        id: String(5000 + i),
        name: "New",
        addedById: "me",
        createdAt: NOW,
      })),
    });

    for (const route of ROUTES) {
      expect(await get(route)).toMatchObject({ status: 429, code: "limited" });
    }
    expect(tmdb.getShowDetails).not.toHaveBeenCalled();
  });

  it("keep a TMDB failure to the part that needed TMDB", async () => {
    await seedEverything();
    const down = new tmdb.TmdbError("TMDB is unavailable.", 500);
    vi.mocked(tmdb.getWatchProviders).mockRejectedValue(down);
    vi.mocked(tmdb.getShowTrailer).mockRejectedValue(down);

    expect((await get(show)).status).toBe(200);
    for (const route of [watch, about]) {
      expect(await get(route)).toMatchObject({ status: 502, code: "upstream" });
    }
  });
});
