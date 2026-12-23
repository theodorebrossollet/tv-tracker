import { apiRoute } from "@/lib/api/route";
import { changedShow, showIdFrom, type ShowContext } from "@/lib/api/shows";
import { requireApiSession } from "@/lib/auth";
import { startShowOver } from "@/lib/services/rewatch";

export const dynamic = "force-dynamic";

/**
 * Archives this time through the show and begins another. A second one straight
 * after is refused, because there is nothing watched to archive.
 */
export const POST = apiRoute("api.show.start_over", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);

  return changedShow(request, user.id, id, await startShowOver(user.id, id));
});
