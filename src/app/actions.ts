"use server";

import { revalidatePath } from "next/cache";

import {
  toActionResult,
  type ActionResult,
  type ServiceResult,
} from "@/lib/action-result";
import { requireOnboardedSession } from "@/lib/auth";
import { revalidateShowViews } from "@/lib/revalidate";
import * as library from "@/lib/services/library";
import * as search from "@/lib/services/search";
import * as settings from "@/lib/services/settings";
import type { SearchFilter } from "@/lib/tmdb";
import type { MovieStatus } from "@/lib/types";

// The Library, search and settings, from the web. The other writes are in the
// `*-actions.ts` files beside this one, and the rules below govern them too.
//
// The rules of each write and the database work are in `lib/services`
// (`library.ts`, `search.ts`, `settings.ts`), which the iPhone app's API will
// share. What stays here is what only the web needs: the session gate and the
// revalidation.
//
// Every action starts with `requireOnboardedSession` and passes on the user id
// it returns. Server actions are reachable by direct POST, so the gate is the
// only thing standing in front of them, and the service trusts the id it is
// given.
//
// The gate never goes inside a `try`. `redirect` works by throwing, and
// `toResult` would swallow it into a generic error toast.
//
// What stops a malicious page from POSTing clearAllData on your behalf is not
// the session cookie — it is SameSite=Lax plus Next's own CSRF check on server
// actions, which compares the request's `Origin` to the `Host` (or
// `X-Forwarded-Host`) and rejects mismatches. That control is load-bearing and
// invisible, so two things follow:
//
//   - `experimental.serverActions.allowedOrigins` is the knob that widens it.
//     It is absent from next.config.ts today, which is the safe default —
//     same-origin only. Adding a domain there weakens exactly this protection.
//   - Route handlers get none of it, and none of the session gate either. The
//     cron route is safe because it checks its own bearer token; any future
//     route handler must bring its own auth. There is no longer a shared
//     password sitting in front of everything to catch what a route forgets.

/**
 * Refreshes the web's cache if the service changed something, and drops what
 * the browser never sees. A success that found nothing to do says so with
 * `changed: false`, and re-rendering the page for it would be wasted work.
 */
function finish(result: ServiceResult<{ changed?: boolean }>): ActionResult {
  if (!result.ok) return toActionResult(result);
  if (result.changed !== false) revalidateShowViews();

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export type SearchSuggestion = search.SearchSuggestion;

/** Backs the search overlay's as-you-type suggestions. */
export async function searchSuggestions(
  query: string,
  listId?: string,
  filter: SearchFilter = "all",
): Promise<{ results?: SearchSuggestion[]; error?: string }> {
  const { user } = await requireOnboardedSession();

  const result = await search.searchSuggestions(user.id, query, listId, filter);

  return result.ok ? { results: result.results } : { error: result.error };
}

// ---------------------------------------------------------------------------
// Tracking
// ---------------------------------------------------------------------------

/** Adds a show to the watchlist. */
export async function addToWatchlist(tmdbShowId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.addToWatchlist(user.id, tmdbShowId));
}

/** Removes a show from your lists. */
export async function removeShow(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.removeShow(user.id, showId));
}

/** Adds a movie to the watchlist. */
export async function addMovieToWatchlist(tmdbMovieId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.addMovieToWatchlist(user.id, tmdbMovieId));
}

/** Moves a movie to `status`, tracking it first if need be. */
export async function setMovieStatus(
  movieId: string,
  status: MovieStatus,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.setMovieStatus(user.id, movieId, status));
}

/** Removes a movie from your lists. */
export async function removeMovie(movieId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.removeMovie(user.id, movieId));
}

/** Set aside, meaning to come back to it. */
export async function pauseShow(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.pauseShow(user.id, showId));
}

/** Set aside for good. */
export async function stopShow(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.stopShow(user.id, showId));
}

/** Puts a paused or stopped show back on the watching list. */
export async function resumeShow(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.resumeShow(user.id, showId));
}

/** Re-syncs one show from TMDB, on demand. */
export async function refreshShow(showId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.refreshShow(user.id, showId));
}

// ---------------------------------------------------------------------------
// Watch progress
// ---------------------------------------------------------------------------

/** Marks an episode watched and promotes its show to "watching". */
export async function markEpisodeWatched(episodeId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.markEpisodeWatched(user.id, episodeId));
}

/** Unmarks an episode. */
export async function unmarkEpisodeWatched(episodeId: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await library.unmarkEpisodeWatched(user.id, episodeId));
}

/** Marks every aired episode of a season watched, or clears them all. */
export async function setSeasonWatched(
  showId: string,
  seasonNumber: number,
  watched: boolean,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(
    await library.setSeasonWatched(user.id, showId, seasonNumber, watched),
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Turns new-episode notifications on or off. */
export async function updateNotificationPrefs(
  enabled: boolean,
): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await settings.updateNotificationPrefs(user.id, enabled);
  if (result.ok) revalidatePath("/settings");

  return toActionResult(result);
}

/** Sets the default country for streaming availability. "" clears it. */
export async function updateCountry(country: string): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await settings.updateCountry(user.id, country);
  if (result.ok) revalidatePath("/settings");

  return finish(result);
}

/** Sets the streaming services the user already subscribes to. */
export async function updateProviders(ids: number[]): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await settings.updateProviders(user.id, ids);
  if (result.ok) revalidatePath("/settings");

  return finish(result);
}

/** Wipes the user's tracking data, lists and settings. */
export async function clearAllData(): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  return finish(await settings.clearAllData(user.id));
}
