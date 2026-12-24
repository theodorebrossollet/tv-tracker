import { changedNotificationSettings } from "@/lib/api/notifications";
import { apiRoute, readJson, unwrap } from "@/lib/api/route";
import { requireApiSession } from "@/lib/auth";
import { registerDevice, removeDevice } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

/** Registers this phone for notifications, with its time zone. */
export const PUT = apiRoute("api.device.register", async (request) => {
  const session = await requireApiSession(request);
  const { token, environment, timeZone } = await readJson(request);

  return changedNotificationSettings(
    session.user.id,
    await registerDevice(session, { token, environment, timeZone }),
  );
});

/** Forgets this phone, which signing out does as well. */
export const DELETE = apiRoute("api.device.remove", async (request) => {
  unwrap(await removeDevice(await requireApiSession(request)));

  return null;
});
