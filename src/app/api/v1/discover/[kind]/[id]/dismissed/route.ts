import { apiRoute, unwrap } from "@/lib/api/route";
import type { DismissedResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { revalidateShowViews } from "@/lib/revalidate";
import { dismissSuggestion } from "@/lib/services/discover";

export const dynamic = "force-dynamic";

interface DismissedContext {
  params: Promise<{ kind: string; id: string }>;
}

/** Never suggests the title again. Its status is untouched. */
export const PUT = apiRoute("api.discover.dismiss", async (request, context: DismissedContext) => {
  const { user } = await requireApiSession(request);
  const { kind, id } = await context.params;
  unwrap(await dismissSuggestion(user.id, kind, id));
  revalidateShowViews();

  return { kind, id } as DismissedResponse;
});
