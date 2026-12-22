/**
 * TMDB show ids are decimal integers, and everything downstream treats them as
 * opaque strings: they are interpolated into TMDB request paths, used as the
 * primary key of the `Show` cache, and passed to `revalidatePath`.
 *
 * Without a check at the edges, a value like `1399/season/1` or `1399?x=y`
 * points the server's TMDB request at a different endpoint than the caller
 * asked for, and the same string then keys a cache row and a revalidation path.
 * The origin can't be changed, so this isn't SSRF — but the id has to be an id.
 *
 * Deliberately kept free of `server-only` so both server actions and route
 * components can share it.
 */
export function isTmdbShowId(value: string): boolean {
  return /^\d+$/.test(value);
}

/**
 * TMDB movie ids are the same decimal integers, and carry the same risk when
 * interpolated into `/movie/${id}`. A separate name rather than reusing
 * `isTmdbShowId`, so a call site says which kind of id it holds.
 */
export function isTmdbMovieId(value: string): boolean {
  return /^\d+$/.test(value);
}

/**
 * Episode ids are opaque TMDB ids that only key a database lookup, so type and
 * length are all there is to check. The type matters: an object passed where
 * Prisma expects an id is read as a filter.
 */
export function isEpisodeId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64;
}

/**
 * A season's number: a whole number from 0, which TMDB uses for specials. Some
 * shows number seasons by year, so the cap leaves room for four digits.
 */
export function isSeasonNumber(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 9999;
}
