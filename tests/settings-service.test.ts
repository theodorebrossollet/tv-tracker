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

const service = await import("@/lib/services/settings");
const actions = await import("@/app/actions");
const { MAX_PROVIDERS } = await import("@/lib/alternate-countries");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase, seedShow, seedUser, TEST_USER_ID } = await import(
  "./helpers"
);

const ME = TEST_USER_ID;
const OTHER = "other";
const invalid = (error: string) => ({ ok: false, code: "invalid", error });

const everything = async (userId?: string) => [
  await prisma.settings.findMany({ where: { userId } }),
  await prisma.trackedShow.findMany({ where: { userId } }),
  await prisma.watchedEpisode.findMany({ where: { userId } }),
];

beforeEach(async () => {
  revalidatePath.mockClear();
  await resetDatabase();
  for (const userId of [ME, OTHER]) {
    await seedUser(userId);
    await seedShow({ offsets: [-1], status: "watching", watched: [0], userId });
    await prisma.settings.create({
      data: { userId, notifyEnabled: false, country: "FR", providerIds: "8" },
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("settings services", () => {
  it("change the given user's rows only", async () => {
    const before = await everything(OTHER);
    const ok = { ok: true };

    expect(await service.updateNotificationPrefs(ME, true)).toEqual(ok);
    expect(await service.updateCountry(ME, " us ")).toEqual(ok);
    expect(await service.updateProviders(ME, [8, 9, 8])).toEqual(ok);
    expect(
      await prisma.settings.findUnique({ where: { userId: ME } }),
    ).toMatchObject({ notifyEnabled: true, country: "US", providerIds: "8,9" });

    expect(await service.clearAllData(ME)).toEqual(ok);
    expect(await everything(ME)).toEqual([[], [], []]);
    expect(await everything(OTHER)).toEqual(before);
  });

  it("call a malformed argument invalid, and change nothing", async () => {
    const before = await everything();

    // `{ set: true }` is what Prisma would otherwise accept as an update.
    for (const bad of ["true", 1, null, undefined, {}, { set: true }] as never[]) {
      expect(await service.updateNotificationPrefs(ME, bad)).toEqual(
        invalid("That change isn't available."),
      );
    }
    for (const bad of [5, null, undefined, {}, ["US"], "USA", "1"] as never[]) {
      expect(await service.updateCountry(ME, bad)).toEqual(
        invalid("Country must be a two-letter code."),
      );
    }
    for (const bad of [
      "8",
      null,
      { length: 1 },
      ["8"],
      [0],
      [1.5],
      Array.from({ length: MAX_PROVIDERS + 1 }, (_, i) => i + 1),
    ] as never[]) {
      expect(await service.updateProviders(ME, bad)).toEqual(
        invalid("Invalid provider selection."),
      );
    }
    expect(await everything()).toEqual(before);
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.Settings");
    vi.spyOn(prisma.settings, "upsert").mockRejectedValue(behind);
    vi.spyOn(prisma, "$transaction").mockRejectedValue(behind);

    for (const result of [
      await service.updateNotificationPrefs(ME, true),
      await service.updateCountry(ME, "US"),
      await service.updateProviders(ME, [8]),
      await service.clearAllData(ME),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "updating" });
    }
  });
});

describe("settings actions", () => {
  it("refresh what each change shows up in, and nothing after a refusal", async () => {
    await service.updateCountry(ME, "US");
    expect(await actions.updateCountry("USA")).toEqual({
      ok: false,
      error: "Country must be a two-letter code.",
    });
    await actions.updateProviders([0]);
    await actions.updateNotificationPrefs("yes" as never);
    expect(revalidatePath).not.toHaveBeenCalled();

    const page = ["/settings"];
    const all = ["/", "layout"];
    for (const [run, calls] of [
      [() => actions.updateNotificationPrefs(true), [page]],
      [() => actions.updateCountry("US"), [page, all]],
      [() => actions.updateProviders([8]), [page, all]],
      [() => actions.clearAllData(), [all]],
    ] as const) {
      revalidatePath.mockClear();
      expect(await run()).toEqual({ ok: true });
      expect(revalidatePath.mock.calls).toEqual(calls);
    }
  });
});
