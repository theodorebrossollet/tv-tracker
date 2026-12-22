"use server";

import { revalidatePath } from "next/cache";

import { toActionResult, type ActionResult } from "@/lib/action-result";
import { requireOnboardedSession } from "@/lib/auth";
import type { CardDetails } from "@/lib/discover-types";
import * as discover from "@/lib/services/discover";

// Discover, from the web.
//
// The rules, the database work and the TMDB lookups are in
// `lib/services/discover.ts`, which the iPhone app's API will share. What stays
// here is what only the web needs: the session gate, which every action must
// start with because actions are POST-able directly and the service trusts the
// user id it is given; and the revalidation.
//
// A "use server" module may export only async functions, so the helper below
// stays unexported.

/** Same reasoning as `revalidateShowViews` in `app/actions.ts`. */
function revalidateDiscoverViews() {
  revalidatePath("/", "layout");
}

/** "Never suggest this again", for the caller. */
export async function dismissSuggestion(
  kind: string,
  tmdbId: string,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await discover.dismissSuggestion(user.id, kind, tmdbId);
  if (result.ok) revalidateDiscoverViews();

  return toActionResult(result);
}

/** Brings every hidden suggestion back, for the caller only. */
export async function resetDismissedSuggestions(): Promise<
  ActionResult & { count?: number }
> {
  const { user } = await requireOnboardedSession();

  const result = await discover.resetDismissedSuggestions(user.id);
  if (result.ok) revalidateDiscoverViews();

  return toActionResult(result);
}

/** The lazily loaded detail on a card. Changes nothing, so no revalidation. */
export async function loadCardDetails(
  kind: string,
  id: string,
): Promise<ActionResult & { details?: CardDetails }> {
  const { user } = await requireOnboardedSession();

  return toActionResult(await discover.loadCardDetails(user.id, kind, id));
}
