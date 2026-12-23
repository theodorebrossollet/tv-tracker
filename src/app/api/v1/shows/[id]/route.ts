import { apiRoute } from "@/lib/api/route";
import { readShow, showIdFrom, type ShowContext } from "@/lib/api/shows";
import { requireApiSession } from "@/lib/auth";

export const dynamic = "force-dynamic";
/** A show nobody has opened yet is fetched whole from TMDB, as on the web. */
export const maxDuration = 60;

export const GET = apiRoute("api.show.read", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);

  return readShow(request, user.id, await showIdFrom(context));
});
