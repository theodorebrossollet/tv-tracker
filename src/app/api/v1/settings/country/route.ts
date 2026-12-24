import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import { readSettings } from "@/lib/api/settings";
import { requireApiSession } from "@/lib/auth";
import { revalidateShowViews } from "@/lib/revalidate";
import { updateCountry } from "@/lib/services/settings";

export const dynamic = "force-dynamic";

/** Sets the country streaming is looked up in; "" clears it. */
export const PUT = apiRoute("api.settings.country", async (request) => {
  const { user } = await requireApiSession(request);
  const { country } = await readJson(request);
  unwrap(await updateCountry(user.id, country as string));
  revalidateShowViews();

  return readSettings(user.id);
});
