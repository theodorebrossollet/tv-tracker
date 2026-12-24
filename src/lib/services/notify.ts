import "server-only";

import { isUniqueConstraintError } from "@/lib/action-result";
import type { PushPayload } from "@/lib/api/types";
import type { PushSender } from "@/lib/apns";
import { describeError, logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { episodesPayload, moviePayload } from "@/lib/push";
import {
  getNewEpisodes,
  getNewMovies,
  getTrackedShow,
  newSince,
  type NewEpisode,
} from "@/lib/queries";
import { airDay } from "@/lib/upcoming-days";

// The daily notifications, run by `/api/cron/notify`. There is no session here:
// it starts from the accounts whose hour has come, and everything it reads for
// one is scoped by that account's id. See docs/technical-design-ios.md,
// section 3.

/** When a claim nobody finished may be taken over. */
const CLAIM_STALE_MS = 60 * 60 * 1000;

interface Device {
  id: string;
  token: string;
  environment: string;
}

/** An account's phones. One whose session has lapsed is signed out. */
export function liveDevices(userId: string, now: Date) {
  return prisma.deviceToken.findMany({
    where: { userId, session: { expiresAt: { gt: now } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, token: true, environment: true, createdAt: true },
  });
}

/** The calendar date and the hour in a time zone. Throws on an unknown one. */
export function localClock(
  timeZone: string,
  now: Date,
): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;

  return {
    date: `${read("year")}-${read("month")}-${read("day")}`,
    hour: Number(read("hour")),
  };
}

/** Sends to each phone, and forgets the ones the app is gone from. */
export async function deliver(
  devices: Device[],
  payload: PushPayload,
  sender: PushSender,
): Promise<number> {
  const accepted = await Promise.all(
    devices.map(async (device) => {
      const outcome = await sender.send(device, payload);
      if (outcome.status === "sent") return 1;

      if (outcome.status === "gone") {
        // By id: a phone that registered again just now has a new row.
        await prisma.deviceToken.deleteMany({ where: { id: device.id } });
        logger.info("notify.device_removed", { deviceId: device.id });
      } else {
        logger.warn("notify.send_failed", {
          deviceId: device.id,
          environment: device.environment,
          reason: outcome.reason,
        });
      }
      return 0;
    }),
  );

  return accepted.reduce<number>((total, one) => total + one, 0);
}

/**
 * Takes one announcement on, or says someone else has: the unique constraint
 * lets one run through. A failed one can be taken on again, and so can one left
 * pending by a run that died.
 *
 * Claimed before sending and marked after, so a crash in between repeats a
 * notification. Marking it first would lose it instead.
 */
async function claim(
  userId: string,
  kind: string,
  refKey: string,
  now: Date,
): Promise<boolean> {
  const claimed = { status: "pending", claimedAt: now };

  try {
    await prisma.notificationLog.create({
      data: { userId, kind, refKey, ...claimed },
    });
    return true;
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const { count } = await prisma.notificationLog.updateMany({
    where: {
      userId,
      kind,
      refKey,
      OR: [
        { status: "failed" },
        {
          status: "pending",
          claimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) },
        },
      ],
    },
    data: claimed,
  });
  return count === 1;
}

/** One notification: what it announces, and how to word what was claimed. */
interface Notice {
  kind: "show" | "movie";
  refKeys: string[];
  payload: (claimed: string[]) => Promise<PushPayload>;
}

const refKey = (kind: Notice["kind"], id: string, date: Date) =>
  `${kind}:${id}:${airDay(date)}`;

interface Account {
  userId: string;
  country: string | null;
  notifyEpisodes: boolean;
  notifyMovies: boolean;
  notifyPremieresOnly: boolean;
  notifyWatchlist: boolean;
}

