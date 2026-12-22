"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { toActionResult, type ActionResult } from "@/lib/action-result";
import { requireOnboardedSession } from "@/lib/auth";
import type { ListKind } from "@/lib/lists";
import * as lists from "@/lib/services/lists";

// Personal lists, from the web.
//
// The rules and the database work are in `lib/services/lists.ts`, which the
// iPhone app's API will share. What stays here is what only the web needs: the
// session gate, which every action must start with because actions are POST-able
// directly and the service trusts the user id it is given; the revalidation;
// and the redirect after a delete.
//
// A "use server" module may export only async functions, so the helper below
// stays unexported.

/** Same reasoning as `revalidateShowViews` in `app/actions.ts`. */
function revalidateListViews() {
  revalidatePath("/", "layout");
}

/** Makes a new empty list and returns its id. */
export async function createList(
  name: string,
  trackSeparately: boolean,
): Promise<ActionResult & { id?: string }> {
  const { user } = await requireOnboardedSession();

  const result = await lists.createList(user.id, name, trackSeparately);
  if (result.ok) revalidateListViews();

  return toActionResult(result);
}

/** Renames a list and/or switches how it tracks watched. */
export async function updateList(
  listId: string,
  changes: { name: string; trackSeparately: boolean },
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await lists.updateList(user.id, listId, changes);
  if (result.ok) revalidateListViews();

  return toActionResult(result);
}

/** Deletes a list. Success redirects to `/lists`; only failures return. */
export async function deleteList(listId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await lists.deleteList(user.id, listId);
  if (!result.ok) return toActionResult(result);

  revalidateListViews();
  // The action's response re-renders the CURRENT route, which is now the page
  // of a list that no longer exists — a visible not-found before a client-side
  // push could land. Redirecting from the action replaces that render. It
  // throws, so a success never returns.
  redirect("/lists");
}

/** Puts a movie or show on one of the caller's lists. */
export async function addToList(
  listId: string,
  kind: ListKind,
  titleId: string,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await lists.addToList(user.id, listId, kind, titleId);
  if (result.ok) revalidateListViews();

  return toActionResult(result);
}

/** Takes one item off a list. The title itself and the Library are untouched. */
export async function removeFromList(
  listId: string,
  itemId: string,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await lists.removeFromList(user.id, listId, itemId);
  if (result.ok) revalidateListViews();

  return toActionResult(result);
}

/** Ticks or unticks an item on a list that tracks watched separately. */
export async function setListItemWatched(
  listId: string,
  itemId: string,
  watched: boolean,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await lists.setListItemWatched(user.id, listId, itemId, watched);
  if (result.ok) revalidateListViews();

  return toActionResult(result);
}
