import "server-only";

import type { ServiceResult } from "@/lib/action-result";
import { unwrap } from "@/lib/api/route";
import type { NotificationSettingsResponse } from "@/lib/api/types";
import { revalidateShowViews } from "@/lib/revalidate";
import { getNotificationPrefs } from "@/lib/services/notifications";

/** An account's notification settings, as every route here answers with them. */
export async function notificationSettings(
  userId: string,
): Promise<NotificationSettingsResponse> {
  const prefs = await getNotificationPrefs(userId);

  return {
    enabled: prefs.enabled,
    episodes: prefs.episodes,
    movies: prefs.movies,
    premieresOnly: prefs.premieresOnly,
    watchlist: prefs.watchlist,
    hour: prefs.hour,
    timeZone: prefs.timeZone,
  };
}

/** The same after a change. The web's Settings shows the master switch. */
export async function changedNotificationSettings(
  userId: string,
  result: ServiceResult,
): Promise<NotificationSettingsResponse> {
  unwrap(result);
  revalidateShowViews();

  return notificationSettings(userId);
}
