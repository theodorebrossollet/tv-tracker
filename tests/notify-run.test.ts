import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PushPayload } from "@/lib/api/types";
import type { PushOutcome, PushSender } from "@/lib/apns";

vi.mock("@/lib/tmdb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tmdb")>()),
  getMovieReleaseDates: vi.fn(),
}));

const { GET } = await import("@/app/api/cron/notify/route");
const { prisma } = await import("@/lib/prisma");
const { localClock, sendDueNotifications } = await import("@/lib/services/notify");
const { getMovieReleaseDates, TmdbError } = await import("@/lib/tmdb");
const { addSession, addShow, DAY, day, fixture, sha256 } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

/** Tuesday 22 December: 18:30 in Paris, 12:30 in New York. */
const NOW = new Date("2026-12-22T17:30:00.000Z");
const HOUR = 3_600_000;
const ME = "me";
const TOKEN = "aa".repeat(32);

let sent: Array<{ token: string; payload: PushPayload }>;
let answer: (token: string) => PushOutcome;
const sender: PushSender = {
  async send({ token }, payload) {
    const outcome = answer(token);
    if (outcome.status === "sent") sent.push({ token, payload });
    return outcome;
  },
  close() {},
};

/** The run at `at`, and what it sent. */
async function run(at: Date = NOW, deadline = Infinity) {
  vi.setSystemTime(at);
  sent = [];
  const result = await sendDueNotifications(sender, { now: at, deadline });
  return { ...result, bodies: sent.map(({ payload }) => payload.aps.alert.body) };
}

const daysOn = (n: number) => new Date(NOW.getTime() + n * DAY);

async function addAccount(
  userId: string,
  settings: Record<string, unknown> = {},
  token = TOKEN,
  registered = new Date("2026-12-01T12:00:00.000Z"),
) {
  await seedUser(userId);
  await addSession(userId, `session-${userId}`);
  await prisma.settings.create({
    data: {
      userId,
      notifyEnabled: true,
      notifyTimeZone: "Europe/Paris",
      country: "FR",
      ...settings,
    },
  });
  await prisma.deviceToken.create({
    data: {
      userId,
      sessionId: sha256(`session-${userId}`),
      token,
      environment: "sandbox",
      createdAt: registered,
    },
  });
}

const show = (id: string, dates: Array<string | null>, status = "watching", more = {}) =>
  addShow(ME, { id, name: `Show ${id}`, status, seasons: [dates], ...more });

const set = (data: Record<string, unknown>) =>
  prisma.settings.update({ where: { userId: ME }, data });
const notifiedOn = async () =>
  (await prisma.settings.findUniqueOrThrow({ where: { userId: ME } })).notifiedOn;
const log = async () =>
  (await prisma.notificationLog.findMany({ orderBy: { refKey: "asc" } })).map(
    ({ refKey, status }) => `${refKey} ${status}`,
  );

