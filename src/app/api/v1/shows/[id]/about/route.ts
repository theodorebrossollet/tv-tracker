import { apiRoute } from "@/lib/api/route";
import { cachedShowIdFrom, type ShowContext } from "@/lib/api/shows";
import type { ShowAboutResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getSeasonNumbers } from "@/lib/queries";
import { getSeasonTrailers, getShowTrailer } from "@/lib/tmdb";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The show's trailers. TMDB failing is an error, as in `watch`. */
export const GET = apiRoute("api.show.about", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await cachedShowIdFrom(context, user.id);

  const [trailer, seasonTrailers] = await Promise.all([
    getShowTrailer(id),
    getSeasonNumbers(id).then((seasons) => getSeasonTrailers(id, seasons)),
  ]);

  return {
    trailers: [
      ...(trailer ? [{ ...trailer, seasonNumber: null }] : []),
      ...seasonTrailers,
    ].map(({ seasonNumber, name, key }) => ({
      seasonNumber,
      name,
      youtubeKey: key,
    })),
  } satisfies ShowAboutResponse;
});
