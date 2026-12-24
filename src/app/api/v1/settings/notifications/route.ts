import {
  changedNotificationSettings,
  notificationSettings,
} from "@/lib/api/notifications";
import { apiRoute, readJson } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { changeNotificationPrefs } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

/** What the account wants to be notified about, and when. */
export const GET = apiRoute("api.notifications.read", async (request) => {
  const { user } = await requireApiSession(request);

  return notificationSettings(user.id);
});

/** Changes the fields sent. The service checks each. */
export const PUT = apiRoute("api.notifications.change", async (request) => {
  const { user } = await requireApiSession(request);

  return changedNotificationSettings(
    user.id,
    await changeNotificationPrefs(user.id, await readJson(request)),
  );
});
