import { apiRoute } from "@/lib/api/route";
import { toListSummary } from "@/lib/api/shape";
import type { ListsResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getLists } from "@/lib/queries";

export const dynamic = "force-dynamic";

/** The account's lists, newest first. */
export const GET = apiRoute("api.lists.read", async (request) => {
  const { user } = await requireApiSession(request);
  const lists = await getLists(user.id);

  return { lists: lists.map(toListSummary) } satisfies ListsResponse;
});
