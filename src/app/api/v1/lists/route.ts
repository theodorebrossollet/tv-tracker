import { changedList, readLists } from "@/lib/api/lists";
import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { createList } from "@/lib/services/lists";

export const dynamic = "force-dynamic";

export const GET = apiRoute("api.lists.read", async (request) => {
  const { user } = await requireApiSession(request);

  return readLists(user.id);
});

/** Makes an empty list, and answers with it. The service checks both fields. */
export const POST = apiRoute("api.list.create", async (request) => {
  const { user } = await requireApiSession(request);
  const { name, trackSeparately } = await readJson(request);

  const created = unwrap(
    await createList(user.id, name as string, trackSeparately as boolean),
  );
  return changedList(user.id, created.id, created);
});
