import { changeRating, type EpisodeContext } from "@/lib/api/episodes";
import { apiRoute, readJson } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Rates a watched episode. */
export const PUT = apiRoute("api.episode.rate", async (request, context: EpisodeContext) => {
  const { user } = await requireApiSession(request);
  const { rating } = await readJson(request);

  // Null clears a rating for the service; here that is what DELETE is for.
  return changeRating(request, user.id, context, rating ?? undefined);
});

/** Clears its rating. */
export const DELETE = apiRoute("api.episode.unrate", async (request, context: EpisodeContext) => {
  const { user } = await requireApiSession(request);

  return changeRating(request, user.id, context, null);
});
