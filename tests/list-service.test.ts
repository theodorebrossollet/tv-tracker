import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  }),
}));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireOnboardedSession: vi.fn(async () => ({
    sessionId: "test-session",
    user: { id: "test-user", nickname: "test-user", hasPassword: true },
  })),
}));

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieDetails: vi.fn(),
}));

const { getMovieDetails, TmdbError } = await import("@/lib/tmdb");
const service = await import("@/lib/services/lists");
const actions = await import("@/app/list-actions");
const { MAX_ITEMS_PER_LIST, MAX_LISTS } = await import("@/lib/lists");
const { NewMovieLimitError } = await import("@/lib/movies");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedUser, TEST_USER_ID } = await import("./helpers");

// What the service adds to what `list-actions.test.ts` already covers through
// the actions: the codes, the checks an API's JSON body needs, and who
// refreshes the web's cache.

const OTHER = "other";
const NOT_FOUND = { ok: false, code: "not_found", error: "List not found." };
const BAD_ID = { ...NOT_FOUND, code: "invalid" };
const BAD_CHANGE = {
  ok: false,
  code: "invalid",
  error: "That change isn't available.",
};
const EDIT = { name: "Renamed", trackSeparately: true };

/** Not text. An object matters most: Prisma would read it as a filter. */
const NOT_TEXT = [5, null, undefined, {}, { not: "x" }, ["x"], ""];
const NOT_BOOLEAN = ["true", 1, null, undefined, {}];

let mine: string;
let theirs: string;
let myItem: string;
let theirItem: string;

const everything = () =>
  prisma.list.findMany({ include: { items: true }, orderBy: { userId: "asc" } });

async function seedList(userId: string) {
  const list = await prisma.list.create({
    data: {
      userId,
      name: "Together",
      trackSeparately: true,
      items: { create: { movieId: "603" } },
    },
    include: { items: true },
  });
  return [list.id, list.items[0].id];
}

