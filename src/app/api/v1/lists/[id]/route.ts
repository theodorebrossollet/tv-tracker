import {
  changedList,
  readList,
  readLists,
  type ListContext,
} from "@/lib/api/lists";
import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { revalidateShowViews } from "@/lib/revalidate";
import { deleteList, updateList } from "@/lib/services/lists";

export const dynamic = "force-dynamic";

export const GET = apiRoute("api.list.read", async (request, context: ListContext) => {
  const { user } = await requireApiSession(request);

  return readList(user.id, (await context.params).id);
});

/** Renames it and sets how it tracks watched. The service checks both fields. */
export const PUT = apiRoute("api.list.update", async (request, context: ListContext) => {
  const { user } = await requireApiSession(request);
  const { id } = await context.params;
  const { name, trackSeparately } = await readJson(request);

  const result = await updateList(user.id, id, {
    name: name as string,
    trackSeparately: trackSeparately as boolean,
  });
  return changedList(user.id, id, result);
});

/** Deletes it, and answers with the lists that are left. */
export const DELETE = apiRoute("api.list.delete", async (request, context: ListContext) => {
  const { user } = await requireApiSession(request);

  unwrap(await deleteList(user.id, (await context.params).id));
  revalidateShowViews();

  return readLists(user.id);
});
