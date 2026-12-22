"use server";

import { revalidatePath } from "next/cache";

import { toActionResult, type ActionResult } from "@/lib/action-result";
import { requireOnboardedSession } from "@/lib/auth";
import * as ratings from "@/lib/services/ratings";

// Rating a watched movie or episode, from the web.
//
// The rules and the database work are in `lib/services/ratings.ts`, which the
// iPhone app's API will share. What stays here is what only the web needs: the
// session gate, which every action must start with because actions are POST-able
// directly and the service trusts the user id it is given; and the revalidation.
//
// A "use server" module may export only async functions, so the helper below
// stays unexported.

/** Same reasoning as `revalidateShowViews` in `app/actions.ts`. */
function revalidateRatingViews() {
  revalidatePath("/", "layout");
}

/** Sets or clears (null) the caller's rating of a movie they have watched. */
export async function rateMovie(
  movieId: string,
  rating: number | null,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await ratings.rateMovie(user.id, movieId, rating);
  if (result.ok) revalidateRatingViews();

  return toActionResult(result);
}

/** Sets or clears (null) the caller's rating of an episode they have watched. */
export async function rateEpisode(
  episodeId: string,
  rating: number | null,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await ratings.rateEpisode(user.id, episodeId, rating);
  if (result.ok) revalidateRatingViews();

  return toActionResult(result);
}
