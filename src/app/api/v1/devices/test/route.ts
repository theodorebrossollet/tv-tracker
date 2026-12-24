import { apiRoute, unwrap } from "@/lib/api/route";
import type { TestNotificationResponse } from "@/lib/api/types";
import { apnsConfig, createApnsSender } from "@/lib/apns";
import { requireApiSession } from "@/lib/auth";
import { sendTestNotification } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

/** Sends one notification to the account's own phones, now. */
export const POST = apiRoute("api.device.test", async (request) => {
  const { user } = await requireApiSession(request);
  const config = apnsConfig();
  const sender = config && createApnsSender(config);

  try {
    const { sent } = unwrap(await sendTestNotification(user.id, sender));
    return { sent } satisfies TestNotificationResponse;
  } finally {
    sender?.close();
  }
});
