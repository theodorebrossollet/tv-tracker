import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A browser signed in as `me`, on every request here. The API must not notice.
const COOKIE_TOKEN = "c".repeat(64);
const setCookie = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ name, value: COOKIE_TOKEN }),
    set: setCookie,
    delete: setCookie,
  }),
}));

const { POST: login } = await import("@/app/api/v1/auth/login/route");
const { POST: logout } = await import("@/app/api/v1/auth/logout/route");
const { GET: me } = await import("@/app/api/v1/me/route");
const { ApiError } = await import("@/lib/api/error");
const { apiRoute, unwrap } = await import("@/lib/api/route");
const { createSession, getSession } = await import("@/lib/auth");
const { FAILURE_THRESHOLD } = await import("@/lib/login-throttle");
const { hashPassword } = await import("@/lib/password");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow } = await import("./helpers");

const PASSWORD = "hunter2hunter2";
const HASH = await hashPassword(PASSWORD);
const DAY = 86_400_000;
const TTL = 90 * DAY;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const fixture = async (name: string) =>
  JSON.parse(
    await readFile(new URL(`./api-fixtures/${name}.json`, import.meta.url), "utf8"),
  );

const request = (init: RequestInit = {}) =>
  new Request("https://example.test/api/v1/x?q=in-the-url", {
    ...init,
    headers: { cookie: `tvt_session=${COOKIE_TOKEN}`, ...init.headers },
  });
const bearer = (token: string) =>
  request({ headers: { authorization: `Bearer ${token}` } });
