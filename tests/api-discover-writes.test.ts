import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));

const { PUT } = await import("@/app/api/v1/discover/[kind]/[id]/dismissed/route");
const { prisma } = await import("@/lib/prisma");
const { addSession, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// As in `api-movie-writes.test.ts`: the rules are tested with the service.

const T = { me: "a".repeat(64), other: "b".repeat(64) };
const as = (token: string) => ({ authorization: `Bearer ${token}` });

const dismiss = (kind: string, id: string, headers: Record<string, string> = as(T.me)) =>
  PUT(new Request("https://example.test/api/v1/x", { method: "PUT", headers }), {
    params: Promise.resolve({ kind, id }),
  }).then(read);

const rows = () =>
  prisma.dismissedSuggestion.findMany({
    orderBy: [{ userId: "asc" }, { kind: "asc" }],
    select: { userId: true, kind: true, tmdbId: true },
  });

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
});

describe("PUT /api/v1/discover/:kind/:id/dismissed", () => {
  it("hides the title from the caller's suggestions alone", async () => {
    expect(await dismiss("movie", "50")).toEqual({
      status: 200,
      code: undefined,
      body: { kind: "movie", id: "50" },
    });
    // A repeat changes nothing, and a show can have the same number.
    await dismiss("movie", "50");
    await dismiss("show", "50");
    await dismiss("show", "60", as(T.other));

    expect(await rows()).toEqual([
      { userId: "me", kind: "movie", tmdbId: "50" },
      { userId: "me", kind: "show", tmdbId: "50" },
      { userId: "other", kind: "show", tmdbId: "60" },
    ]);
  });

  it("refreshes the web's screens, but not after a refusal", async () => {
    await dismiss("tv", "50");
    expect(revalidatePath).not.toHaveBeenCalled();
    await dismiss("movie", "50");
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("refuses an unknown kind or id", async () => {
    for (const [kind, id] of [["tv", "50"], ["movie", "abc"], ["show", "1".repeat(13)]]) {
      expect(await dismiss(kind, id)).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(await rows()).toEqual([]);
  });

  it("needs a bearer token: a cookie isn't enough", async () => {
    for (const headers of [{} as Record<string, string>, { cookie: `tvt_session=${T.me}` }]) {
      expect(await dismiss("movie", "50", headers)).toMatchObject({
        status: 401,
        code: "signed_out",
      });
    }
    expect(await rows()).toEqual([]);
  });
});
