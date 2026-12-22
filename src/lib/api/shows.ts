import "server-only";

import { ApiError } from "@/lib/api/error";
import { isTmdbShowId } from "@/lib/show-id";
import { ensureShowCached } from "@/lib/shows";

// What the three `/api/v1/shows/:id` reads share.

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
