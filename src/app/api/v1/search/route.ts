import { apiRoute, kindFrom, unwrap } from "@/lib/api/route";
import { toSearchResult } from "@/lib/api/shape";
import type { SearchResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { searchSuggestions } from "@/lib/services/search";

export const dynamic = "force-dynamic";

/**
 * Titles matching `?q=`, narrowed by `?kind=`. With `?list=`, each says whether
 * it is on that list already.
 */
export const GET = apiRoute("api.search.read", async (request) => {
  const { user } = await requireApiSession(request);
  const params = new URL(request.url).searchParams;
  const kind = kindFrom(params);

  const { results } = unwrap(
    await searchSuggestions(
      user.id,
      params.get("q") ?? "",
      params.get("list") ?? undefined,
      kind === "show" ? "tv" : kind,
    ),
  );

  return { results: results.map(toSearchResult) } satisfies SearchResponse;
});
