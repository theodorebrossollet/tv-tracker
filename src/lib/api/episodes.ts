import "server-only";

import type { ServiceResult } from "@/lib/action-result";
import { ApiError } from "@/lib/api/error";
import { unwrap } from "@/lib/api/route";
import { toWatchingShow } from "@/lib/api/shape";
import type { EpisodeWatchedResponse } from "@/lib/api/types";
import { getEpisodeMark, getTrackedShow } from "@/lib/queries";
import { revalidateShowViews } from "@/lib/revalidate";

export interface EpisodeContext {
  params: Promise<{ id: string }>;
}

/**
 * What marking and unmarking share: the write, the web's cache, and the answer.
 * The answer is read back rather than assumed, so the app settles on what is
 * stored even when another device changed it meanwhile.
 */
export async function changeWatched(
  userId: string,
  { params }: EpisodeContext,
  write: (userId: string, episodeId: string) => Promise<ServiceResult>,
): Promise<EpisodeWatchedResponse> {
  const { id } = await params;
  unwrap(await write(userId, id));

  // Unmarking an episode nobody has heard of is a success to the service.
  const mark = await getEpisodeMark(userId, id);
  if (!mark) throw new ApiError("not_found", "Unknown episode.");

  revalidateShowViews();
  const show = await getTrackedShow(userId, mark.showId);

  return {
    episodeId: id,
    watched: mark.watched,
    showId: mark.showId,
    show: show && toWatchingShow(show),
  };
}
