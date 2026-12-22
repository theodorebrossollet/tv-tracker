import { movieIdFrom, noSuchMovie, type MovieContext } from "@/lib/api/movies";
import { apiRoute } from "@/lib/api/route";
import { toMovie } from "@/lib/api/shape";
import type { MovieResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { describeError, logger } from "@/lib/logger";
import { getListsForTitle, getMovieDetail } from "@/lib/queries";

export const dynamic = "force-dynamic";

/** The movie page, without what comes live from TMDB: that is `extras`. */
export const GET = apiRoute("api.movie.read", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);

  const [movie, lists] = await Promise.all([
    getMovieDetail(user.id, id),
    // Secondary, as on the web: a failure drops the button, not the page.
    getListsForTitle(user.id, "movie", id).catch((error) => {
      logger.warn("lists.for_title_failed", describeError(error));
      return null;
    }),
  ]);
  if (!movie) throw noSuchMovie();

  return toMovie(movie, lists) satisfies MovieResponse;
});
