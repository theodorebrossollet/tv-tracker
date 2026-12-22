import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));

const { createSession, getSession, hashCode, SESSION_COOKIE } = await import(
  "@/lib/auth"
);
const service = await import("@/lib/services/accounts");
const actions = await import("@/app/account-actions");
const { FAILURE_THRESHOLD } = await import("@/lib/login-throttle");
const { hashPassword } = await import("@/lib/password");
const { PASSWORD_MAX } = await import("@/lib/password-rules");
const { prisma } = await import("@/lib/prisma");
const { resetDatabase } = await import("./helpers");

// What the service adds to what `auth.test.ts` already covers through the
// actions: the codes, the checks an API's JSON body needs, and that the cookie
// and the web's cache belong to the action.

const CODE = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const OTHER_CODE = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const UNKNOWN_CODE = "ffffffffffffffffffffffffffffffff";
const PASSWORD = "hunter2hunter2";
const NEW_PASSWORD = "correct horse";
const HASH = await hashPassword(PASSWORD);

const invalid = (error: string) => ({ ok: false, code: "invalid", error });
const NO_CODE = invalid("Enter your account code.");
const NO_CREDENTIALS = invalid("Enter your nickname and password.");
const WRONG_CODE = {
  ok: false,
  code: "not_allowed",
  error: "That code isn't recognised.",
};
const WRONG_CREDENTIALS = {
  ok: false,
  code: "not_allowed",
  error: "Wrong nickname or password.",
};

/**
 * Not text. The long arrays and objects matter most: they have a `length` that
 * passes for a password's.
 */
const NOT_TEXT = [
  5,
  true,
  null,
  undefined,
  {},
  { length: 12 },
  Array(12).fill("x"),
] as never[];

const everything = async () => [
  await prisma.user.findMany({ orderBy: { id: "asc" } }),
  await prisma.session.findMany({ orderBy: { id: "asc" } }),
];

const addSession = (userId: string, id: string) =>
  prisma.session.create({
    data: { id, userId, expiresAt: new Date(Date.now() + 1e9) },
  });

/** The gate's answer for `me`, whose current session is `mine-1`. */
const ME = {
  sessionId: "mine-1",
  user: { id: "me", nickname: "theo", hasPassword: true },
};
const FRESH = { id: "fresh", nickname: null };

