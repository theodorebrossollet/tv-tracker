import { ApiError } from "@/lib/api/error";
import { apiRoute } from "@/lib/api/route";
import { toLibraryMovie, toLibraryShow } from "@/lib/api/shape";
import type {
  LibraryMoviesResponse,
  LibraryShowsResponse,
} from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { splitByRelease } from "@/lib/movie-status";
import { getMovieBuckets, getShowBuckets } from "@/lib/queries";
import { splitByAired } from "@/lib/watching";

export const dynamic = "force-dynamic";

/**
 * Half of the Library, `?type=shows` or `?type=movies`: its watchlist and its
 * archive together, since one query answers both.
 *
 * Not `typeFrom`, which reads anything unknown as shows. That suits a mangled
 * link in a browser; here it would answer a question nobody asked.
 */
export const GET = apiRoute("api.library.read", async (request) => {
  const { user } = await requireApiSession(request);
  const type = new URL(request.url).searchParams.get("type");

  if (type === "shows") {
    const buckets = await getShowBuckets(user.id);
    const { ready, notOutYet } = splitByAired(buckets.watchlist);

    return {
      type,
      watchlist: {
        ready: ready.map(toLibraryShow),
        notOutYet: notOutYet.map(toLibraryShow),
        paused: buckets.paused.map(toLibraryShow),
      },
      archive: {
        caughtUp: buckets.caughtUp.map(toLibraryShow),
        finished: buckets.finished.map(toLibraryShow),
        stopped: buckets.stopped.map(toLibraryShow),
      },
    } satisfies LibraryShowsResponse;
  }

  if (type === "movies") {
    const buckets = await getMovieBuckets(user.id);
    const { released, unreleased } = splitByRelease(buckets.watchlist);

    return {
      type,
      watchlist: {
        released: released.map(toLibraryMovie),
        notReleasedYet: unreleased.map(toLibraryMovie),
      },
      archive: {
        watched: buckets.watched.map(toLibraryMovie),
        notInterested: buckets.notInterested.map(toLibraryMovie),
      },
    } satisfies LibraryMoviesResponse;
  }

  throw new ApiError("invalid", "Choose shows or movies.");
});
