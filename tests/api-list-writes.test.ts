import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieDetails: vi.fn(),
}));

const lists = await import("@/app/api/v1/lists/route");
const list = await import("@/app/api/v1/lists/[id]/route");
const items = await import("@/app/api/v1/lists/[id]/items/route");
const item = await import("@/app/api/v1/lists/[id]/items/[itemId]/route");
const ticked = await import("@/app/api/v1/lists/[id]/items/[itemId]/ticked/route");
const { prisma } = await import("@/lib/prisma");
const tmdb = await import("@/lib/tmdb");
const { addSession, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// As in `api-movie-writes.test.ts`: the rules are tested with the service.

const T = { me: "a".repeat(64), other: "b".repeat(64) };
const as = (token: string) => ({ authorization: `Bearer ${token}` });

interface Options {
  id?: string;
  itemId?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = typeof item.DELETE;

const call = (
  route: Handler,
  { id = "together", itemId = "t1", body, headers = as(T.me) }: Options = {},
) =>
  route(
    new Request("https://example.test/api/v1/x", {
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id, itemId }) },
  ).then(read);

/** Every write to one list, as a change that goes through. */
const WRITES: Array<[string, Handler, Options]> = [
  ["update", list.PUT, { body: { name: "Renamed", trackSeparately: true } }],
  ["add", items.POST, { body: { kind: "movie", id: "604" } }],
  ["remove", item.DELETE, {}],
  ["tick", ticked.PUT, {}],
  ["untick", ticked.DELETE, { itemId: "t2" }],
];

const rows = () =>
  prisma.list.findMany({
    orderBy: { id: "asc" },
    include: { items: { orderBy: { id: "asc" } } },
  });

beforeEach(async () => {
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
  await prisma.movie.createMany({
    data: [
      { id: "603", title: "Low Tide" },
      { id: "604", title: "Slack Water" },
      { id: "605", title: "High Tide" },
    ],
  });
  await prisma.list.create({
    data: {
      id: "together",
      userId: "me",
      name: "With Sam",
      trackSeparately: true,
      createdAt: new Date("2026-11-02"),
      items: {
        create: [
          { id: "t1", movieId: "603", addedAt: new Date("2026-11-03") },
          { id: "t2", movieId: "605", watchedAt: new Date("2026-11-05") },
        ],
      },
    },
  });
  await prisma.list.create({
    data: {
      id: "personal",
      userId: "me",
      name: "Rainy days",
      createdAt: new Date("2026-11-01"),
      items: { create: { id: "p1", movieId: "603" } },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("every write to a list", () => {
  it.each(WRITES)("%s answers with the list as it now is", async (_, route, options) => {
    const before = await call(list.GET);
    const answer = await call(route, options);

    expect(answer.status).toBe(200);
    expect(answer).not.toEqual(before);
    expect(answer).toEqual(await call(list.GET));
    expect(revalidatePath).toHaveBeenCalledOnce();
  });

  it.each([...WRITES, ["delete", list.DELETE, {}] as const])(
    "%s can't tell someone else's list from one that never existed",
    async (_, route, options) => {
      const before = await rows();
      const theirs = await call(route, { ...options, headers: as(T.other) });

      expect(theirs).toMatchObject({ status: 404, code: "not_found" });
      expect(await call(route, { ...options, id: "nope" })).toEqual(theirs);
      expect(await rows()).toEqual(before);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it.each([
    ...WRITES,
    ["delete", list.DELETE, {}] as const,
    ["create", lists.POST as Handler, { body: { name: "New", trackSeparately: false } }] as const,
  ])("%s needs a bearer token, cookie or not", async (_, route, options) => {
    const before = await rows();
    for (const cookie of ["", `tvt_session=${T.me}`]) {
      expect(await call(route, { ...options, headers: { cookie } })).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
    expect(await rows()).toEqual(before);
  });
});

describe("POST /api/v1/lists", () => {
  const create = (body: unknown, token = T.me) =>
    call(lists.POST as Handler, { body, headers: as(token) });

  it("makes an empty list for the caller and answers with it", async () => {
    const { status, body } = await create({ name: "  Later  ", trackSeparately: true }, T.other);

    expect(status).toBe(200);
    expect(body).toEqual({
      id: expect.any(String),
      name: "Later",
      trackSeparately: true,
      toWatch: [],
      watched: [],
    });
    expect(await prisma.list.findUnique({ where: { id: body.id } })).toMatchObject({
      userId: "other",
    });
    expect(revalidatePath).toHaveBeenCalledOnce();
  });

  it("refuses what isn't a list, in the web's words", async () => {
    expect(await create({ name: " ", trackSeparately: false })).toMatchObject({
      status: 400,
      code: "invalid",
      body: { error: { message: "Enter a name for the list." } },
    });
    for (const body of [{ name: "A" }, { name: "A", trackSeparately: "yes" }, [], undefined]) {
      expect(await create(body)).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(await prisma.list.count()).toBe(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("/api/v1/lists/:id", () => {
  it("refuses half an update", async () => {
    for (const body of [{ name: "A" }, { trackSeparately: true }, {}, undefined]) {
      expect(await call(list.PUT, { body })).toMatchObject({ status: 400, code: "invalid" });
    }
    expect((await call(list.GET)).body.name).toBe("With Sam");
  });

  it("deletes, and answers with the lists that are left", async () => {
    const answer = await call(list.DELETE);

    expect(answer.body.lists.map((each: { id: string }) => each.id)).toEqual(["personal"]);
    expect(answer).toEqual(await call(lists.GET as Handler));
    expect(revalidatePath).toHaveBeenCalledOnce();
    expect(await prisma.movie.count()).toBe(3);
  });
});

describe("/api/v1/lists/:id/items", () => {
  it("adds once, and tracks nothing", async () => {
    const body = { kind: "movie", id: "604" };
    const first = await call(items.POST, { body });

    expect(first.body.toWatch).toMatchObject([{ id: "604", kind: "movie" }, { itemId: "t1" }]);
    expect(await call(items.POST, { body })).toEqual(first);
    expect(await prisma.trackedMovie.count()).toBe(0);
  });

  it("refuses what isn't a title", async () => {
    for (const body of [
      { kind: "tv", id: "604" },
      { kind: "movie", id: 604 },
      { kind: "movie", id: "../x" },
      { id: "604" },
      undefined,
    ]) {
      expect(await call(items.POST, { body })).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(tmdb.getMovieDetails).not.toHaveBeenCalled();
    expect(await prisma.listItem.count()).toBe(3);
  });

  it("says so when TMDB can't be reached for a movie nobody has", async () => {
    vi.mocked(tmdb.getMovieDetails).mockRejectedValue(new tmdb.TmdbError("Down.", 500));
    expect(await call(items.POST, { body: { kind: "movie", id: "7" } })).toMatchObject({
      status: 502,
      code: "upstream",
    });
  });

  it("only touches an item through its own list", async () => {
    const before = await rows();
    for (const route of [item.DELETE, ticked.PUT, ticked.DELETE]) {
      expect(await call(route, { itemId: "p1" })).toMatchObject({ status: 404 });
    }
    expect(await rows()).toEqual(before);
  });

  it("moves a ticked title to Watched and back", async () => {
    const itemIds = (part: Array<{ itemId: string }>) => part.map((each) => each.itemId).sort();

    const on = (await call(ticked.PUT)).body;
    expect([itemIds(on.toWatch), itemIds(on.watched)]).toEqual([[], ["t1", "t2"]]);
    const off = (await call(ticked.DELETE)).body;
    expect([itemIds(off.toWatch), itemIds(off.watched)]).toEqual([["t1"], ["t2"]]);
  });

  it("has no ticks on a personal list", async () => {
    expect(await call(ticked.PUT, { id: "personal", itemId: "p1" })).toMatchObject({
      status: 403,
      code: "not_allowed",
    });
  });
});
