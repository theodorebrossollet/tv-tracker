import { changedList, type ListContext } from "@/lib/api/lists";
import { apiRoute, readJson } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import type { ListKind } from "@/lib/lists";
import { addToList } from "@/lib/services/lists";

export const dynamic = "force-dynamic";
/** Adding a show nobody has opened yet fetches it whole from TMDB. */
export const maxDuration = 60;

/** Puts a title on the list, or leaves it there. The service checks the fields. */
export const POST = apiRoute("api.list.add", async (request, context: ListContext) => {
  const { user } = await requireApiSession(request);
  const { id } = await context.params;
  const title = await readJson(request);

  return changedList(
    user.id,
    id,
    await addToList(user.id, id, title.kind as ListKind, title.id as string),
  );
});
