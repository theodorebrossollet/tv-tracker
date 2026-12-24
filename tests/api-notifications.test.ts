import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PushOutcome } from "@/lib/apns";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));

// Only the connection to Apple is replaced; the routes ask for it as they do
// in production.
const apple = vi.hoisted(() => ({
  configured: true,
  send: vi.fn(async (): Promise<PushOutcome> => ({ status: "sent" })),
  close: vi.fn(),
}));
vi.mock("@/lib/apns", () => ({
  apnsConfig: () => (apple.configured ? {} : null),
  createApnsSender: () => apple,
}));

const devices = await import("@/app/api/v1/devices/route");
const { POST: test } = await import("@/app/api/v1/devices/test/route");
const { POST: logout } = await import("@/app/api/v1/auth/logout/route");
const settings = await import("@/app/api/v1/settings/notifications/route");
const { prisma } = await import("@/lib/prisma");
const { signOutEverywhere } = await import("@/lib/services/accounts");
const { clearAllData, updateNotificationPrefs } = await import("@/lib/services/settings");
const { addSession, fixture, read, sha256 } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

const T = { me: "a".repeat(64), other: "b".repeat(64) };
const PHONE = "12".repeat(32);
const DEVICE = { token: PHONE, environment: "production", timeZone: "Europe/Paris" };