const signIn = (body: unknown) =>
  login(
    request({
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    undefined,
  );

/** The status, code and body, having checked what every response must have. */
async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  return { status: response.status, code: body?.error?.code, body };
}

const addSession = (userId: string, token: string, expiresIn = TTL) =>
  prisma.session.create({
    data: {
      id: sha256(token),
      userId,
      expiresAt: new Date(Date.now() + expiresIn),
    },
  });

let logged: string[];
const T = { me: "a".repeat(64), other: "b".repeat(64), fresh: "f".repeat(64) };

beforeEach(async () => {
  logged = [];
  setCookie.mockClear();
  for (const stream of ["log", "warn", "error"] as const) {
    vi.spyOn(console, stream).mockImplementation((line) => void logged.push(line));
  }
  await resetDatabase();
  for (const [id, nickname] of [
    ["me", "Robin"],
    ["other", "Sam"],
    ["fresh", null],
  ] as const) {
    await prisma.user.create({
      data: {
        id,
        codeHash: sha256(id),
        nickname,
        nicknameKey: nickname?.toLowerCase(),
        passwordHash: nickname && HASH,
        createdAt: new Date("2026-01-15T10:30:00.000Z"),
      },
    });
  }
  await addSession("me", T.me);
  await addSession("other", T.other);
  await addSession("fresh", T.fresh);
  await addSession("me", COOKIE_TOKEN);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/v1/auth/login", () => {
  it("returns a token that works, stored only as a hash and marked ios", async () => {
    const before = await prisma.session.count();
    const { status, body } = await read(
      await signIn({ nickname: " robin ", password: PASSWORD }),
    );

    expect(status).toBe(200);
    expect(body).toEqual({ token: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(Object.keys(body)).toEqual(Object.keys(await fixture("login")));
    expect(await prisma.session.count()).toBe(before + 1);
    expect(
      await prisma.session.findUniqueOrThrow({ where: { id: sha256(body.token) } }),
    ).toMatchObject({ userId: "me", client: "ios" });
    expect((await read(await me(bearer(body.token), undefined))).status).toBe(200);
    expect(setCookie).not.toHaveBeenCalled();
  });

  it("marks the web's own sessions web", async () => {
    await prisma.session.deleteMany();
    await createSession("me");

    expect(await prisma.session.findFirst()).toMatchObject({ client: "web" });
  });

  it("answers a wrong nickname and a wrong password alike, never with a 401", async () => {
    const wrong = await read(await signIn({ nickname: "robin", password: "nope" }));

    expect(wrong).toMatchObject({ status: 403, code: "not_allowed" });
    expect(await read(await signIn({ nickname: "ghost", password: PASSWORD }))).toEqual(
      wrong,
    );
  });

  it("refuses a body that isn't an object of two strings", async () => {
    for (const body of [
      "",
      "{",
      "null",
      "5",
      [],
      ["robin", PASSWORD],
      {},
      { nickname: "robin" },
      { nickname: { contains: "" }, password: PASSWORD },
      { nickname: "robin", password: { length: 12 } },
    ]) {
      expect(await read(await signIn(body)), JSON.stringify(body)).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
    expect(await prisma.session.count()).toBe(4);
  });

  it("shares the web form's throttle", async () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      await signIn({ nickname: "robin", password: "nope" });
    }

    expect(
      await read(await signIn({ nickname: "robin", password: PASSWORD })),
    ).toMatchObject({ status: 429, code: "limited" });
  });
});

describe("requireApiSession", () => {
  it("refuses everything that isn't a live bearer token, one way", async () => {
    await addSession("me", "e".repeat(64), -1);

    for (const authorization of [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      `Bearer ${"0".repeat(64)}`,
      `Bearer ${"e".repeat(64)}`,
      `Basic ${T.me}`,
      T.me,
      `Bearer ${T.me} extra`,
      // The stored id. Whoever reads the database must not be able to sign in.
      `Bearer ${sha256(T.me)}`,
    ]) {
      const headers = authorization === undefined ? undefined : { authorization };
      const answer = await read(await me(request({ headers }), undefined));

      expect(answer, String(authorization)).toMatchObject({ status: 401 });
      expect(answer.body).toEqual(await fixture("error"));
    }
  });

  it("never reads the cookie, which on its own is a valid session", async () => {
    expect(await getSession()).toMatchObject({ user: { id: "me" } });
    expect((await read(await me(request(), undefined))).status).toBe(401);
    expect((await read(await logout(request({ method: "POST" }), undefined))).status).toBe(
      401,
    );
    expect(await prisma.session.count()).toBe(4);
  });

  it("refuses an account that hasn't finished setting up", async () => {
    expect(await read(await me(bearer(T.fresh), undefined))).toMatchObject({
      status: 403,
      code: "onboarding",
    });
  });

  it("slides the expiry forward, like the web", async () => {
    await prisma.session.update({
      where: { id: sha256(T.me) },
      data: { expiresAt: new Date(Date.now() + 10 * DAY) },
    });
    await me(bearer(T.me), undefined);

    const { expiresAt } = await prisma.session.findUniqueOrThrow({
      where: { id: sha256(T.me) },
    });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 89 * DAY);
  });
});

describe("POST /api/v1/auth/logout", () => {
  it("ends the calling session and no other", async () => {
    expect(await read(await logout(bearer(T.me), undefined))).toMatchObject({
      status: 204,
      body: null,
    });

    expect((await read(await me(bearer(T.me), undefined))).status).toBe(401);
    expect((await prisma.session.findMany()).map((s) => s.id).sort()).toEqual(
      [T.other, T.fresh, COOKIE_TOKEN].map(sha256).sort(),
    );
  });
});

describe("GET /api/v1/me", () => {
  it("matches the fixture, for the token's own account only", async () => {
    await seedShow({
      offsets: [-9, -8],
      watched: [0, 1],
      status: "watching",
      showStatus: "Ended",
      userId: "me",
    });
    await prisma.episode.updateMany({ data: { runtime: 45 } });
    await prisma.movie.create({
      data: {
        id: "9",
        title: "Film",
        runtime: 136,
        tracked: { create: { userId: "me", status: "watched" } },
      },
    });
    await prisma.settings.create({
      data: { userId: "me", notifyEnabled: true, country: "FR", providerIds: "8,337" },
    });

    // `toEqual`: an extra field could be a hash.
    expect((await read(await me(bearer(T.me), undefined))).body).toEqual(
      await fixture("me"),
    );
    expect((await read(await me(bearer(T.other), undefined))).body).toEqual({
      nickname: "Sam",
      stats: {
        minutesWatched: 0,
        episodesWatched: 0,
        moviesWatched: 0,
        showsFinished: 0,
        memberSince: "2026-01-15T10:30:00.000Z",
      },
      settings: { notifyEnabled: false, country: null, providerIds: [] },
    });
  });
});

describe("apiRoute", () => {
  const failing = (error: unknown) =>
    apiRoute("api.test.read", async () => {
      throw error;
    })(request(), undefined);

  it("gives every code its status", async () => {
    for (const [code, status] of [
      ["invalid", 400],
      ["signed_out", 401],
      ["onboarding", 403],
      ["not_allowed", 403],
      ["not_found", 404],
      ["limited", 429],
      ["unexpected", 500],
      ["upstream", 502],
      ["updating", 503],
    ] as const) {
      expect(await read(await failing(new ApiError(code, "Words.")))).toEqual({
        status,
        code,
        body: { error: { code, message: "Words." } },
      });
    }
  });

  it("says a late migration is an update, and hides any other failure", async () => {
    expect(
      await read(await failing(new Error("no such column: main.Session.client"))),
    ).toMatchObject({ status: 503, code: "updating" });

    const crash = await read(await failing(new Error("secret detail")));
    expect(crash).toMatchObject({ status: 500, code: "unexpected" });
    expect(JSON.stringify(crash)).not.toContain("secret detail");
  });

  it("turns a service's refusal into the same shape", async () => {
    const route = apiRoute("api.test.read", async () =>
      unwrap({ ok: false, code: "not_found", error: "Not here." }),
    );

    expect(await read(await route(request(), undefined))).toEqual({
      status: 404,
      code: "not_found",
      body: { error: { code: "not_found", message: "Not here." } },
    });
  });

  it("logs one line per request, with no token, password, nickname or url", async () => {
    const { body } = await read(
      await signIn({ nickname: "robin", password: PASSWORD }),
    );
    await signIn({ nickname: "robin", password: "wrong-one" });
    await me(bearer(T.me), undefined);
    await logout(bearer(T.me), undefined);

    const events = logged.map((line) => JSON.parse(line));
    expect(
      events.filter((e) => e.event.startsWith("api.")).map((e) => [e.event, e.status]),
    ).toEqual([
      ["api.auth.login", 200],
      ["api.auth.login", 403],
      ["api.me.read", 200],
      ["api.auth.logout", 204],
    ]);
    for (const secret of [body.token, T.me, PASSWORD, "wrong-one", "robin", "in-the-url"]) {
      expect(logged.join("\n").toLowerCase()).not.toContain(secret);
    }
  });
});