let lines: string[];

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  lines = [];
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line) => void lines.push(line));
  }
  answer = () => ({ status: "sent" });
  vi.mocked(getMovieReleaseDates).mockReset().mockResolvedValue([]);
  await resetDatabase();
  await addAccount(ME);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("what is announced", () => {
  it("is one notification per show, as the app was promised it", async () => {
    // One new episode and nothing else left, so it can be marked watched.
    await addShow(ME, {
      id: "100",
      name: "Harbour Lights",
      status: "watching",
      seasons: [["2026-12-15", "2026-12-22", "2026-12-29"]],
      watched: [["100-s1e1", "2026-12-16T20:00:00.000Z"]],
    });
    await addShow(ME, {
      id: "300",
      name: "Paper Garden",
      status: "watching",
      seasons: [["2025-03-01"], ["2026-12-21", "2026-12-22", "2026-12-22", "2026-12-23"]],
      watched: [["300-s1e1", "2025-03-02T20:00:00.000Z"]],
    });

    expect(await run()).toMatchObject({ accounts: 1, sent: 2, failed: 0, errors: 0 });
    expect(sent.map(({ payload }) => payload)).toEqual([
      await fixture("push-episode"),
      await fixture("push-show"),
    ]);
    expect(await log()).toEqual([
      "show:100:2026-12-22 sent",
      "show:300:2026-12-21 sent",
      "show:300:2026-12-22 sent",
    ]);
  });

  it("offers Mark watched only when it can mean one thing", async () => {
    // An older one still to watch, and two at once.
    await show("1", ["2026-12-01", "2026-12-22"]);
    await show("2", ["2026-12-22", "2026-12-22"]);
    await run();

    for (const { payload } of sent) {
      expect(payload.aps.category).toBe("TITLE");
      expect(payload).not.toHaveProperty("episodeId");
    }
    expect(sent).toHaveLength(2);
  });

  it("looks back two days, leaves out the watched, and skips no date", async () => {
    await show("1", ["2026-12-19", "2026-12-20", null, "2026-12-23"], "watching", {
      watched: [],
    });
    await show("2", ["2026-12-22"], "watching", {
      watched: [["2-s1e1", "2026-12-22T12:00:00.000Z"]],
    });

    expect((await run()).bodies).toEqual(["New on 20 Dec: S01E02 · Part 2"]);
  });

  it("is only shows being watched, plus the watchlist when asked", async () => {
    for (const status of ["watching", "watchlist", "paused", "stopped"]) {
      await show(status, ["2026-12-22"], status);
    }
    await run();
    expect(sent.map(({ payload }) => payload.id)).toEqual(["watching"]);

    await set({ notifyWatchlist: true });
    await run(daysOn(1));
    expect(sent.map(({ payload }) => payload.id)).toEqual(["watchlist"]);
  });

  it("can be premieres only, or no episodes at all", async () => {
    await show("1", ["2026-12-22", "2026-12-22"]);
    await show("2", ["2026-12-01", "2026-12-22"]);
    await set({ notifyPremieresOnly: true });
    expect((await run()).bodies).toEqual(["New today: S01E01 · Part 1"]);

    await prisma.notificationLog.deleteMany();
    await set({ notifyEpisodes: false, notifiedOn: null });
    expect((await run()).bodies).toEqual([]);
  });

  it("leaves out what came before the phone was registered, and keeps that day", async () => {
    await prisma.deviceToken.updateMany({
      data: { createdAt: new Date("2026-12-21T20:00:00.000Z") },
    });
    await show("1", ["2026-12-20"]);
    await show("2", ["2026-12-21"]);
    await run();

    expect(sent.map(({ payload }) => payload.id)).toEqual(["2"]);
  });
});

describe("movies", () => {
  const movie = async (id: string, status = "watchlist") => {
    await prisma.movie.create({
      data: { id, title: `Movie ${id}`, releaseDate: day("2026-10-01") },
    });
    await prisma.trackedMovie.create({ data: { userId: ME, movieId: id, status } });
  };
  const release = (kind: "digital" | "cinema", date: string) => ({ kind, date: day(date) });

  it("are announced on their digital release in the account's country", async () => {
    const dates: Record<string, Awaited<ReturnType<typeof getMovieReleaseDates>>> = {
      "603": [{ code: "FR", releases: [release("cinema", "2026-10-01"), release("digital", "2026-12-22")] }],
      // Not announced: abroad, in cinemas, still ahead, too long ago, a reissue.
      "2": [{ code: "US", releases: [release("digital", "2026-12-22")] }],
      "3": [{ code: "FR", releases: [release("cinema", "2026-12-22")] }],
      "4": [{ code: "FR", releases: [release("digital", "2026-12-23")] }],
      "5": [{ code: "FR", releases: [release("digital", "2026-12-19")] }],
      "6": [{ code: "FR", releases: [release("digital", "2026-12-22"), release("digital", "2025-01-01")] }],
      "8": [{ code: "FR", releases: [release("digital", "2026-12-22")] }],
    };
    for (const id of Object.keys(dates)) await movie(id, id === "8" ? "watched" : undefined);
    await movie("7");
    vi.mocked(getMovieReleaseDates).mockImplementation(async (id) => {
      if (id === "7") throw new TmdbError("down");
      return dates[id];
    });

    expect(await run()).toMatchObject({ sent: 1, errors: 0 });
    expect(sent[0].payload).toEqual(await fixture("push-movie"));
    expect(await log()).toEqual(["movie:603:2026-12-22 sent"]);
  });

  it("need a country and the choice to be on", async () => {
    await movie("603");
    vi.mocked(getMovieReleaseDates).mockResolvedValue([
      { code: "FR", releases: [release("digital", "2026-12-22")] },
    ]);

    await set({ country: null });
    expect((await run()).sent).toBe(0);
    await set({ country: "FR", notifyMovies: false, notifiedOn: null });
    expect((await run()).sent).toBe(0);
    await set({ notifyMovies: true, notifiedOn: null });
    expect((await run()).sent).toBe(1);
  });
});