async function noticesFor(
  account: Account,
  { now, since, today }: { now: Date; since: string; today: string },
): Promise<Notice[]> {
  const { userId } = account;
  const notices: Notice[] = [];

  if (account.notifyEpisodes) {
    const byShow = new Map<string, NewEpisode[]>();
    for (const episode of await getNewEpisodes(userId, {
      now,
      since,
      premieresOnly: account.notifyPremieresOnly,
      includeWatchlist: account.notifyWatchlist,
    })) {
      const episodes = byShow.get(episode.showId);
      if (episodes) episodes.push(episode);
      else byShow.set(episode.showId, [episode]);
    }

    for (const [showId, episodes] of byShow) {
      const keyOf = (episode: NewEpisode) =>
        refKey("show", showId, episode.airDate);

      notices.push({
        kind: "show",
        refKeys: [...new Set(episodes.map(keyOf))],
        async payload(claimed) {
          const show = await getTrackedShow(userId, showId);

          return episodesPayload(
            episodes.filter((episode) => claimed.includes(keyOf(episode))),
            {
              today,
              onlyOneLeft:
                show !== null && show.airedCount - show.watchedCount === 1,
            },
          );
        },
      });
    }
  }

  if (account.notifyMovies) {
    for (const movie of await getNewMovies(userId, account.country, {
      now,
      since,
    })) {
      notices.push({
        kind: "movie",
        refKeys: [refKey("movie", movie.movieId, movie.releaseDate)],
        payload: async () => moviePayload(movie, today),
      });
    }
  }

  return notices;
}

/**
 * Takes on the account's day, or says it is done. `lt` rather than "not today":
 * flying west makes it yesterday again, and that day has had its alerts.
 */
async function claimDay(userId: string, today: string): Promise<boolean> {
  const { count } = await prisma.settings.updateMany({
    where: {
      userId,
      notifyEnabled: true,
      OR: [{ notifiedOn: null }, { notifiedOn: { lt: today } }],
    },
    data: { notifiedOn: today },
  });

  return count === 1;
}

export interface NotifyRun {
  /** Accounts whose turn it was. */
  accounts: number;
  /** Notifications at least one phone took, and ones none did. */
  sent: number;
  failed: number;
  /** Accounts that couldn't be finished, for a reason of ours. */
  errors: number;
  deadlineHit: boolean;
}

/**
 * Sends what is new to every account whose hour has passed and whose day isn't
 * done. "Has passed", so a late or skipped run still sends.
 *
 * Past `deadline` it starts nothing more: an account not begun is still due an
 * hour later, and an announcement not claimed is still new tomorrow.
 */
export async function sendDueNotifications(
  sender: PushSender,
  { now, deadline }: { now: Date; deadline: number },
): Promise<NotifyRun> {
  const run: NotifyRun = {
    accounts: 0,
    sent: 0,
    failed: 0,
    errors: 0,
    deadlineHit: false,
  };
  const outOfTime = () => (run.deadlineHit ||= Date.now() > deadline);

  const accounts = await prisma.settings.findMany({
    where: {
      notifyEnabled: true,
      notifyTimeZone: { not: null },
      // With no phone, the day stays unclaimed for the one registered later.
      user: {
        deviceTokens: { some: { session: { expiresAt: { gt: now } } } },
      },
    },
    // Longest without alerts first, so a run cut short leaves out other people
    // each time.
    orderBy: [{ notifiedOn: "asc" }, { userId: "asc" }],
  });

  for (const account of accounts) {
    if (outOfTime()) break;
    const { userId } = account;

    try {
      const { date: today, hour } = localClock(account.notifyTimeZone!, now);
      if (hour < account.notifyHour || !(await claimDay(userId, today))) {
        continue;
      }
      run.accounts += 1;

      const devices = await liveDevices(userId, now);
      if (devices.length === 0) continue;

      const since = newSince(now, devices[0].createdAt);
      for (const notice of await noticesFor(account, { now, since, today })) {
        if (outOfTime()) break;

        const claimed: string[] = [];
        for (const key of notice.refKeys) {
          if (await claim(userId, notice.kind, key, now)) claimed.push(key);
        }
        if (claimed.length === 0) continue;

        const accepted = await deliver(
          devices,
          await notice.payload(claimed),
          sender,
        );
        await prisma.notificationLog.updateMany({
          where: { userId, kind: notice.kind, refKey: { in: claimed } },
          data: accepted
            ? { status: "sent", sentAt: new Date() }
            : { status: "failed" },
        });
        if (accepted) run.sent += 1;
        else run.failed += 1;
      }
    } catch (error) {
      // One account's trouble isn't the next one's.
      run.errors += 1;
      logger.error("notify.account_failed", describeError(error));
    }
  }

  return run;
}
