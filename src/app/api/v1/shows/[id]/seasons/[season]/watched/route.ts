import { apiRoute } from "@/lib/api/route";
import { changedShow, showIdFrom } from "@/lib/api/shows";
import type { ShowResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { setSeasonWatched } from "@/lib/services/library";

export const dynamic = "force-dynamic";

interface SeasonContext {
  params: Promise<{ id: string; season: string }>;
}

async function setWatched(
  request: Request,
  context: SeasonContext,
  watched: boolean,
): Promise<ShowResponse> {
  const { user } = await requireApiSession(request);
  const id = await showIdFrom(context);
  const { season } = await context.params;
  // `Number` alone would read "" as season 0. The service refuses NaN.
  const number = /^\d+$/.test(season) ? Number(season) : NaN;

  return changedShow(
    request,
    user.id,
    id,
    await setSeasonWatched(user.id, id, number, watched),
  );
}

/** Marks every episode of the season that is out. */
export const PUT = apiRoute("api.season.watch", (request, context: SeasonContext) =>
  setWatched(request, context, true),
);

/** Unmarks them, which loses their dates and ratings. */
export const DELETE = apiRoute("api.season.unwatch", (request, context: SeasonContext) =>
  setWatched(request, context, false),
);
