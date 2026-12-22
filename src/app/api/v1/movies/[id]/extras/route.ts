import { movieIdFrom, type MovieContext } from "@/lib/api/movies";
import { apiRoute, eitherOf } from "@/lib/api/route";
import { toMovieDetails, toWatchOptions } from "@/lib/api/shape";
import type { MovieExtrasResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { whereToWatch } from "@/lib/availability";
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

  const [extras, offers] = await eitherOf(
    "movie.extras_partial",
    getMovieExtras(id),
    Promise.all([getMovieWatchProviders(id), getWatchRegions()]),
  );
  const country = new URL(request.url).searchParams.get("country");

  return {
    details: extras && toMovieDetails(extras),
    watch:
      offers &&
      toWatchOptions(whereToWatch(...offers, settings, country ?? undefined)),
  } satisfies MovieExtrasResponse;
});