/** Two finished accounts with two sessions each, and one not set up yet. */
beforeEach(async () => {
  jar.clear();
  revalidatePath.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await resetDatabase();
  for (const [id, nickname, code] of [
    ["me", "theo", CODE],
    ["other", "sam", OTHER_CODE],
  ]) {
    await prisma.user.create({
      data: {
        id,
        nickname,
        nicknameKey: nickname,
        codeHash: hashCode(code),
        passwordHash: HASH,
      },
    });
  }
  await prisma.user.create({ data: { id: "fresh", codeHash: "none" } });
  await addSession("me", "mine-1");
  await addSession("me", "mine-2");
  await addSession("other", "theirs-1");
  await addSession("other", "theirs-2");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("account services", () => {
  it("a sign-in returns a working token and leaves the cookie alone", async () => {
    const byPassword = await service.loginWithPassword(" Theo ", PASSWORD, "web");
    expect(byPassword).toEqual({
      ok: true,
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(jar.size).toBe(0);

    // Stored as a hash only, and good for the account it was issued to.
    const token = (byPassword as { token: string }).token;
    expect(await prisma.session.count({ where: { id: token } })).toBe(0);
    jar.set(SESSION_COOKIE, token);
    expect((await getSession())?.user.id).toBe("me");
    jar.clear();

    expect(await service.loginWithCode(CODE)).toEqual({
      ok: true,
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      needsPassword: true,
    });
    expect(jar.size).toBe(0);
  });

  it("touch the given account only", async () => {
    const theirs = async () => [
      await prisma.user.findUnique({ where: { id: "other" } }),
      await prisma.session.findMany({ where: { userId: "other" } }),
    ];
    const before = await theirs();

    expect(await service.changePassword(ME, CODE, NEW_PASSWORD)).toEqual({
      ok: true,
    });
    const left = await prisma.session.findMany({ where: { userId: "me" } });
    expect(left.map((row) => row.id)).toEqual(["mine-1"]);

    expect(await service.signOutEverywhere("me")).toEqual({ ok: true });
    expect(await prisma.session.count({ where: { userId: "me" } })).toBe(0);

    expect(await service.completeOnboarding(FRESH, "Newbie", PASSWORD)).toEqual({
      ok: true,
    });
    expect(await theirs()).toEqual(before);
  });

  it("call anything that isn't text invalid, and change nothing", async () => {
    const before = await everything();

    for (const bad of NOT_TEXT) {
      expect(await service.loginWithCode(bad)).toEqual(NO_CODE);
      expect(await service.changePassword(ME, bad, NEW_PASSWORD)).toEqual(NO_CODE);
      expect(await service.loginWithPassword(bad, PASSWORD, "web")).toEqual(
        NO_CREDENTIALS,
      );
      expect(await service.loginWithPassword("theo", bad, "web")).toEqual(
        NO_CREDENTIALS,
      );
      expect(await service.completeOnboarding(FRESH, bad, PASSWORD)).toEqual(
        invalid("Choose a nickname."),
      );
      const tooShort = invalid("Use at least 8 characters.");
      expect(await service.completeOnboarding(FRESH, "Newbie", bad)).toEqual(
        tooShort,
      );
      expect(await service.changePassword(ME, CODE, bad)).toEqual(tooShort);
    }
    expect(await everything()).toEqual(before);
  });

  it("call empty or rule-breaking text invalid, and change nothing", async () => {
    const before = await everything();

    expect(await service.loginWithCode("  ")).toEqual(NO_CODE);
    expect(await service.changePassword(ME, "  ", NEW_PASSWORD)).toEqual(NO_CODE);
    expect(await service.loginWithPassword(" ", PASSWORD, "web")).toEqual(NO_CREDENTIALS);
    expect(await service.loginWithPassword("theo", "", "web")).toEqual(NO_CREDENTIALS);
    for (const result of [
      await service.completeOnboarding(FRESH, "a/b", PASSWORD),
      await service.completeOnboarding(FRESH, "Newbie", "short"),
      await service.changePassword(ME, CODE, "short"),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(await everything()).toEqual(before);
  });

  it("give a malformed credential the same code as a wrong one", async () => {
    // Otherwise the code would say what the sentence is careful not to: what
    // shape to send, or which half was wrong.
    for (const code of ["not-a-code", UNKNOWN_CODE]) {
      expect(await service.loginWithCode(code)).toEqual(WRONG_CODE);
      expect(await service.changePassword(ME, code, NEW_PASSWORD)).toEqual(
        WRONG_CODE,
      );
    }
    // Someone else's real code doesn't open this account either.
    expect(await service.changePassword(ME, OTHER_CODE, NEW_PASSWORD)).toEqual(
      WRONG_CODE,
    );
    for (const [nickname, password] of [
      ["theo", "wrong password"],
      ["nobody", PASSWORD],
      ["theo", "x".repeat(PASSWORD_MAX + 1)],
      ["x".repeat(500), PASSWORD],
    ]) {
      expect(await service.loginWithPassword(nickname, password, "web")).toEqual(
        WRONG_CREDENTIALS,
      );
    }
  });

  it("limited while an account is locked, even for the right password", async () => {
    const limited = {
      ok: false,
      code: "limited",
      error: expect.stringMatching(/^Too many attempts\./),
    };
    await prisma.user.update({
      where: { id: "me" },
      data: {
        failedLogins: FAILURE_THRESHOLD,
        lockedUntil: new Date(Date.now() + 60_000),
      },
    });
    expect(await service.loginWithPassword("theo", PASSWORD, "web")).toEqual(limited);

    // The other refusal: the lock is free, but another attempt claims it first.
    await prisma.user.update({
      where: { id: "me" },
      data: { lockedUntil: null },
    });
    vi.spyOn(prisma.user, "updateMany").mockResolvedValueOnce({ count: 0 });
    expect(await service.loginWithPassword("theo", PASSWORD, "web")).toEqual(limited);
  });

  it("not_allowed: a taken nickname, or an account already set up", async () => {
    expect(await service.completeOnboarding(FRESH, "THEO", PASSWORD)).toEqual({
      ok: false,
      code: "not_allowed",
      error: "That nickname is taken.",
    });
    expect(await service.completeOnboarding(ME.user, "", NEW_PASSWORD)).toEqual({
      ok: false,
      code: "not_allowed",
      error: "Your account has already been set up.",
    });
  });

  it("say updating when the database is behind the code", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const behind = new Error("no such table: main.User");
    vi.spyOn(prisma.user, "findUnique").mockRejectedValue(behind);
    vi.spyOn(prisma.user, "updateMany").mockRejectedValue(behind);
    vi.spyOn(prisma.session, "deleteMany").mockRejectedValue(behind);

    for (const result of [
      await service.loginWithCode(CODE),
      await service.loginWithPassword("theo", PASSWORD, "web"),
      await service.signOutEverywhere("me"),
      await service.completeOnboarding(FRESH, "Newbie", PASSWORD),
      await service.changePassword(ME, CODE, NEW_PASSWORD),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "updating" });
    }
  });
});

describe("signing in before the Session.client migration", () => {
  // For real, by taking the column away: this happened in production.
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.$executeRawUnsafe('ALTER TABLE "Session" DROP COLUMN "client"');
  });
  afterEach(async () => {
    await prisma.$executeRawUnsafe('ALTER TABLE "Session" ADD COLUMN "client" TEXT');
  });

  it("says updating, and costs nobody their password or sessions", async () => {
    const state = async () => [
      await prisma.user.findMany({ orderBy: { id: "asc" } }),
      await prisma.session.findMany({
        select: { id: true, userId: true },
        orderBy: { id: "asc" },
      }),
    ];
    const before = await state();

    for (const result of [
      await service.loginWithCode(CODE),
      await service.loginWithPassword("theo", PASSWORD, "web"),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "updating" });
    }
    expect(await state()).toEqual(before);
  });
});

describe("account actions", () => {
  it("never hand the browser a code, on any refusal", async () => {
    for (const result of [
      await actions.loginWithCode("nope"),
      await actions.loginWithPassword("theo", "wrong password"),
    ]) {
      expect(result).toEqual({ ok: false, error: expect.any(String) });
    }
    await createSession("me");
    expect(await actions.changePassword("nope", NEW_PASSWORD)).toEqual({
      ok: false,
      error: WRONG_CODE.error,
    });
    expect(await actions.completeOnboarding("", NEW_PASSWORD)).toEqual({
      ok: false,
      error: "Your account has already been set up.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("set the cookie, refresh the web's cache and redirect on success", async () => {
    const steps: [() => Promise<unknown>, string, boolean][] = [
      [() => actions.loginWithPassword("theo", PASSWORD), "/", true],
      [() => actions.signOutEverywhere(), "/login", false],
      [() => actions.loginWithCode(CODE), "/welcome", true],
      [() => actions.completeOnboarding("", NEW_PASSWORD), "/", true],
      [() => actions.logout(), "/login", false],
    ];
    for (const [i, [run, to, signedIn]] of steps.entries()) {
      await expect(run()).rejects.toThrow(new Error(`NEXT_REDIRECT:${to}`));
      expect(jar.has(SESSION_COOKIE), to).toBe(signedIn);
      expect(revalidatePath).toHaveBeenCalledTimes(i + 1);
      expect(revalidatePath).toHaveBeenLastCalledWith("/", "layout");
    }
  });
});
