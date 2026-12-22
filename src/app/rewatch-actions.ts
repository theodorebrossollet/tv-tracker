"use server";

import { revalidatePath } from "next/cache";

import { toActionResult, type ActionResult } from "@/lib/action-result";
import { requireOnboardedSession } from "@/lib/auth";
import * as rewatch from "@/lib/services/rewatch";

// Watching a show or movie again, from the web.
//
// The rules and the database work are in `lib/services/rewatch.ts`, which the
// iPhone app's API will share. What stays here is what only the web needs: the
// session gate, which every action must start with because actions are POST-able
// directly and the service trusts the user id it is given; and the revalidation.
//
// A "use server" module may export only async functions, so the helper below
// stays unexported.

/** Same reasoning as `revalidateShowViews` in `app/actions.ts`. */
function revalidateRewatchViews() {
  revalidatePath("/", "layout");
}

/** Archives the caller's current run of a show and starts a new one. */
export async function startShowOver(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await rewatch.startShowOver(user.id, showId);
  if (result.ok) revalidateRewatchViews();

  return toActionResult(result);
}

/** Archives the caller's current watch of a movie and starts a new one. */
export async function watchMovieAgain(movieId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await rewatch.watchMovieAgain(user.id, movieId);
  if (result.ok) revalidateRewatchViews();

  return toActionResult(result);
}

/** Permanently deletes the caller's whole history of one show. */
export async function resetShowHistory(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await rewatch.resetShowHistory(user.id, showId);
  if (result.ok) revalidateRewatchViews();

  return toActionResult(result);
}

/** Permanently deletes the caller's whole history of one movie. */
export async function resetMovieHistory(movieId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await rewatch.resetMovieHistory(user.id, movieId);
  if (result.ok) revalidateRewatchViews();

  return toActionResult(result);
}
