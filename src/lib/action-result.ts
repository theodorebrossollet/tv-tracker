import "server-only";

import { describeError, logger } from "@/lib/logger";
import { isSchemaMismatch, missingSchemaObject } from "@/lib/schema-error";
import { TmdbError } from "@/lib/tmdb";

// What every server action returns, and how an unexpected failure becomes
// something a person can read.
//
// Split out of `app/actions.ts` when the account half moved to its own file, so
// the two share one definition rather than one importing the other — an action
// module importing another action module would make every export of the second
// reachable through the first, which is a confusing thing for a "use server"
// boundary to be doing.
//
// Deliberately NOT a `"use server"` file: those may only export async
// functions, and this exports types and synchronous helpers. Importing it
// into an action module is fine — only that module's own exports become
// endpoints.

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/**
 * Why a service refused or failed, for a caller that can't read a sentence.
 * The iPhone app's API turns it into an HTTP status; the web shows `error`.
 *
 * - `invalid`: an argument is malformed
 * - `not_found`: the thing named isn't there, or isn't the caller's
 * - `not_allowed`: well-formed, but the current state rules it out
 * - `limited`: a cap or a cooldown
 * - `upstream`: TMDB failed, or Apple for a test notification
 * - `updating`: the database is behind the code
 * - `unexpected`: anything else
 */
export type ResultCode =
  | "invalid"
  | "not_found"
  | "not_allowed"
  | "limited"
  | "upstream"
  | "updating"
  | "unexpected";

export interface ServiceFailure {
  ok: false;
  code: ResultCode;
  /** A sentence safe to show the user. */
  error: string;
}

/** What a function in `lib/services` returns; `Data` is what a success adds. */
export type ServiceResult<Data extends object = object> =
  | ({ ok: true } & Data)
  | ServiceFailure;

/**
 * A service result as a server action returns it: the same answer without the
 * code, which nothing in the browser reads.
 */
export function toActionResult<Data extends object>(
  result: ServiceResult<Data>,
): ({ ok: true } & Data) | { ok: false; error: string } {
  return result.ok ? result : { ok: false, error: result.error };
}

/**
 * Prisma's "unique constraint failed". Two writers raced and the second one
 * lost — which, for a write whose whole point is "make this row exist", means
 * the work is done rather than failed.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

/** Turns an unexpected failure into a code and a message safe to show the user. */
export function toServiceFailure(error: unknown): ServiceFailure {
  if (error instanceof TmdbError) {
    // 429 is our own hourly allowance (`NewShowLimitError`, `NewMovieLimitError`)
    // or TMDB's rate limit. Either way the answer is to wait. A 404 is TMDB
    // working and having no such title, so trying again won't help.
    const code =
      error.status === 429
        ? "limited"
        : error.status === 404
          ? "not_found"
          : "upstream";
    return { ok: false, code, error: error.message };
  }

  // A deploy that landed before its migration. Split out from the generic
  // failure because the two need different things: the visitor needs to know
  // it is temporary and not their fault, and the operator needs to know which
  // migration is missing without reading a stack trace.
  if (isSchemaMismatch(error)) {
    logger.error("action.schema_mismatch", { missing: missingSchemaObject(error) });

    return {
      ok: false,
      code: "updating",
      error: "The app is being updated. Please try again in a minute.",
    };
  }

  logger.error("action.failed", describeError(error));
  return {
    ok: false,
    code: "unexpected",
    error: "Something went wrong. Please try again.",
  };
}

/**
 * The same without the code, for the few actions with no service behind them
 * because only the web has what they change: a cookie.
 */
export function toResult(error: unknown): ActionResult {
  return toActionResult(toServiceFailure(error));
}
