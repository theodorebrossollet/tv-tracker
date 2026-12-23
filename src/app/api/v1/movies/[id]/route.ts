import { movieIdFrom, readMovie, type MovieContext } from "@/lib/api/movies";
import { apiRoute } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const GET = apiRoute("api.movie.read", async (request, context: MovieContext) => {
  const { user } = await requireApiSession(request);

  return readMovie(user.id, await movieIdFrom(context));
});
