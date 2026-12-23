import "server-only";

import type { ServiceResult } from "@/lib/action-result";
import { ApiError } from "@/lib/api/error";
import { unwrap } from "@/lib/api/route";
import { toList, toListSummary } from "@/lib/api/shape";
import type { ListResponse, ListsResponse } from "@/lib/api/types";
import { getListDetail, getLists } from "@/lib/queries";
import { revalidateShowViews } from "@/lib/revalidate";

// What the `/api/v1/lists` handlers share. See `shows.ts` beside it.

export interface ListContext {
  params: Promise<{ id: string }>;
}

export interface ListItemContext {
  params: Promise<{ id: string; itemId: string }>;
}

/** The account's lists, newest first. */
export async function readLists(userId: string): Promise<ListsResponse> {
  return { lists: (await getLists(userId)).map(toListSummary) };
}

/** One list, whole: `MAX_ITEMS_PER_LIST` bounds it. */
export async function readList(
  userId: string,
  id: string,
): Promise<ListResponse> {
  // Someone else's list is null exactly like one that never existed.
  const list = await getListDetail(userId, id);
  if (!list) throw new ApiError("not_found", "List not found.");

  return toList(list);
}

/** What every write to a list ends with: the web's cache, and the list. */
export async function changedList(
  userId: string,
  id: string,
  result: ServiceResult,
): Promise<ListResponse> {
  unwrap(result);
  revalidateShowViews();

  return readList(userId, id);
}
