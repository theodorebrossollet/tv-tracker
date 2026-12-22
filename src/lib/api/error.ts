import type { ResultCode } from "@/lib/action-result";

// Its own file, importing no code, because `lib/auth.ts` throws it and nearly
// everything imports that.

/**
 * What an API error says went wrong. A service's codes, plus the two a gate
 * gives before any service runs.
 */
export type ApiErrorCode = ResultCode | "signed_out" | "onboarding";

/** Thrown inside an `/api/v1` handler to answer with an error. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    /** A sentence safe to show the user. */
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
