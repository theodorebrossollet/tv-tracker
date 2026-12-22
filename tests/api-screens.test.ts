import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieReleaseDates: vi.fn(),
}));

const { GET: watching } = await import("@/app/api/v1/watching/route");
const { GET: library } = await import("@/app/api/v1/library/route");
const { prisma } = await import("@/lib/prisma");
const { getMovieReleaseDates, TmdbError } = await import("@/lib/tmdb");
const { addSession, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// The rules behind these screens (what counts as aired, which bucket, what
// order) are tested where they live. Here: that each response is exactly what
// the app was promised, and is the caller's own.

/** A Tuesday, so the labels in the fixtures are fixed. */
const NOW = new Date("2026-12-22T15:00:00.000Z");
const T = { me: "a".repeat(64), other: "b".repeat(64) };

const get = (
  route: typeof watching,
  token: string | null,
  query = "",
) =>
  route(
    new Request(`https://example.test/api/v1/x${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    undefined,
  ).then(read);

/** Midnight US Eastern in winter, the way air dates are stored. */
const day = (date: string) => new Date(`${date}T05:00:00.000Z`);

interface Show {
  id: string;
  name: string;
  status: string;
  /** Air dates by season; null is announced with no date. */
  seasons: Array<Array<string | null>>;
  /** Episode ids, with when each was watched and its rating. */
  watched?: Array<[id: string, at: string, rating?: number]>;
  art?: boolean;
  tmdb?: string;
}

async function add(userId: string, { id, name, seasons, watched, ...show }: Show) {
  await prisma.show.create({
    data: {
      id,
      name,
      status: show.tmdb ?? "Returning Series",
      posterPath: `/poster-${id}.jpg`,
      backdropPath: show.art ? `/backdrop-${id}.jpg` : null,
      overview: "Never in a response.",
      episodes: {
        create: seasons.flatMap((dates, s) =>
          dates.map((date, e) => ({
            id: `${id}-s${s + 1}e${e + 1}`,
            seasonNumber: s + 1,
            episodeNumber: e + 1,
            name: `Part ${e + 1}`,
            runtime: 48,
            airDate: date && day(date),
            stillPath: show.art ? `/still-${id}-${e + 1}.jpg` : null,
          })),
        ),
      },
      tracked: {
        create: { userId, status: show.status, addedAt: day("2026-11-01") },
      },
    },
  });
  for (const [episodeId, at, rating] of watched ?? []) {
    await prisma.watchedEpisode.create({
      data: { userId, episodeId, watchedAt: new Date(at), rating },
    });
  }
}

const SHOWS: Show[] = [
  {
    id: "100",
    name: "Harbour Lights",
    status: "watching",
    art: true,
    seasons: [["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-24", "2026-12-31", "2027-01-07"]],
    watched: [["100-s1e1", "2026-12-20T20:15:00.000Z"]],
  },
  {
    id: "200",
    name: "Night Ferry",
    status: "watching",
    seasons: [["2026-06-01", "2026-06-08"]],
    watched: [["200-s1e1", "2026-07-01T20:15:00.000Z"]],
  },
  {
    id: "300",
    name: "Paper Garden",
    status: "watchlist",
    seasons: [
      ["2025-03-01", "2025-03-08"],
      ["2026-12-23", "2026-12-23", "2026-12-23"],
    ],
  },
  { id: "400", name: "Someday", status: "watchlist", seasons: [[null]] },
  {
    id: "500",
    name: "Slow Train",
    status: "paused",
    seasons: [["2025-01-01", "2025-01-08", "2026-12-25"]],
    watched: [["500-s1e1", "2025-02-01T20:00:00.000Z"]],
  },
  {
    id: "600",
    name: "Up to Date",
    status: "watching",
    seasons: [["2025-01-01"]],
    watched: [["600-s1e1", "2025-02-02T20:00:00.000Z"]],
  },
  {
    id: "700",
    name: "All Over",
    status: "watching",
    tmdb: "Ended",
    seasons: [["2020-01-01", "2020-01-08"]],
    watched: [
      ["700-s1e1", "2025-02-03T20:00:00.000Z", 8],
      ["700-s1e2", "2025-02-03T21:00:00.000Z", 9],
    ],
  },
  {
    id: "800",
    name: "Not for Me",
    status: "stopped",
    seasons: [["2025-01-01", "2025-01-08"]],
    watched: [["800-s1e1", "2025-02-04T20:00:00.000Z"]],
  },
];

const MOVIES = [
  ["11", "Out Now", "watchlist", "2026-11-20", null, null],
  ["12", "Coming Soon", "watchlist", "2026-12-26", null, null],
  ["13", "Seen It", "watched", "1995-12-15", "2026-12-19T22:30:00.000Z", 9],
  ["14", "No Thanks", "not_interested", null, null, null],
] as const;

beforeEach(async () => {
  // Only the clock: real timers keep Prisma and the TMDB timeout working.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(getMovieReleaseDates).mockReset().mockImplementation(async (id) =>
    id === "12"
      ? [
          {
            code: "FR",
            releases: [
              { kind: "digital", date: day("2027-03-01") },
              { kind: "cinema", date: day("2026-12-26") },
            ],
          },
        ]
      : [],
  );
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await prisma.settings.create({ data: { userId: "me", country: "FR" } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedEverything() {
  for (const show of SHOWS) await add("me", show);
  for (const [id, title, status, released, watchedAt, rating] of MOVIES) {
    await prisma.movie.create({
      data: {
        id,
        title,
        posterPath: `/poster-${id}.jpg`,
        runtime: 101,
        releaseDate: released && day(released),
        overview: "Never in a response.",
        tracked: {
          create: {
            userId: "me",
            status,
            addedAt: day("2026-11-01"),
            watchedAt: watchedAt && new Date(watchedAt),
            rating,
          },
        },
      },
    });
  }
}

describe("GET /api/v1/watching", () => {
  it("matches the fixture", async () => {
    await seedEverything();

    expect(await get(watching, T.me)).toEqual({
      status: 200,
      code: undefined,
      body: await fixture("watching"),
    });
  });

  it("has no hero when nothing is ready to watch, and still lists the show", async () => {
    await add("me", {
      id: "900",
      name: "Early Bird",
      status: "watching",
      seasons: [[null]],
    });

    const { body } = await get(watching, T.me);
    expect(body.hero).toBeNull();
    expect(body.continueWatching).toMatchObject([
      { id: "900", airedCount: 0, nextEpisode: null },
    ]);
  });

  it("falls back from still to backdrop to poster to nothing", async () => {
    const art = async (data: object) => {
      await prisma.show.update({ where: { id: "100" }, data });
      const { hero } = (await get(watching, T.me)).body;
      return [hero.heroUrl, hero.thumbnailUrl].map(
        (url) => url && url.replace("https://image.tmdb.org/t/p/", ""),
      );
    };
    await add("me", SHOWS[0]);

    await prisma.episode.updateMany({ data: { stillPath: null } });
    expect(await art({})).toEqual(["w1280/backdrop-100.jpg", "w300/backdrop-100.jpg"]);
    expect(await art({ backdropPath: null })).toEqual([
      "w500/poster-100.jpg",
      "w185/poster-100.jpg",
    ]);
    expect(await art({ posterPath: null })).toEqual([null, null]);
  });

  it("arrives without the movies when TMDB fails", async () => {
    await seedEverything();
    vi.mocked(getMovieReleaseDates).mockRejectedValue(new TmdbError("down", 500));

    const { status, body } = await get(watching, T.me);
    expect(status).toBe(200);
    expect(body).toEqual({ ...(await fixture("watching")), upcomingMovies: [] });
  });
});

describe("GET /api/v1/library", () => {
  it("matches the fixture for shows and for movies", async () => {
    await seedEverything();

    for (const type of ["shows", "movies"]) {
      expect(await get(library, T.me, `?type=${type}`)).toEqual({
        status: 200,
        code: undefined,
        body: await fixture(`library-${type}`),
      });
    }
  });

  it("refuses any other type", async () => {
    for (const query of ["", "?type=", "?type=Shows", "?type=lists", "?kind=shows"]) {
      expect(await get(library, T.me, query), query).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
  });
});

describe("both screens", () => {
  const SCREENS = [
    [watching, ""],
    [library, "?type=shows"],
    [library, "?type=movies"],
  ] as const;

  /** Every id anywhere in a response. */
  const ids = (body: unknown) =>
    [...JSON.stringify(body).matchAll(/"(?:id|showId)":"([^"]+)"/g)].map((m) => m[1]);

  it("need a session", async () => {
    for (const [route, query] of SCREENS) {
      expect(await get(route, null, query)).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
  });

  it("give another account none of it", async () => {
    await seedEverything();

    for (const [route, query] of SCREENS) {
      expect(ids((await get(route, T.me, query)).body).length).toBeGreaterThan(0);
      expect(ids((await get(route, T.other, query)).body), query).toEqual([]);
    }
  });

  it("report a shared show by the caller's own progress", async () => {
    await add("me", SHOWS[0]);
    await prisma.trackedShow.create({
      data: { userId: "other", showId: "100", status: "watchlist" },
    });

    expect((await get(watching, T.other)).body).toMatchObject({
      hero: null,
      continueWatching: [],
      upcoming: [{ rows: [{ status: "watchlist" }] }, { rows: [{ status: "watchlist" }] }],
    });
    expect((await get(library, T.other, "?type=shows")).body.watchlist.ready).toMatchObject(
      [{ id: "100", status: "watchlist", watchedCount: 0 }],
    );
  });
});
