import { apiRoute } from "@/lib/api/route";
import {
  toUpcomingMovie,
  toUpcomingSections,
  toWatchingShow,
} from "@/lib/api/shape";
import type { WatchingResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getShowBuckets, getUpcomingEpisodes } from "@/lib/queries";
import { getSettings } from "@/lib/shows";
import { getUpcomingMovies } from "@/lib/upcoming-movies";
import { splitHero } from "@/lib/watching";

export const dynamic = "force-dynamic";

/** The Watching screen, whole. The same reads as the web's home page. */
export const GET = apiRoute("api.watching.read", async (request) => {
  const { user } = await requireApiSession(request);

  const [{ watching }, upcoming, upcomingMovies] = await Promise.all([
    getShowBuckets(user.id),
    getUpcomingEpisodes(user.id, 90),
    getSettings(user.id).then((settings) =>
      getUpcomingMovies(user.id, settings.country),
    ),
  ]);

  const { hero, rest } = splitHero(watching);

  return {
    hero: hero && toWatchingShow(hero),
    continueWatching: rest.map(toWatchingShow),
    upcoming: toUpcomingSections(upcoming),
    upcomingMovies: upcomingMovies.map(toUpcomingMovie),
  } satisfies WatchingResponse;
});
