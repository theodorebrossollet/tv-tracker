import "server-only";

import {
  isUniqueConstraintError,
  toServiceFailure,
  type ServiceResult,
} from "@/lib/action-result";
import {
  isListKind,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS,
  validateListName,
  type ListKind,
} from "@/lib/lists";
import { ensureMovieCached } from "@/lib/movies";
import { prisma } from "@/lib/prisma";
import { isTmdbMovieId, isTmdbShowId } from "@/lib/show-id";
import { ensureShowCached } from "@/lib/shows";

// Personal lists: creating, renaming and deleting them, and what goes on them.
// The one implementation behind the web's server actions
// (`app/list-actions.ts`) and, later, the iPhone app's API.
//
// **There is no gate here.** `userId` is trusted, so it must come from a
// session gate, never from a request. Everything else is raw input: every
// argument is checked at runtime, whatever its TypeScript type says, and every
// Prisma call is scoped by `userId`, directly or through a list already checked
// to be the user's. Refreshing the web's cache is the caller's job.
//
// A list is private: there is no read path for another account's list, so a
// list id that isn't yours is reported exactly like one that doesn't exist.

const NOT_FOUND = {
  ok: false,
  code: "not_found",
  error: "List not found.",
} as const;

/** The same words for an id that can't be one, so the web says one thing. */
const BAD_ID = { ...NOT_FOUND, code: "invalid" } as const;

const BAD_CHANGE = {
  ok: false,
  code: "invalid",
  error: "That change isn't available.",
} as const;

/** A list id is an opaque cuid: all that can be checked is that it's a string. */
function isListId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

/** Makes a new empty list and returns its id. */
export async function createList(
  userId: string,
  name: string,
  trackSeparately: boolean,
): Promise<ServiceResult<{ id: string }>> {
  const checked = validateListName(name);
  if (!checked.ok) {
    return { ok: false, code: "invalid", error: checked.error };
  }

  if (typeof trackSeparately !== "boolean") return BAD_CHANGE;

  let id: string;
  try {
    // Count-then-create can overshoot MAX_LISTS under a race; accepted for the
    // same reason as the show/movie hourly allowances (a soft cap, not a
    // security boundary).
    const owned = await prisma.list.count({ where: { userId } });
    if (owned >= MAX_LISTS) {
      return {
        ok: false,
        code: "limited",
        error: `You've reached the limit of ${MAX_LISTS} lists.`,
      };
    }

    const created = await prisma.list.create({
      data: { userId, name: checked.name, trackSeparately },
      select: { id: true },
    });
    id = created.id;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true, id };
}

/**
 * Renames a list and/or switches how it tracks watched.
 *
 * Flipping `trackSeparately` only changes which source is read; it never
 * touches an item's `watchedAt`, so switching off and back on loses nothing.
 */
export async function updateList(
  userId: string,
  listId: string,
  changes: { name: string; trackSeparately: boolean },
): Promise<ServiceResult> {
  if (!isListId(listId)) return BAD_ID;
  if (typeof changes !== "object" || changes === null) return BAD_CHANGE;

  const checked = validateListName(changes.name);
  if (!checked.ok) {
    return { ok: false, code: "invalid", error: checked.error };
  }

  if (typeof changes.trackSeparately !== "boolean") return BAD_CHANGE;

  try {
    // `userId` in the filter is what keeps this from editing someone else's
    // list; a zero count covers both "not yours" and "doesn't exist".
    const { count } = await prisma.list.updateMany({
      where: { id: listId, userId },
      data: { name: checked.name, trackSeparately: changes.trackSeparately },
    });
    if (count === 0) return NOT_FOUND;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Deletes a list and, by cascade, its items. The movies and shows themselves
 * and the account's Library tracking are untouched.
 */
export async function deleteList(
  userId: string,
  listId: string,
): Promise<ServiceResult> {
  if (!isListId(listId)) return BAD_ID;

  try {
    const { count } = await prisma.list.deleteMany({
      where: { id: listId, userId },
    });
    if (count === 0) return NOT_FOUND;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/**
 * Puts a movie or show on a list, caching it first if nothing holds it yet.
 *
 * Never creates or changes Library tracking: a list is a separate thing from
 * the watchlist. The id reaches a TMDB request path, so it is validated for the
 * given kind before anything else runs.
 */
export async function addToList(
  userId: string,
  listId: string,
  kind: ListKind,
  titleId: string,
): Promise<ServiceResult> {
  if (!isListId(listId)) return BAD_ID;
  if (!isListKind(kind)) return BAD_CHANGE;
  // The regexes coerce, so a number would pass them; insist on a string first.
  if (
    typeof titleId !== "string" ||
    (kind === "movie" ? !isTmdbMovieId(titleId) : !isTmdbShowId(titleId))
  ) {
    return { ok: false, code: "invalid", error: "Missing title id." };
  }

  try {
    const list = await prisma.list.findFirst({
      where: { id: listId, userId },
      select: { id: true },
    });
    if (!list) return NOT_FOUND;

    const size = await prisma.listItem.count({ where: { listId: list.id } });
    if (size >= MAX_ITEMS_PER_LIST) {
      return {
        ok: false,
        code: "limited",
        error: `A list can hold up to ${MAX_ITEMS_PER_LIST} titles.`,
      };
    }

    const known =
      kind === "movie"
        ? await ensureMovieCached(titleId, userId)
        : await ensureShowCached(titleId, userId);
    if (!known) {
      return {
        ok: false,
        code: "not_found",
        error: "Couldn't find that title.",
      };
    }

    // Only a collision on THIS insert means the title is already on the list.
    // A P2002 from the caching above (two requests syncing the same new show)
    // is a real failure: nothing was added, so it goes through
    // `toServiceFailure`.
    try {
      await prisma.listItem.create({
        data: {
          listId: list.id,
          ...(kind === "movie" ? { movieId: titleId } : { showId: titleId }),
        },
      });
    } catch (error) {
      // A double-click can lose the race to the unique constraint; the title
      // is on the list either way. (The size check above is likewise racy and
      // accepted: it is a soft cap.)
      if (!isUniqueConstraintError(error)) throw error;
    }
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Takes one item off a list. The title itself and the Library are untouched. */
export async function removeFromList(
  userId: string,
  listId: string,
  itemId: string,
): Promise<ServiceResult> {
  if (!isListId(listId) || !isListId(itemId)) return BAD_ID;

  try {
    // The owner is checked through the list, so another account's ids match
    // nothing.
    const { count } = await prisma.listItem.deleteMany({
      where: { id: itemId, listId, list: { userId } },
    });
    if (count === 0) return NOT_FOUND;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/** Ticks or unticks an item on a list that tracks watched separately. */
export async function setListItemWatched(
  userId: string,
  listId: string,
  itemId: string,
  watched: boolean,
): Promise<ServiceResult> {
  if (!isListId(listId) || !isListId(itemId)) return BAD_ID;
  if (typeof watched !== "boolean") return BAD_CHANGE;

  try {
    const list = await prisma.list.findFirst({
      where: { id: listId, userId },
      select: { trackSeparately: true },
    });
    if (!list) return NOT_FOUND;
    if (!list.trackSeparately) {
      return {
        ok: false,
        code: "not_allowed",
        error: "That list doesn't track watched separately.",
      };
    }

    const { count } = await prisma.listItem.updateMany({
      where: { id: itemId, listId },
      data: { watchedAt: watched ? new Date() : null },
    });
    if (count === 0) return NOT_FOUND;
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
