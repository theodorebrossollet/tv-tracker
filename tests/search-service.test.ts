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
  searchMulti: vi.fn(),
}));

const { searchMulti, TmdbError } = await import("@/lib/tmdb");
const service = await import("@/lib/services/search");
const actions = await import("@/app/actions");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow, seedUser, TEST_USER_ID } = await import(
  "./helpers"
);

const ME = TEST_USER_ID;
const OTHER = "other";
/** Prisma's own method types are too deep for `spyOn` to pick from a list. */
type Spyable = Record<string, () => Promise<unknown>>;
const NOT_FOUND = { ok: false, code: "not_found", error: "List not found." };
const HIT = {
  kind: "tv" as const,
  id: 101,
  name: "Test Show",
  posterPath: null,
  overview: null,
  year: "2020",
};

let mine: string;
let theirs: string;

beforeEach(async () => {
  vi.mocked(searchMulti).mockReset().mockResolvedValue([HIT]);
  await resetDatabase();
  await seedUser(ME);
  await seedUser(OTHER);
  await seedShow({ offsets: [-1], status: "paused", userId: OTHER });
  const list = (userId: string) =>
    prisma.list.create({
      data: { userId, name: "A list", items: { create: { showId: "101" } } },
    });
  mine = (await list(ME)).id;
  theirs = (await list(OTHER)).id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("searchSuggestions service", () => {
  it("badges results with the given user's rows only", async () => {
    const found = (status: string | null) => ({
      ok: true,
      results: [
        {
          kind: "tv",
          id: "101",
          name: "Test Show",
          posterPath: null,
          year: "2020",
          status,
        },
      ],
    });
    expect(await service.searchSuggestions(OTHER, "test")).toEqual(found("paused"));
    expect(await service.searchSuggestions(ME, "test")).toEqual(found(null));
    expect(await service.searchSuggestions(ME, "test", mine)).toMatchObject({
      ok: true,
      results: [{ onList: true }],
    });
  });

  it("refuses a list that isn't the user's, or isn't an id, before TMDB", async () => {
    for (const id of [theirs, "nope"]) {
      expect(await service.searchSuggestions(ME, "test", id)).toEqual(NOT_FOUND);
    }
    for (const bad of ["", " ", 5, null, {}, { not: "x" }] as never[]) {
      expect(await service.searchSuggestions(ME, "test", bad)).toEqual({
        ...NOT_FOUND,
        code: "invalid",
      });
    }
    expect(searchMulti).not.toHaveBeenCalled();
  });

  it("calls a query that isn't text invalid", async () => {
    for (const bad of [5, null, undefined, {}, ["test"]] as never[]) {
      expect(await service.searchSuggestions(ME, bad)).toEqual({
        ok: false,
        code: "invalid",
        error: "That search isn't available.",
      });
    }
    expect(searchMulti).not.toHaveBeenCalled();
    expect(await service.searchSuggestions(ME, "  ")).toEqual({
      ok: true,
      results: [],
    });
  });

  it("upstream when TMDB fails", async () => {
    vi.mocked(searchMulti).mockRejectedValueOnce(new TmdbError("down"));
    expect(await service.searchSuggestions(ME, "test")).toEqual({
      ok: false,
      code: "upstream",
      error: "down",
    });
  });

  it("updating when the database is behind the code, at each of its reads", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.List");
    for (const [table, method] of [
      [prisma.list, "findFirst"],
      [prisma.listItem, "findMany"],
      [prisma.trackedShow, "findMany"],
    ] as const) {
      vi.spyOn(table as unknown as Spyable, method).mockRejectedValueOnce(behind);
      expect(
        await service.searchSuggestions(ME, "test", mine),
        method,
      ).toMatchObject({ ok: false, code: "updating" });
    }
  });
});

describe("searchSuggestions action", () => {
  it("sends the results or the sentence, with no `ok` and no code", async () => {
    expect(await actions.searchSuggestions("")).toEqual({ results: [] });
    expect(await actions.searchSuggestions("test", theirs)).toEqual({
      error: "List not found.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
