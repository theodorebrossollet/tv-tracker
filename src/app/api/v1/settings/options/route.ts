import { apiRoute, eitherOf } from "@/lib/api/route";
import { toService } from "@/lib/api/shape";
import type { SettingsOptionsResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getSettings } from "@/lib/shows";
import { getWatchProviderList, getWatchRegions } from "@/lib/tmdb";

export const dynamic = "force-dynamic";

/** What the country and streaming service pickers offer. */
export const GET = apiRoute("api.settings.options", async (request) => {
  const { user } = await requireApiSession(request);
  const { country } = await getSettings(user.id);

  const [countries, services] = await eitherOf(
    "settings.options_partial",
    getWatchRegions(),
    // The US until a country is picked, as on the web.
    getWatchProviderList(country ?? "US"),
  );

  return {
    countries: countries && countries.map(({ code, name }) => ({ code, name })),
    services: services && services.map(toService),
  } satisfies SettingsOptionsResponse;
});
