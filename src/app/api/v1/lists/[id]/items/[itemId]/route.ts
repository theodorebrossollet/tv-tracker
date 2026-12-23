import { changedList, type ListItemContext } from "@/lib/api/lists";
import { apiRoute } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { removeFromList } from "@/lib/services/lists";

export const dynamic = "force-dynamic";

/** Takes a title off the list. The Library is untouched. */
export const DELETE = apiRoute("api.list.remove", async (request, context: ListItemContext) => {
  const { user } = await requireApiSession(request);
  const { id, itemId } = await context.params;

  return changedList(user.id, id, await removeFromList(user.id, id, itemId));
});
