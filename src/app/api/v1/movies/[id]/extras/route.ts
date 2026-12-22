import { movieIdFrom, type MovieContext } from "@/lib/api/movies";
import { apiRoute } from "@/lib/api/route";
import { toMovieDetails, toWatchOptions } from "@/lib/api/shape";
import type { MovieExtrasResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { whereToWatch } from "@/lib/availability";
import { describeError, logger } from "@/lib/logger";
import { getSettings } from "@/lib/shows";
import {
  getMovieExtras,
  getMovieWatchProviders,
  getWatchRegions,
} from "@/lib/tmdb";

export const dynamic = "force-dynamic";

/**
 * What comes live from TMDB: the details, and where to watch for one country
 * (`?country=`, or the account's). As on the web, either can fail alone.
 */
export const GET = apiRoute("api.movie.extras", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);
  const settings = await getSettings(user.id);

  const [details, offers] = await Promise.allSettled([
    getMovieExtras(id),
    Promise.all([getMovieWatchProviders(id), getWatchRegions()]),
  ]);

  if (details.status === "rejected" && offers.status === "rejected") {
    throw details.reason;
  }
  for (const part of [details, offers]) {
    if (part.status === "rejected") {
      logger.warn("movie.extras_partial", describeError(part.reason));
    }
  }

  const country = new URL(request.url).searchParams.get("country");

  return {
    details:
      details.status === "fulfilled" ? toMovieDetails(details.value) : null,
    watch:
      offers.status === "fulfilled"
        ? toWatchOptions(
            whereToWatch(...offers.value, settings, country ?? undefined),
          )
        : null,
  } satisfies MovieExtrasResponse;
});
