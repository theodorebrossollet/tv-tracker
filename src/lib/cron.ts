import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether a request to a cron route comes from Vercel, which sends
 * `Authorization: Bearer $CRON_SECRET` when the env var is set. Without this
 * check the route is a public endpoint anyone could hammer.
 */
export function isCronRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET;

  // No secret configured (e.g. local dev) — allow, but only outside production
  // so a misconfigured deployment fails closed rather than open.
  if (!secret) return process.env.NODE_ENV !== "production";

  // Digests compared in constant time: hashing first gives both sides the same
  // length, which `timingSafeEqual` requires, and costs nothing at this scale.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const given = request.headers.get("authorization") ?? "";

  return timingSafeEqual(digest(given), digest(`Bearer ${secret}`));
}
