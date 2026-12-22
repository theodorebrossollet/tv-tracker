import "server-only";

import { revalidatePath } from "next/cache";

/**
 * Refreshes every route that can show a show's tracked state or progress.
 *
 * One layout-level call rather than four path-level ones. Note this is wider
 * than what it replaced — it invalidates everything under the root layout, not
 * three fixed paths plus one show — which is fine here only because every route
 * in the app is `force-dynamic` and re-renders on request anyway. What these
 * calls actually buy is purging the *client* router cache, which is what would
 * otherwise show a stale count after navigating back.
 *
 * The narrow version was also easy to get wrong: each new route that displays
 * progress had to remember to add itself here, and a missing line looks like
 * nothing at all.
 *
 * The settings actions used to reach for `revalidatePath("/show", "layout")`
 * instead, which is not a narrower version of this — it is very likely nothing
 * at all. `type: "layout"` names the `layout.tsx` *at that segment*, and there
 * is no `app/show/layout.tsx`; the route is `/show/[id]`, and Next's own
 * documentation says a path with a dynamic segment has to be spelled out as the
 * pattern. A call that matches no layout fails silently, and the symptom is
 * three navigations away: change your country, go back to a show page you have
 * already opened, and read last country's availability out of the client router
 * cache. Use this instead — it is the one form documented to cover everything
 * beneath the root layout, which includes every show page.
 */
export function revalidateShowViews() {
  revalidatePath("/", "layout");
}
