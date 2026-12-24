import "server-only";

import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import { MAX_PROVIDERS } from "@/lib/alternate-countries";
import { prisma } from "@/lib/prisma";

// An account's preferences, and wiping its data: the one implementation behind
// the web's server actions (`app/actions.ts`) and, later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// Prisma call is scoped by `userId`. Refreshing the web's cache is the caller's
// job.

const BAD_COUNTRY = {
  ok: false,
  code: "invalid",
  error: "Country must be a two-letter code.",
} as const;

/** Turns new-episode notifications on or off. */
export async function updateNotificationPrefs(
  userId: string,
  enabled: boolean,
): Promise<ServiceResult> {
  if (typeof enabled !== "boolean") {
    return { ok: false, code: "invalid", error: "That change isn't available." };
  }

  try {
    await prisma.settings.upsert({
      where: { userId },
      create: { userId, notifyEnabled: enabled },
      update: { notifyEnabled: enabled },
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Sets the default country for streaming availability. "" clears it. */
export async function updateCountry(
  userId: string,
  country: string,
): Promise<ServiceResult> {
  if (typeof country !== "string") return BAD_COUNTRY;

  const value = country.trim().toUpperCase();

  if (value && !/^[A-Z]{2}$/.test(value)) return BAD_COUNTRY;

  try {
    await prisma.settings.upsert({
      where: { userId },
      create: { userId, country: value || null },
      update: { country: value || null },
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Sets the streaming services the user already subscribes to — used to flag
 * when a show is already on one of these in a country other than their own.
 * An empty array clears the whole list.
 */
export async function updateProviders(
  userId: string,
  ids: number[],
): Promise<ServiceResult> {
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_PROVIDERS ||
    ids.some((id) => !Number.isInteger(id) || id <= 0)
  ) {
    return { ok: false, code: "invalid", error: "Invalid provider selection." };
  }

  // Deduplicated: the picker can't produce repeats, but this is POST-able
  // directly, and a stored "8,8,8" would burn the cap on one service.
  const value = ids.length > 0 ? [...new Set(ids)].join(",") : null;

  try {
    await prisma.settings.upsert({
      where: { userId },
      create: { userId, providerIds: value },
      update: { providerIds: value },
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Wipes the user's tracking data and lists. The global Show/Episode cache is kept so
 * re-adding a show doesn't have to re-download everything from TMDB.
 */
export async function clearAllData(
  userId: string,
): Promise<ServiceResult> {
  try {
    // One transaction, children first: a failure partway through used to leave
    // watch history gone but the tracked shows still listed, which reads as
    // "everything I watched was forgotten" rather than as a failed wipe.
    // The `where` clauses are the only thing between "wipe my data" and "wipe
    // everyone's". In v1 these were bare deleteMany calls on tables that held
    // one user's rows; they are now shared.
    await prisma.$transaction([
      // Runs take their archived watches with them (cascade).
      prisma.showRun.deleteMany({ where: { userId } }),
      prisma.pastMovieWatch.deleteMany({ where: { userId } }),
      prisma.watchedEpisode.deleteMany({ where: { userId } }),
      prisma.trackedShow.deleteMany({ where: { userId } }),
      prisma.trackedMovie.deleteMany({ where: { userId } }),
      // Items go with their list (cascade); the titles themselves stay cached.
      prisma.list.deleteMany({ where: { userId } }),
      prisma.settings.deleteMany({ where: { userId } }),
      prisma.dismissedSuggestion.deleteMany({ where: { userId } }),
      // It names the titles that were announced. The phone itself stays
      // registered, as its session does: with the settings gone nothing is sent.
      prisma.notificationLog.deleteMany({ where: { userId } }),
    ]);
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
