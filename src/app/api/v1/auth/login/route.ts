import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import type { LoginResponse } from "@/lib/api/types";
import { loginWithPassword } from "@/lib/services/accounts";

export const dynamic = "force-dynamic";

/**
 * Signs the iPhone app in. No gate, because there is no session yet; what
 * bounds it is the same per-account throttle as the web's form, in the service.
 */
export const POST = apiRoute("api.auth.login", async (request) => {
  const { nickname, password } = await readJson(request);

  // Unknown types on purpose: the service checks them.
  const { token } = unwrap(
    await loginWithPassword(nickname as string, password as string, "ios"),
  );

  return { token } satisfies LoginResponse;
});
