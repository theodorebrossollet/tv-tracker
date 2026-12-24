import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import { readSettings } from "@/lib/api/settings";
import { requireApiSession } from "@/lib/auth";
import { revalidateShowViews } from "@/lib/revalidate";
import { updateProviders } from "@/lib/services/settings";

export const dynamic = "force-dynamic";

/** Sets every streaming service the account has, in place of the last list. */
export const PUT = apiRoute("api.settings.services", async (request) => {
  const { user } = await requireApiSession(request);
  const { providerIds } = await readJson(request);
  unwrap(await updateProviders(user.id, providerIds as number[]));
  revalidateShowViews();

  return readSettings(user.id);
});
