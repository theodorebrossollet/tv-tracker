import { apiRoute } from "@/lib/api/route";
import { readSettings } from "@/lib/api/settings";
import type { MeResponse } from "@/lib/api/types";
import { requireApiSession } from "@/lib/auth";
import { getProfileStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

/** The signed-in account: name, profile numbers and settings. */
export const GET = apiRoute("api.me.read", async (request) => {
  const { user } = await requireApiSession(request);

  const [stats, settings] = await Promise.all([
    getProfileStats(user.id),
    readSettings(user.id),
  ]);

  return {
    // Never null here: the gate refuses an account with no nickname.
    nickname: user.nickname ?? "",
    stats: {
      minutesWatched: stats.minutesWatched,
      episodesWatched: stats.episodesWatched,
      moviesWatched: stats.moviesWatched,
      showsFinished: stats.showsFinished,
      memberSince: stats.memberSince.toISOString(),
    },
    settings,
  } satisfies MeResponse;
});
