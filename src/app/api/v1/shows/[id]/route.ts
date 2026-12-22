import { apiRoute } from "@/lib/api/route";
import { toShow } from "@/lib/api/shape";
import { noSuchShow, showIdFrom, type ShowContext } from "@/lib/api/shows";
import type { ShowResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { describeError, logger } from "@/lib/logger";
import { getListsForTitle, getShowDetail } from "@/lib/queries";

export const dynamic = "force-dynamic";
/** A show nobody has opened yet is fetched whole from TMDB, as on the web. */
export const maxDuration = 60;

/**
 * The show page, with one season's episodes: `?season=`, or the season being
 * watched. Never all of them, because a daily soap has over 10,000, which is
 * more than a response may hold.
 */
export const GET = apiRoute("api.show.read", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);

  const [show, lists] = await Promise.all([
    getShowDetail(user.id, id),
    // Secondary, as on the web: a failure drops the button, not the page.
    getListsForTitle(user.id, "show", id).catch((error) => {
      logger.warn("lists.for_title_failed", describeError(error));
      return null;
    }),
  ]);
  if (!show) throw noSuchShow();

  const season = new URL(request.url).searchParams.get("season");
  return toShow(show, lists, season ?? undefined) satisfies ShowResponse;
});
