import { apiRoute } from "@/lib/api/route";
import { toWatchOptions } from "@/lib/api/shape";
import { cachedShowIdFrom, type ShowContext } from "@/lib/api/shows";
import type { WatchOptionsResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { whereToWatch } from "@/lib/availability";
import { getSettings } from "@/lib/shows";
import { getWatchProviders, getWatchRegions } from "@/lib/tmdb";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Where to watch the show, for one country: `?country=`, or the account's.
 *
 * TMDB failing is an error here, where the web shows an empty tab: only this
 * section is lost, and the app can say so and offer to try again.
 */
export const GET = apiRoute("api.show.watch", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await cachedShowIdFrom(context, user.id);

  const [countries, regions, settings] = await Promise.all([
    getWatchProviders(id),
    getWatchRegions(),
    getSettings(user.id),
  ]);
  const country = new URL(request.url).searchParams.get("country");

  return toWatchOptions(
    whereToWatch(countries, regions, settings, country ?? undefined),
  ) satisfies WatchOptionsResponse;
});