describe("when", () => {
  beforeEach(() => show("1", ["2026-12-22"]));

  it("waits for the account's hour, in its own time zone", async () => {
    await set({ notifyHour: 19 });
    expect((await run()).accounts).toBe(0);
    expect(await notifiedOn()).toBeNull();

    // Any time after it does, so a late run still sends.
    expect((await run(new Date(NOW.getTime() + 4 * HOUR))).sent).toBe(1);

    expect(localClock("America/Los_Angeles", NOW)).toEqual({ date: "2026-12-22", hour: 9 });
    expect(localClock("Asia/Tokyo", NOW)).toEqual({ date: "2026-12-23", hour: 2 });
    expect(localClock("UTC", new Date("2026-12-22T00:10:00Z")).hour).toBe(0);
  });

  it("is once a day, even when more turns up", async () => {
    expect((await run()).sent).toBe(1);
    await show("2", ["2026-12-22"]);

    expect((await run(new Date(NOW.getTime() + HOUR))).accounts).toBe(0);
    // The next day brings it, with its date rather than "today".
    expect((await run(daysOn(1))).bodies).toEqual(["New on 22 Dec: S01E01 · Part 1"]);
  });

  it("doesn't start a day over for someone who flew west", async () => {
    await set({ notifiedOn: "2026-12-23" });
    expect((await run()).accounts).toBe(0);
    expect(await notifiedOn()).toBe("2026-12-23");
  });

  it("names the date when it isn't the account's own", async () => {
    // Half past midnight on the 23rd in Paris is still the 22nd in New York.
    await set({ notifyHour: 0 });
    expect((await run(new Date("2026-12-22T23:30:00.000Z"))).bodies).toEqual([
      "New on 22 Dec: S01E01 · Part 1",
    ]);
  });

  it("is never while switched off, without a time zone, or without a phone", async () => {
    for (const data of [{ notifyEnabled: false }, { notifyTimeZone: null }]) {
      await set(data);
      expect((await run()).accounts).toBe(0);
      await set({ notifyEnabled: true, notifyTimeZone: "Europe/Paris" });
    }

    // A session that has lapsed is a phone that was signed out.
    await prisma.session.updateMany({ data: { expiresAt: new Date(NOW.getTime() - 1) } });
    expect((await run()).accounts).toBe(0);
    expect(await notifiedOn()).toBeNull();
  });

  it("goes to the account's own phones, and not to one whose session lapsed", async () => {
    await addSession(ME, "lapsed", -1000);
    await prisma.deviceToken.create({
      data: { userId: ME, sessionId: sha256("lapsed"), token: "bb".repeat(32), environment: "sandbox" },
    });
    await addAccount("other", { notifyEnabled: false }, "cc".repeat(32));

    await run();
    expect(sent.map(({ token }) => token)).toEqual([TOKEN]);
  });

  it("starts nothing past the deadline, and leaves the account due", async () => {
    expect(await run(NOW, NOW.getTime() - 1)).toMatchObject({ accounts: 0, deadlineHit: true });
    expect(await notifiedOn()).toBeNull();
    expect((await run()).sent).toBe(1);
  });
});

