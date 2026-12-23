import "server-only";

import type { ServiceResult } from "@/lib/action-result";
import { ApiError } from "@/lib/api/error";
import { unwrap } from "@/lib/api/route";
import { toShow } from "@/lib/api/shape";
import type { ShowResponse } from "@/lib/api/types";
import { describeError, logger } from "@/lib/logger";
import { getListsForTitle, getShowDetail } from "@/lib/queries";
import { revalidateShowViews } from "@/lib/revalidate";
import { isTmdbShowId } from "@/lib/show-id";
import { ensureShowCached } from "@/lib/shows";

// What the `/api/v1/shows/:id` handlers share.

export interface ShowContext {
  params: Promise<{ id: string }>;
}

export const noSuchShow = () =>
  new ApiError("not_found", "We couldn't find that show.");

/**
 * The id from the path. It goes into TMDB's request path and the `Show` cache
 * key, so anything that isn't an id is refused before either.
 */
export async function showIdFrom({ params }: ShowContext): Promise<string> {
  const { id } = await params;
  if (!isTmdbShowId(id)) throw noSuchShow();

  return id;
}

/**
 * The same, for a show that exists. Going through the cache is what puts these
 * TMDB calls behind the hourly allowance of new shows, as on the web.
 */
export async function cachedShowIdFrom(
  context: ShowContext,
  userId: string,
): Promise<string> {
  const id = await showIdFrom(context);
  if (!(await ensureShowCached(id, userId))) throw noSuchShow();

  return id;
}

/**
 * The show page, with one season's episodes: `?season=`, or the season being
 * watched. Never all of them, because a daily soap has over 10,000, which is
 * more than a response may hold.
 */
export async function readShow(
  request: Request,
  userId: string,
  id: string,
): Promise<ShowResponse> {
  const [show, lists] = await Promise.all([
    getShowDetail(userId, id),
    // Secondary, as on the web: a failure drops the button, not the page.
    getListsForTitle(userId, "show", id).catch((error) => {
      logger.warn("lists.for_title_failed", describeError(error));
      return null;
    }),
  ]);
  if (!show) throw noSuchShow();

  const season = new URL(request.url).searchParams.get("season");
  return toShow(show, lists, season ?? undefined);
}

/**
 * What every write made from the show page ends with: the web's cache, and the
 * page as it now is. One change moves counts, averages, what is next and which
 * statuses are on offer, so the answer is the whole page rather than a part.
 */
export async function changedShow(
  request: Request,
  userId: string,
  id: string,
  result: ServiceResult<{ changed?: boolean }>,
): Promise<ShowResponse> {
  if (unwrap(result).changed !== false) revalidateShowViews();

  return readShow(request, userId, id);
}
