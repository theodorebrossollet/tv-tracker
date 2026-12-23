import { changedMovie, movieIdFrom, type MovieContext } from "@/lib/api/movies";
import { apiRoute, readJson } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { removeMovie, setMovieStatus } from "@/lib/services/library";
import type { MovieStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Tracks the movie if it wasn't. The service checks `status`. */
export const PUT = apiRoute("api.movie.set_status", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);
  const { status } = await readJson(request);

  return changedMovie(
    user.id,
    id,
    await setMovieStatus(user.id, id, status as MovieStatus),
  );
});

/** Takes it out of the Library, with its date and rating. Past watches stay. */
export const DELETE = apiRoute("api.movie.untrack", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);
  const id = await movieIdFrom(context);

  return changedMovie(user.id, id, await removeMovie(user.id, id));
});