/** Both accounts have a "together" list holding the same movie. */
beforeEach(async () => {
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser();
  await seedUser(OTHER);
  for (const id of ["603", "604"]) {
    await prisma.movie.create({ data: { id, title: `Movie ${id}` } });
  }
  [mine, myItem] = await seedList(TEST_USER_ID);
  [theirs, theirItem] = await seedList(OTHER);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("list services", () => {
  it("work on the given user's lists only", async () => {
    const before = (await everything()).find((l) => l.id === theirs);

    const created = await service.createList(TEST_USER_ID, " New ", false);
    expect(created).toEqual({ ok: true, id: expect.any(String) });
    expect(await prisma.list.count({ where: { userId: TEST_USER_ID } })).toBe(2);

    const ok = { ok: true };
    expect(await service.updateList(TEST_USER_ID, mine, EDIT)).toEqual(ok);
    expect(await service.addToList(TEST_USER_ID, mine, "movie", "604")).toEqual(ok);
    expect(
      await service.setListItemWatched(TEST_USER_ID, mine, myItem, true),
    ).toEqual(ok);
    expect(await service.removeFromList(TEST_USER_ID, mine, myItem)).toEqual(ok);
    expect(await service.deleteList(TEST_USER_ID, mine)).toEqual(ok);

    expect((await everything()).find((l) => l.id === theirs)).toEqual(before);
  });

  it("say not_found for another account's list, exactly as for no list", async () => {
    const before = await everything();

    for (const [list, item] of [
      [theirs, theirItem],
      ["nope", "nope"],
    ]) {
      expect(await service.updateList(TEST_USER_ID, list, EDIT)).toEqual(NOT_FOUND);
      expect(await service.deleteList(TEST_USER_ID, list)).toEqual(NOT_FOUND);
      expect(await service.addToList(TEST_USER_ID, list, "movie", "604")).toEqual(
        NOT_FOUND,
      );
      expect(await service.removeFromList(TEST_USER_ID, list, item)).toEqual(
        NOT_FOUND,
      );
      expect(
        await service.setListItemWatched(TEST_USER_ID, list, item, true),
      ).toEqual(NOT_FOUND);
    }
    // Their item, reached through a list that is the user's own.
    expect(await service.removeFromList(TEST_USER_ID, mine, theirItem)).toEqual(
      NOT_FOUND,
    );
    expect(
      await service.setListItemWatched(TEST_USER_ID, mine, theirItem, true),
    ).toEqual(NOT_FOUND);
    expect(await everything()).toEqual(before);
  });

  it("call a list or item id that isn't text invalid", async () => {
    const before = await everything();

    for (const bad of NOT_TEXT as never[]) {
      expect(await service.updateList(TEST_USER_ID, bad, EDIT)).toEqual(BAD_ID);
      expect(await service.deleteList(TEST_USER_ID, bad)).toEqual(BAD_ID);
      expect(await service.addToList(TEST_USER_ID, bad, "movie", "604")).toEqual(
        BAD_ID,
      );
      for (const [list, item] of [
        [bad, myItem],
        [mine, bad],
      ]) {
        expect(await service.removeFromList(TEST_USER_ID, list, item)).toEqual(
          BAD_ID,
        );
        expect(
          await service.setListItemWatched(TEST_USER_ID, list, item, true),
        ).toEqual(BAD_ID);
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("call every other malformed argument invalid", async () => {
    const before = await everything();
    const user = TEST_USER_ID;

    for (const bad of NOT_BOOLEAN as never[]) {
      expect(await service.createList(user, "A", bad)).toEqual(BAD_CHANGE);
      expect(
        await service.updateList(user, mine, { name: "A", trackSeparately: bad }),
      ).toEqual(BAD_CHANGE);
      expect(await service.setListItemWatched(user, mine, myItem, bad)).toEqual(
        BAD_CHANGE,
      );
    }
    for (const bad of [null, undefined, "x", 5] as never[]) {
      expect(await service.updateList(user, mine, bad)).toEqual(BAD_CHANGE);
    }
    for (const bad of [5, null, undefined, {}, ["A"], "", "  "] as never[]) {
      const noName = {
        ok: false,
        code: "invalid",
        error: "Enter a name for the list.",
      };
      expect(await service.createList(user, bad, false)).toEqual(noName);
      expect(
        await service.updateList(user, mine, { name: bad, trackSeparately: true }),
      ).toEqual(noName);
    }
    for (const bad of ["tv", "", null, undefined, 1, {}, ["movie"]] as never[]) {
      expect(await service.addToList(user, mine, bad, "604")).toEqual(BAD_CHANGE);
    }
    for (const kind of ["movie", "show"] as const) {
      for (const bad of [604, "604/x", "", null, undefined, {}, ["604"]]) {
        expect(await service.addToList(user, mine, kind, bad as never)).toEqual({
          ok: false,
          code: "invalid",
          error: "Missing title id.",
        });
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("limited at 50 lists and at 500 titles", async () => {
    await prisma.list.createMany({
      data: Array.from({ length: MAX_LISTS - 1 }, () => ({
        userId: TEST_USER_ID,
        name: "Full",
      })),
    });
    expect(await service.createList(TEST_USER_ID, "One more", false)).toEqual({
      ok: false,
      code: "limited",
      error: "You've reached the limit of 50 lists.",
    });

    vi.spyOn(prisma.listItem, "count").mockResolvedValueOnce(
      MAX_ITEMS_PER_LIST as never,
    );
    expect(
      await service.addToList(TEST_USER_ID, mine, "movie", "604"),
    ).toEqual({
      ok: false,
      code: "limited",
      error: "A list can hold up to 500 titles.",
    });
  });

  it("not_allowed: ticking on a list that doesn't track separately", async () => {
    await prisma.list.update({
      where: { id: mine },
      data: { trackSeparately: false },
    });
    expect(
      await service.setListItemWatched(TEST_USER_ID, mine, myItem, true),
    ).toEqual({
      ok: false,
      code: "not_allowed",
      error: "That list doesn't track watched separately.",
    });
  });

  it("addToList: a code for each way fetching a new title fails", async () => {
    for (const [cause, code] of [
      [new TmdbError("TMDB request failed (404).", 404), "not_found"],
      [new NewMovieLimitError(), "limited"],
      [new TmdbError("down"), "upstream"],
    ] as const) {
      vi.mocked(getMovieDetails).mockRejectedValueOnce(cause);
      expect(
        await service.addToList(TEST_USER_ID, mine, "movie", "999"),
      ).toMatchObject({ ok: false, code });
    }
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.List");
    const { list, listItem } = prisma;
    vi.spyOn(list, "count").mockRejectedValueOnce(behind);
    vi.spyOn(list, "updateMany").mockRejectedValueOnce(behind);
    vi.spyOn(list, "deleteMany").mockRejectedValueOnce(behind);
    vi.spyOn(listItem, "create").mockRejectedValueOnce(behind);
    vi.spyOn(listItem, "deleteMany").mockRejectedValueOnce(behind);
    vi.spyOn(listItem, "updateMany").mockRejectedValueOnce(behind);

    const user = TEST_USER_ID;
    for (const result of [
      await service.createList(user, "A", false),
      await service.updateList(user, mine, EDIT),
      await service.deleteList(user, mine),
      await service.addToList(user, mine, "movie", "604"),
      await service.removeFromList(user, mine, myItem),
      await service.setListItemWatched(user, mine, myItem, true),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "updating" });
    }
  });
});

describe("list actions", () => {
  it("refresh the web's cache after a change only, and the service never does", async () => {
    await service.updateList(TEST_USER_ID, mine, EDIT);
    await actions.createList("", false);
    await actions.updateList(theirs, EDIT);
    await actions.deleteList(theirs);
    await actions.addToList(theirs, "movie", "604");
    await actions.removeFromList(theirs, theirItem);
    await actions.setListItemWatched(theirs, theirItem, true);
    expect(revalidatePath).not.toHaveBeenCalled();

    await actions.createList("A", false);
    await actions.updateList(mine, EDIT);
    await actions.addToList(mine, "movie", "604");
    await actions.setListItemWatched(mine, myItem, true);
    await actions.removeFromList(mine, myItem);
    expect(revalidatePath).toHaveBeenCalledTimes(5);

    // The refresh has to come before the redirect, which throws.
    await expect(actions.deleteList(mine)).rejects.toThrow("NEXT_REDIRECT:/lists");
    expect(revalidatePath).toHaveBeenCalledTimes(6);
    expect(revalidatePath).toHaveBeenLastCalledWith("/", "layout");
  });
});
