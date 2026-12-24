import { apnsConfig, createApnsSender } from "@/lib/apns";
import { isCronRequest } from "@/lib/cron";
import { describeError, logger } from "@/lib/logger";
import { sendDueNotifications } from "@/lib/services/notify";

// Sends the iPhone app's daily notifications. Meant to be called every hour,
// since each account picks its own; calling it more or less often is harmless.
// Nothing calls it yet: see "Scheduling" in docs/technical-design-ios.md.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** When to stop starting things, leaving room for a slow send to time out. */
const DEADLINE_MS = 40_000;

export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    logger.warn("cron.notify.unauthorized");
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();

  // Before anything is claimed, so that a missing or broken key uses up nobody's
  // day.
  let config;
  try {
    config = apnsConfig();
  } catch (error) {
    logger.error("cron.notify.bad_key", describeError(error));
    return Response.json({ error: "Misconfigured" }, { status: 500 });
  }
  if (!config) {
    logger.info("cron.notify.not_configured");
    return Response.json({ configured: false });
  }

  const sender = createApnsSender(config);
  try {
    const run = await sendDueNotifications(sender, {
      now: new Date(startedAt),
      deadline: startedAt + DEADLINE_MS,
    });

    const log =
      run.failed || run.errors || run.deadlineHit ? logger.warn : logger.info;
    log("cron.notify.completed", {
      ...run,
      durationMs: Date.now() - startedAt,
    });

    return Response.json({ configured: true, ...run });
  } finally {
    sender.close();
  }
}
