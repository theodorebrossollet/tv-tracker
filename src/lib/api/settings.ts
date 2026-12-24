import "server-only";

import { parseProviderIds } from "@/lib/alternate-countries";
import type { SettingsResponse } from "@/lib/api/types";
import { getSettings } from "@/lib/shows";

/** An account's preferences, as its profile shows them. */
export async function readSettings(userId: string): Promise<SettingsResponse> {
  const settings = await getSettings(userId);

  return {
    notifyEnabled: settings.notifyEnabled,
    country: settings.country,
    providerIds: parseProviderIds(settings.providerIds),
  };
}
