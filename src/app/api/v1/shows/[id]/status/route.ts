import { ApiError } from "@/lib/api/error";
import { apiRoute, readJson } from "@/lib/api/route";
import { changedShow, showIdFrom, type ShowContext } from "@/lib/api/shows";
import { requireApiSession } from "@/lib/auth";
import {
  addToWatchlist,
  pauseShow,
  removeShow,
  resumeShow,
  stopShow,
} from "@/lib/services/library";

export const dynamic = "force-dynamic";
/** Adding a show nobody has opened yet fetches it whole from TMDB. */
export const maxDuration = 60;

/** The write behind each status, which refuses the moves that don't exist. */
const WRITES = new Map<unknown, typeof pauseShow>([
  ["watchlist", addToWatchlist],
  ["watching", resumeShow],
  ["paused", pauseShow],
  ["stopped", stopShow],
]);

export const PUT = apiRoute("api.show.set_status", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);

  const write = WRITES.get((await readJson(request)).status);
  if (!write) throw new ApiError("invalid", "That status isn't available.");

  return changedShow(request, user.id, id, await write(user.id, id));
});

/** Takes it out of the Library. What was watched is kept. */
export const DELETE = apiRoute("api.show.untrack", async (request, context: ShowContext) => {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);

  return changedShow(request, user.id, id, await removeShow(user.id, id));
});
