import { changedList, type ListItemContext } from "@/lib/api/lists";
import { apiRoute } from "@/lib/api/route";
import type { ListResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { setListItemWatched } from "@/lib/services/lists";

export const dynamic = "force-dynamic";

async function setTicked(
  request: Request,
  context: ListItemContext,
  ticked: boolean,
): Promise<ListResponse> {
  const { user } = await requireApiSession(request);
  const { id, itemId } = await context.params;

  return changedList(
    user.id,
    id,
    await setListItemWatched(user.id, id, itemId, ticked),
  );
}

/** Ticks a title off a "together" list. A personal list refuses. */
export const PUT = apiRoute("api.list.tick", (request, context: ListItemContext) =>
  setTicked(request, context, true),
);

export const DELETE = apiRoute("api.list.untick", (request, context: ListItemContext) =>
  setTicked(request, context, false),
);
