import { ApiError } from "@/lib/api/error";
import { apiRoute } from "@/lib/api/route";
import { toList } from "@/lib/api/shape";
import type { ListResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getListDetail } from "@/lib/queries";

export const dynamic = "force-dynamic";

interface ListContext {
  params: Promise<{ id: string }>;
}

/** One list, whole: `MAX_ITEMS_PER_LIST` bounds it. */
export const GET = apiRoute("api.list.read", async (request, context: ListContext) => {
  const { user } = await requireApiSession(request);
  const { id } = await context.params;

  // Someone else's list is null exactly like one that never existed.
  const list = await getListDetail(user.id, id);
  if (!list) throw new ApiError("not_found", "List not found.");

  return toList(list) satisfies ListResponse;
});
