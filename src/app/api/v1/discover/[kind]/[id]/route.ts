import { apiRoute, unwrap } from "@/lib/api/route";
import { toCardDetails } from "@/lib/api/shape";
import type { CardDetailsResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { loadCardDetails } from "@/lib/services/discover";

export const dynamic = "force-dynamic";

interface CardContext {
  params: Promise<{ kind: string; id: string }>;
}

/** What a Discover card shows when it is opened. */
export const GET = apiRoute("api.discover.card", async (request, context: CardContext) => {
  const { user } = await requireApiSession(request);
  const { kind, id } = await context.params;
  const { details } = unwrap(await loadCardDetails(user.id, kind, id));

  return toCardDetails(details) satisfies CardDetailsResponse;
});
