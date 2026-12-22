import { apiRoute, kindFrom } from "@/lib/api/route";
import { toDeckCard } from "@/lib/api/shape";
import type { DiscoverResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getDeck, MIN_SEEDS, parseDeckFilters } from "@/lib/discover";
import { getSettings } from "@/lib/shows";

export const dynamic = "force-dynamic";

/**
 * The swipe deck: `?kind=`, `?short=1` for movies under two hours, and
 * `?shuffle=<n>` for the nth fresh pick of the day. The same cards as the web.
 */
export const GET = apiRoute("api.discover.read", async (request) => {
  const { user } = await requireApiSession(request);
  const params = new URL(request.url).searchParams;
  kindFrom(params);

  const { country } = await getSettings(user.id);
  const deck = await getDeck(
    user.id,
    parseDeckFilters(Object.fromEntries(params)),
    { country },
  );

  return {
    cards: deck.cards.map(toDeckCard),
    needsRatings: deck.seedCount < MIN_SEEDS,
    recommendationsUnavailable: deck.recommendationsUnavailable,
  } satisfies DiscoverResponse;
});
