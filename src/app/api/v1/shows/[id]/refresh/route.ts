import { apiRoute } from "@/lib/api/route";
import { changedShow, showIdFrom, type ShowContext } from "@/lib/api/shows";
import { requireApiSession } from "@/lib/auth";
import { refreshShow } from "@/lib/services/library";

export const dynamic = "force-dynamic";
/** Every season is fetched again from TMDB. */
export const maxDuration = 60;

/** Checks TMDB for new episodes, unless that was done moments ago. */
export const POST = apiRoute("api.show.refresh", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);

  return changedShow(request, user.id, id, await refreshShow(user.id, id));
});
