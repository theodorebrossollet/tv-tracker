import "server-only";

import {
  isUniqueConstraintError,
  toServiceFailure,
  type ServiceFailure,
  type ServiceResult,
} from "@/lib/action-result";
import type { PushSender } from "@/lib/apns";
import { prisma } from "@/lib/prisma";
import { TEST_PAYLOAD } from "@/lib/push";
import { deliver, liveDevices } from "@/lib/services/notify";

// The iPhone's notifications: what an account wants, which phones it has, and
// the test one. The daily run is `services/notify.ts`. The web has only the
// master switch, `updateNotificationPrefs` in `services/settings.ts`.
//
// **There is no gate here**, as in every service: `userId` and `sessionId` must
// come from `requireApiSession`. Everything else is checked.

const TEST_EVERY_MS = 60 * 1000;

const invalid = (error: string): ServiceFailure => ({
  ok: false,
  code: "invalid",
  error,
});

export interface NotificationPrefs {
  enabled: boolean;
  episodes: boolean;
  movies: boolean;
  premieresOnly: boolean;
  watchlist: boolean;
  hour: number;
  timeZone: string | null;
}

export async function getNotificationPrefs(
  userId: string,
): Promise<NotificationPrefs> {
  const row = await prisma.settings.findUnique({ where: { userId } });

  // The columns' own defaults, for an account with no row yet.
  return {
    enabled: row?.notifyEnabled ?? false,
    episodes: row?.notifyEpisodes ?? true,
    movies: row?.notifyMovies ?? true,
    premieresOnly: row?.notifyPremieresOnly ?? false,
    watchlist: row?.notifyWatchlist ?? false,
    hour: row?.notifyHour ?? 18,
    timeZone: row?.notifyTimeZone ?? null,
  };
}

/**
 * A place's name, which knows its clock changes. Newer versions of `Intl` take
 * an offset like "+01:00" as well, and that would be an hour out half the year.
 */
function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z][\w+/-]{0,63}$/.test(value)) {
    return false;
  }

  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const isBoolean = (value: unknown) => typeof value === "boolean";
const isHour = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23;

const FIELDS = {
  enabled: { column: "notifyEnabled", valid: isBoolean },
  episodes: { column: "notifyEpisodes", valid: isBoolean },
  movies: { column: "notifyMovies", valid: isBoolean },
  premieresOnly: { column: "notifyPremieresOnly", valid: isBoolean },
  watchlist: { column: "notifyWatchlist", valid: isBoolean },
  hour: { column: "notifyHour", valid: isHour },
  timeZone: { column: "notifyTimeZone", valid: isTimeZone },
} as const;

/** Changes the fields given and leaves the others alone. */
export async function changeNotificationPrefs(
  userId: string,
  changes: Record<string, unknown>,
): Promise<ServiceResult> {
  const data: Record<string, unknown> = {};

  for (const [field, { column, valid }] of Object.entries(FIELDS)) {
    const value = changes[field];
    if (value === undefined) continue;
    if (!valid(value)) return invalid("That change isn't available.");
    data[column] = value;
  }
  if (Object.keys(data).length === 0) {
    return invalid("There is nothing to change.");
  }

  try {
    await prisma.settings.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

interface Caller {
  sessionId: string;
  user: { id: string };
}

/**
 * Makes the caller's phone one to notify, and its time zone the account's. The
 * app asks at every launch: Apple can change the token at any time.
 *
 * A session is one install, so it has one token, and a token has one account:
 * the last to sign in on that phone.
 */
export async function registerDevice(
  { sessionId, user: { id: userId } }: Caller,
  device: { token: unknown; environment: unknown; timeZone: unknown },
): Promise<ServiceResult> {
  const { environment, timeZone } = device;
  // Hex, and nothing else: it becomes part of a path. Apple doesn't promise a
  // length.
  if (typeof device.token !== "string" || !/^[0-9a-f]{64,200}$/i.test(device.token)) {
    return invalid("That isn't a device token.");
  }
  if (environment !== "production" && environment !== "sandbox") {
    return invalid("The environment must be production or sandbox.");
  }
  if (!isTimeZone(timeZone)) return invalid("That isn't a time zone.");

  const token = device.token.toLowerCase();
  const now = new Date();

  try {
    // The same phone as before keeps its date, or whatever a failed run still
    // has to make up would count as older than the phone.
    const known = await prisma.deviceToken.findFirst({
      where: { userId, OR: [{ token }, { sessionId }] },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    });

    await prisma.$transaction([
      // Not scoped by account on purpose: this is what moves the token here.
      prisma.deviceToken.deleteMany({ where: { OR: [{ token }, { sessionId }] } }),
      prisma.deviceToken.create({
        data: {
          userId,
          sessionId,
          token,
          environment,
          createdAt: known?.createdAt ?? now,
          lastSeenAt: now,
        },
      }),
      prisma.settings.upsert({
        where: { userId },
        create: { userId, notifyTimeZone: timeZone },
        update: { notifyTimeZone: timeZone },
      }),
    ]);
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Stops notifying the caller's phone. Signing out does it too. */
export async function removeDevice({
  sessionId,
  user,
}: Caller): Promise<ServiceResult> {
  try {
    await prisma.deviceToken.deleteMany({
      where: { sessionId, userId: user.id },
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** One test a minute, counted in the database, which every instance shares. */
async function claimTest(userId: string, now: Date): Promise<boolean> {
  const test = { userId, kind: "test", refKey: "test" };
  const claimed = { status: "pending", claimedAt: now };

  try {
    await prisma.notificationLog.create({ data: { ...test, ...claimed } });
    return true;
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const { count } = await prisma.notificationLog.updateMany({
    where: {
      ...test,
      claimedAt: { lte: new Date(now.getTime() - TEST_EVERY_MS) },
    },
    data: claimed,
  });
  return count === 1;
}

/**
 * Sends one notification to the account's own phones. `sender` is null when
 * the server has no Apple key.
 */
export async function sendTestNotification(
  userId: string,
  sender: PushSender | null,
): Promise<ServiceResult<{ sent: number }>> {
  if (!sender) {
    return {
      ok: false,
      code: "not_allowed",
      error: "Notifications aren't set up on the server yet.",
    };
  }

  try {
    const now = new Date();
    const devices = await liveDevices(userId, now);
    if (devices.length === 0) {
      return {
        ok: false,
        code: "not_allowed",
        error: "No phone is registered for notifications.",
      };
    }
    if (!(await claimTest(userId, now))) {
      return {
        ok: false,
        code: "limited",
        error: "Wait a minute before sending another test.",
      };
    }

    const sent = await deliver(devices, TEST_PAYLOAD, sender);
    await prisma.notificationLog.updateMany({
      where: { userId, kind: "test" },
      data: sent
        ? { status: "sent", sentAt: new Date() }
        : { status: "failed" },
    });

    return sent
      ? { ok: true, sent }
      : {
          ok: false,
          code: "upstream",
          error: "Apple didn't accept the notification.",
        };
  } catch (error) {
    return toServiceFailure(error);
  }
}
