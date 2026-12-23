import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));

const { PUT, DELETE } = await import(
  "@/app/api/v1/episodes/[id]/watched/route"
);
const { prisma } = await import("@/lib/prisma");
const { addSession, addShow, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser, statusOf } = await import("./helpers");

// The rules of marking are tested with the service. Here: the answer the app
// was promised, whose rows change, and that the website hears about it.

const NOW = new Date("2026-12-22T15:00:00.000Z");
const T = { me: "a".repeat(64), other: "b".repeat(64) };

const call = (
  route: typeof PUT,
  id: string,
  headers: Record<string, string> = { authorization: `Bearer ${T.me}` },
) =>
  route(new Request("https://example.test/api/v1/x", { method: "POST", headers }), {
    params: Promise.resolve({ id }),
  }).then(read);

const watches = () =>
  prisma.watchedEpisode.findMany({
    select: { userId: true, episodeId: true },
    orderBy: [{ userId: "asc" }, { episodeId: "asc" }],
  });

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await addShow("me", {
    id: "100",
    name: "Harbour Lights",
    status: "paused",
    art: true,
    seasons: [
      ["2024-03-01", "2024-03-08"],
      ["2026-12-08", "2026-12-15", "2026-12-24"],
    ],
    watched: [
      ["100-s1e1", "2026-12-18T20:15:00.000Z"],
      ["100-s1e2", "2026-12-19T20:15:00.000Z", 7],
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PUT /api/v1/episodes/:id/watched", () => {
  it("matches the fixture, with the next episode in place", async () => {
    const expected = {
      status: 200,
      code: undefined,
      body: await fixture("episode-watched"),
    };

    expect(await call(PUT, "100-s2e1")).toEqual(expected);
    expect(revalidatePath.mock.calls).toEqual([["/", "layout"]]);
    // A retry after a lost answer gets the same one, and no second row.
    expect(await call(PUT, "100-s2e1")).toEqual(expected);
    expect(await watches()).toHaveLength(3);
  });

  it("has no next episode once everything out is watched", async () => {
    await call(PUT, "100-s2e1");
    expect((await call(PUT, "100-s2e2")).body.show).toMatchObject({
      airedCount: 4,
      watchedCount: 4,
      nextEpisode: null,
    });
  });
});

describe("DELETE /api/v1/episodes/:id/watched", () => {
  it("unmarks, and says where the show went when nothing is left", async () => {
    await call(PUT, "100-s2e1");
    await call(DELETE, "100-s2e1");
    revalidatePath.mockClear();

    expect((await call(DELETE, "100-s1e2")).body).toMatchObject({
      episodeId: "100-s1e2",
      watched: false,
      show: { status: "watching", watchedCount: 1, nextEpisode: { id: "100-s1e2" } },
    });
    expect(revalidatePath).toHaveBeenCalledOnce();
    expect((await call(DELETE, "100-s1e1")).body).toMatchObject({
      show: { status: "watchlist", watchedCount: 0 },
    });
  });

  it("has no show for one the account doesn't track", async () => {
    await prisma.trackedShow.deleteMany();

    expect((await call(DELETE, "100-s1e1")).body).toEqual({
      episodeId: "100-s1e1",
      watched: false,
      showId: "100",
      show: null,
    });
  });
});

describe("both", () => {
  it("change and describe the caller's rows only", async () => {
    const before = await watches();

    const marked = (await call(PUT, "100-s2e1", { authorization: `Bearer ${T.other}` })).body;
    expect(marked.show).toMatchObject({ status: "watching", watchedCount: 1 });
    expect(await statusOf("100", "me")).toBe("paused");

    const unmarked = await call(DELETE, "100-s1e1", { authorization: `Bearer ${T.other}` });
    expect(unmarked.body.watched).toBe(false);
    await call(DELETE, "100-s2e1", { authorization: `Bearer ${T.other}` });
    expect(await watches()).toEqual(before);
  });

  it("refuse an unknown or malformed episode", async () => {
    for (const route of [PUT, DELETE]) {
      expect(await call(route, "nope")).toMatchObject({ status: 404, code: "not_found" });
      expect(await call(route, "x".repeat(65))).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("change nothing without a bearer token, cookie or not", async () => {
    const before = await watches();

    for (const route of [PUT, DELETE]) {
      for (const cookie of ["", `tvt_session=${T.me}`]) {
        expect(await call(route, "100-s1e1", { cookie })).toMatchObject({
          status: 401,
          code: "signed_out",
        });
      }
    }
    expect(await watches()).toEqual(before);
  });
});
