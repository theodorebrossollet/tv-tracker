import "server-only";

import { toServiceFailure, type ServiceResult } from "@/lib/action-result";
import { ApiError, type ApiErrorCode } from "@/lib/api/error";
import type { ApiErrorBody } from "@/lib/api/types";
import { describeError, logger } from "@/lib/logger";

// What every `/api/v1` route handler shares: JSON out, one error shape, one log
// line, and never a cached response. See docs/technical-design-ios.md, section 2.

const STATUS: Record<ApiErrorCode, number> = {
  invalid: 400,
  // 401 means one thing to the app: this session is over. So a wrong password
  // is a 403 like any other refusal, or it would read as being signed out.
  signed_out: 401,
  onboarding: 403,
  not_allowed: 403,
  not_found: 404,
  limited: 429,
  unexpected: 500,
  upstream: 502,
  updating: 503,
};

/**
 * Every response is one account's data. Set here rather than in each handler,
 * because a forgotten one looks like nothing at all.
 */
const HEADERS = { "Cache-Control": "private, no-store" };

/**
 * Wraps a route handler. What it returns becomes the JSON body, and `null` an
 * empty 204; anything it throws becomes `{ error: { code, message } }` with the
 * code's status.
 *
 * `event` is the log line's name, `api.<area>.<verb>`. The line carries no url,
 * header or body: they hold ids, searches, passwords and tokens.
 */
export function apiRoute<Context = unknown>(
  event: `api.${string}.${string}`,
  handler: (request: Request, context: Context) => Promise<object | null>,
) {
  return async (request: Request, context: Context): Promise<Response> => {
    const startedAt = Date.now();
    const log = (status: number, code?: ApiErrorCode) =>
      logger.info(event, { status, code, durationMs: Date.now() - startedAt });

    try {
      const body = await handler(request, context);
      const status = body === null ? 204 : 200;

      log(status);
      return body === null
        ? new Response(null, { status, headers: HEADERS })
        : Response.json(body, { status, headers: HEADERS });
    } catch (error) {
      // An unexpected failure goes through the same translation as a write's,
      // which is what makes a late migration a 503 on reads too. It logs the
      // details, and the message it returns is safe to show.
      const { code, message } =
        error instanceof ApiError ? error : fromFailure(toServiceFailure(error));

      log(STATUS[code], code);
      const body: ApiErrorBody = { error: { code, message } };
      return Response.json(body, { status: STATUS[code], headers: HEADERS });
    }
  };
}

function fromFailure(failure: { code: ApiErrorCode; error: string }): ApiError {
  return new ApiError(failure.code, failure.error);
}

/** A service's data, or its refusal thrown as the matching response. */
export function unwrap<Data extends object>(
  result: ServiceResult<Data>,
): { ok: true } & Data {
  if (!result.ok) throw fromFailure(result);

  return result;
}

/**
 * Two parts of one response that can fail apart: a lost one is null, and logged
 * as `event`. Losing both throws, as a failed read does.
 */
export async function eitherOf<A, B>(
  event: string,
  first: Promise<A>,
  second: Promise<B>,
): Promise<[A | null, B | null]> {
  const [a, b] = await Promise.allSettled([first, second]);
  if (a.status === "rejected" && b.status === "rejected") throw a.reason;

  for (const part of [a, b]) {
    if (part.status === "rejected") logger.warn(event, describeError(part.reason));
  }

  return [
    a.status === "fulfilled" ? a.value : null,
    b.status === "fulfilled" ? b.value : null,
  ];
}

/** `?kind=`: one of the two, or undefined for both. */
export function kindFrom(params: URLSearchParams): "movie" | "show" | undefined {
  const kind = params.get("kind");
  if (kind === null || kind === "movie" || kind === "show") {
    return kind ?? undefined;
  }

  throw new ApiError("invalid", "Choose movies or shows.");
}

/**
 * The request's JSON body as an object with unknown fields. The services check
 * the fields; this only makes sure there is something to read them from.
 */
export async function readJson(
  request: Request,
): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError("invalid", "The request isn't valid.");
  }

  return body as Record<string, unknown>;
}
