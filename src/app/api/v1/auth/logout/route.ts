import { apiRoute, unwrap } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { signOut } from "@/lib/services/accounts";

export const dynamic = "force-dynamic";

/** Ends the session whose token made the request, and no other. */
export const POST = apiRoute("api.auth.logout", async (request) => {
  unwrap(await signOut(await requireApiSession(request)));

  return null;
});
