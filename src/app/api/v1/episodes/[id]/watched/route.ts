import { changeWatched, type EpisodeContext } from "@/lib/api/episodes";
import { apiRoute } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import {
  markEpisodeWatched,
  unmarkEpisodeWatched,
} from "@/lib/services/library";

export const dynamic = "force-dynamic";

/** Marks an episode watched. Doing it twice changes nothing the second time. */
export const PUT = apiRoute(
  "api.episode.watch",
  async (request, context: EpisodeContext) => {
    const { user } = await requireApiSession(request);

    return changeWatched(user.id, context, markEpisodeWatched);
  },
);

/** Unmarks it. */
export const DELETE = apiRoute(
  "api.episode.unwatch",
  async (request, context: EpisodeContext) => {
    const { user } = await requireApiSession(request);

    return changeWatched(user.id, context, unmarkEpisodeWatched);
  },
);
