import { changedMovie, movieIdFrom, type MovieContext } from "@/lib/api/movies";
import { apiRoute } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { watchMovieAgain } from "@/lib/services/rewatch";

export const dynamic = "force-dynamic";

/**
 * Keeps the last watch and its rating as a past one, and logs one for now.
 * Nothing about a second call is refused: it is another watch.
 */
export const POST = apiRoute("api.movie.watch_again", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);

  return changedMovie(user.id, id, await watchMovieAgain(user.id, id));
});
