import { changedMovie, movieIdFrom, type MovieContext } from "@/lib/api/movies";
import { apiRoute, readJson } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { rateMovie } from "@/lib/services/ratings";

export const dynamic = "force-dynamic";

/** Rates a watched movie. The service checks `rating`. */
export const PUT = apiRoute("api.movie.rate", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);
  const { rating } = await readJson(request);

  // Null clears a rating for the service; here that is what DELETE is for.
  const result = await rateMovie(user.id, id, (rating ?? undefined) as number);
  return changedMovie(user.id, id, result);
});

/** Clears its rating. */
export const DELETE = apiRoute("api.movie.unrate", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);

  return changedMovie(user.id, id, await rateMovie(user.id, id, null));
});