describe("claiming and retrying", () => {
  beforeEach(() => show("1", ["2026-12-22"]));

  it("sends once when two runs overlap", async () => {
    sent = [];
    const both = await Promise.all(
      [1, 2].map(() => sendDueNotifications(sender, { now: NOW, deadline: Infinity })),
    );
    expect(both.map(({ accounts }) => accounts).sort()).toEqual([0, 1]);
    expect(sent).toHaveLength(1);
  });

  it("makes up a failed one the next day, then stops", async () => {
    answer = () => ({ status: "failed", reason: "BadDeviceToken" });
    expect(await run()).toMatchObject({ sent: 0, failed: 1 });
    expect(await log()).toEqual(["show:1:2026-12-22 failed"]);

    answer = () => ({ status: "sent" });
    expect((await run(daysOn(1))).sent).toBe(1);
    expect(await log()).toEqual(["show:1:2026-12-22 sent"]);
    expect((await run(daysOn(2))).sent).toBe(0);
  });

  it("takes over a claim nobody finished, but not a fresh one", async () => {
    const claimed = (ago: number) =>
      prisma.notificationLog.create({
        data: {
          userId: ME,
          kind: "show",
          refKey: "show:1:2026-12-22",
          status: "pending",
          claimedAt: new Date(NOW.getTime() - ago),
        },
      });

    await claimed(HOUR / 2);
    expect((await run()).sent).toBe(0);

    await prisma.notificationLog.deleteMany();
    await set({ notifiedOn: null });
    await claimed(HOUR + 1);
    expect((await run()).sent).toBe(1);
  });

  it("words only the dates it claimed", async () => {
    await run();
    await prisma.episode.create({
      data: {
        id: "1-s1e2",
        showId: "1",
        seasonNumber: 1,
        episodeNumber: 2,
        name: "Part 2",
        airDate: day("2026-12-23"),
      },
    });

    expect((await run(daysOn(1))).bodies).toEqual(["New today: S01E02 · Part 2"]);
    // The first is still unwatched, so there is nothing to mark.
    expect(sent[0].payload.aps.category).toBe("TITLE");
  });

  it("claims before it sends", async () => {
    let during: string[] = [];
    await sendDueNotifications(
      {
        ...sender,
        async send() {
          during = await log();
          return { status: "sent" };
        },
      },
      { now: NOW, deadline: Infinity },
    );
    expect(during).toEqual(["show:1:2026-12-22 pending"]);
  });

  it("forgets a phone the app is gone from, and counts one that took it", async () => {
    await addSession(ME, "second");
    await prisma.deviceToken.create({
      data: { userId: ME, sessionId: sha256("second"), token: "bb".repeat(32), environment: "production" },
    });
    answer = (token) => (token === TOKEN ? { status: "gone" } : { status: "sent" });

    expect(await run()).toMatchObject({ sent: 1, failed: 0 });
    expect((await prisma.deviceToken.findMany()).map(({ token }) => token)).toEqual([
      "bb".repeat(32),
    ]);
    expect(lines.join("\n")).not.toMatch(/aaaa|bbbb/);
  });

  it("keeps a phone after any other failure, and never logs its token", async () => {
    answer = () => ({ status: "failed", reason: "BadDeviceToken" });
    await run();

    expect(await prisma.deviceToken.count()).toBe(1);
    expect(lines.join("\n")).toContain("BadDeviceToken");
    expect(lines.join("\n")).not.toContain("aaaa");
  });

  it("carries on with the others when one account breaks", async () => {
    await set({ notifyTimeZone: "Not/AZone" });
    await addAccount("other", {}, "cc".repeat(32));
    await prisma.trackedShow.create({ data: { userId: "other", showId: "1", status: "watching" } });

    expect(await run()).toMatchObject({ accounts: 1, sent: 1, errors: 1 });
    expect(sent[0].token).toBe("cc".repeat(32));
  });
});

describe("the route", () => {
  const get = (secret?: string) =>
    GET(
      new Request("https://example.test/api/cron/notify", {
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
      }),
    );
  const configure = (key: string) => {
    vi.stubEnv("APNS_KEY", key);
    vi.stubEnv("APNS_KEY_ID", "KEY");
    vi.stubEnv("APNS_TEAM_ID", "TEAM");
    vi.stubEnv("APNS_TOPIC", "com.example.tv");
  };
  const untouched = async () => {
    expect(await notifiedOn()).toBeNull();
    expect(await log()).toEqual([]);
  };

  beforeEach(async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    for (const name of ["APNS_KEY", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_TOPIC"]) {
      vi.stubEnv(name, "");
    }
    await show("1", ["2026-12-22"]);
  });

  it("answers only to the cron secret", async () => {
    for (const secret of [undefined, "wrong", "s3cret-and-more"]) {
      expect((await get(secret)).status).toBe(401);
    }

    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await get()).status).toBe(401);
  });

  it("does nothing at all without Apple's key, or with a broken one", async () => {
    const response = await get("s3cret");
    expect([response.status, await response.json()]).toEqual([200, { configured: false }]);
    await untouched();

    configure("nonsense");
    expect((await get("s3cret")).status).toBe(500);
    expect(lines.join("\n")).not.toContain("nonsense");
    await untouched();
  });

  it("runs once there is one", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    configure(privateKey.export({ type: "pkcs8", format: "pem" }) as string);
    // Nobody is due, so nothing is sent to Apple from a test.
    await set({ notifyHour: 23 });

    expect(await (await get("s3cret")).json()).toEqual({
      configured: true,
      accounts: 0,
      sent: 0,
      failed: 0,
      errors: 0,
      deadlineHit: false,
    });
  });
});