const call = (route: typeof test, token: string | null, body?: unknown) =>
  route(
    new Request("https://example.test/api/v1/x", {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    undefined,
  ).then(read);

const phones = async () =>
  (await prisma.deviceToken.findMany({ orderBy: { token: "asc" } })).map(
    ({ token, userId }) => [token.slice(0, 2), userId],
  );

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-22T17:30:00.000Z"), toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  revalidatePath.mockClear();
  apple.configured = true;
  apple.send.mockReset().mockResolvedValue({ status: "sent" });
  await resetDatabase();
  for (const who of ["me", "other"] as const) {
    await seedUser(who);
    await addSession(who, T[who]);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the notification settings", () => {
  it("have the defaults until something is changed, and answer like the fixture", async () => {
    expect((await call(settings.GET, T.me)).body).toEqual({
      enabled: false,
      episodes: true,
      movies: true,
      premieresOnly: false,
      watchlist: false,
      hour: 18,
      timeZone: null,
    });
    // Reading leaves no row behind; the first change makes one.
    expect(await prisma.settings.count()).toBe(0);

    await call(settings.PUT, T.me, { hour: 20 });
    expect((await call(settings.GET, T.me)).body).toMatchObject({ enabled: false, episodes: true, hour: 20 });

    const { body } = await call(settings.PUT, T.me, {
      enabled: true,
      movies: false,
      watchlist: true,
      timeZone: "Europe/Paris",
    });
    expect(body).toEqual(await fixture("notification-settings"));
    expect(await prisma.settings.findMany()).toMatchObject([{ userId: "me" }]);
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("share the master switch with the website, and leave the rest of the row", async () => {
    await prisma.settings.create({ data: { userId: "me", country: "FR", providerIds: "8" } });
    await updateNotificationPrefs("me", true);
    expect((await call(settings.GET, T.me)).body.enabled).toBe(true);

    await call(settings.PUT, T.me, { premieresOnly: true });
    expect(await prisma.settings.findUnique({ where: { userId: "me" } })).toMatchObject({
      notifyEnabled: true,
      notifyPremieresOnly: true,
      country: "FR",
      providerIds: "8",
    });
  });

  it("refuse anything malformed, and change nothing", async () => {
    for (const bad of [
      {},
      { country: "US" },
      { notifiedOn: "2026-01-01" },
      { enabled: "true" },
      { enabled: null },
      { movies: { set: true } },
      { hour: 24 },
      { hour: -1 },
      { hour: 7.5 },
      { hour: "18" },
      { timeZone: "+01:00" },
      { timeZone: "Europe/Nowhere" },
      { timeZone: "" },
      { timeZone: null },
      { episodes: false, hour: 99 },
      [],
    ]) {
      expect(await call(settings.PUT, T.me, bad), JSON.stringify(bad)).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
    expect(await prisma.settings.count()).toBe(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("registering a phone", () => {
  it("saves it with the time zone, and turns nothing on", async () => {
    const { status, body } = await call(devices.PUT, T.me, { ...DEVICE, token: PHONE.toUpperCase() });

    expect(status).toBe(200);
    expect(body).toMatchObject({ enabled: false, timeZone: "Europe/Paris" });
    expect(await prisma.deviceToken.findMany()).toMatchObject([
      { userId: "me", sessionId: sha256(T.me), token: PHONE, environment: "production" },
    ]);
  });

  it("refuses anything malformed", async () => {
    for (const bad of [
      { token: undefined },
      { token: "../../x" },
      { token: "zz".repeat(32) },
      { token: "ab" },
      { token: [PHONE] },
      { environment: "staging" },
      { environment: undefined },
      { timeZone: undefined },
      { timeZone: "+02:00" },
      { timeZone: 5 },
    ]) {
      expect(
        await call(devices.PUT, T.me, { ...DEVICE, ...bad }),
        JSON.stringify(bad),
      ).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(await phones()).toEqual([]);
    expect(await prisma.settings.count()).toBe(0);
  });

  it("keeps one token per session, and the date the phone was first seen", async () => {
    await call(devices.PUT, T.me, DEVICE);
    const [{ createdAt }] = await prisma.deviceToken.findMany();

    vi.setSystemTime(new Date("2026-12-25T09:00:00.000Z"));
    // Apple changed the token, and the phone is in Tokyo.
    await call(devices.PUT, T.me, { ...DEVICE, token: "34".repeat(32), timeZone: "Asia/Tokyo" });

    expect(await prisma.deviceToken.findMany()).toMatchObject([
      { token: "34".repeat(32), createdAt, lastSeenAt: new Date() },
    ]);
    expect((await call(settings.GET, T.me)).body.timeZone).toBe("Asia/Tokyo");
  });

  it("moves a token to the last account to sign in on that phone", async () => {
    await call(devices.PUT, T.me, DEVICE);
    vi.setSystemTime(new Date("2026-12-25T09:00:00.000Z"));
    await call(devices.PUT, T.other, DEVICE);

    expect(await phones()).toEqual([["12", "other"]]);
    // New to this account, whatever it was to the last one.
    expect((await prisma.deviceToken.findFirstOrThrow()).createdAt).toEqual(new Date());
  });

  it("is undone by asking, signing out, or signing out everywhere", async () => {
    await call(devices.PUT, T.other, { ...DEVICE, token: "56".repeat(32) });

    for (const undo of [
      () => call(devices.DELETE, T.me),
      () => call(logout, T.me),
      () => signOutEverywhere("me"),
    ]) {
      await prisma.session.deleteMany({ where: { userId: "me" } });
      await addSession("me", T.me);
      await call(devices.PUT, T.me, DEVICE);
      expect(await phones()).toHaveLength(2);
      await undo();
      expect(await phones()).toEqual([["56", "other"]]);
    }
  });
});

describe("the test notification", () => {
  it("goes to the caller's own phones, once a minute", async () => {
    await call(devices.PUT, T.me, DEVICE);
    await call(devices.PUT, T.other, { ...DEVICE, token: "56".repeat(32) });

    const both = await Promise.all([call(test, T.me), call(test, T.me)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 429]);
    expect(both.find(({ status }) => status === 200)?.body).toEqual({ sent: 1 });
    expect(apple.send.mock.calls).toEqual([
      [expect.objectContaining({ token: PHONE }), await fixture("push-test")],
    ]);
    expect(apple.close).toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 59_000);
    expect((await call(test, T.me)).code).toBe("limited");
    // Someone else's minute is their own.
    expect((await call(test, T.other)).status).toBe(200);
    vi.setSystemTime(Date.now() + 1_000);
    expect((await call(test, T.me)).status).toBe(200);
  });

  it("says why it can't, without using up the minute", async () => {
    expect(await call(test, T.me)).toMatchObject({ status: 403, code: "not_allowed" });

    await call(devices.PUT, T.me, DEVICE);
    apple.configured = false;
    expect(await call(test, T.me)).toMatchObject({
      status: 403,
      body: { error: { message: "Notifications aren't set up on the server yet." } },
    });
    expect(await prisma.notificationLog.count()).toBe(0);
    expect(apple.send).not.toHaveBeenCalled();
  });

  it("reports a refusal, and forgets a phone that is gone", async () => {
    await call(devices.PUT, T.me, DEVICE);
    apple.send.mockResolvedValue({ status: "failed", reason: "BadDeviceToken" });
    expect(await call(test, T.me)).toMatchObject({ status: 502, code: "upstream" });
    expect(await phones()).toHaveLength(1);

    vi.setSystemTime(Date.now() + 60_000);
    apple.send.mockResolvedValue({ status: "gone" });
    expect((await call(test, T.me)).status).toBe(502);
    expect(await phones()).toEqual([]);
  });
});

it("refuses every route without a session", async () => {
  for (const route of [settings.GET, settings.PUT, devices.PUT, devices.DELETE, test]) {
    expect(await call(route, null, DEVICE)).toMatchObject({ status: 401, code: "signed_out" });
  }
});

it("clears the log with the account's data, and keeps the phone and its session", async () => {
  await call(devices.PUT, T.me, DEVICE);
  const row = { kind: "show", refKey: "show:1:2026-12-22", status: "sent", claimedAt: new Date() };
  await prisma.notificationLog.createMany({
    data: [{ userId: "me", ...row }, { userId: "other", ...row }],
  });
  await call(settings.PUT, T.me, { enabled: true, hour: 8 });

  expect(await clearAllData("me")).toEqual({ ok: true });

  expect((await prisma.notificationLog.findMany()).map(({ userId }) => userId)).toEqual(["other"]);
  expect(await phones()).toEqual([["12", "me"]]);
  // Off, and with no time zone: nothing is sent until the app is asked again.
  expect((await call(settings.GET, T.me)).body).toMatchObject({ enabled: false, timeZone: null });
});
