"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  toActionResult,
  toResult,
  type ActionResult,
} from "@/lib/action-result";
import {
  clearSessionCookie,
  destroySession,
  requireOnboardedSession,
  requireSession,
  setSessionCookie,
} from "@/lib/auth";
import * as accounts from "@/lib/services/accounts";

// Signing in, signing out, finishing an account, changing a password, from the
// web.
//
// The rules and the database work are in `lib/services/accounts.ts`, which the
// iPhone app's API will share. What stays here is what only the web needs: the
// session gate, the session cookie, the revalidation and the redirects.
//
// **Every rule in `app/actions.ts`'s header applies here too**, and they are
// the load-bearing ones: actions are POST-able directly, so the gate is the
// only thing in front of them, and Next's same-origin check on server actions
// is what stops another site posting on a visitor's behalf. Read it before
// adding anything here.
//
// These are the only actions that may run without a *completed* account, which
// is why `completeOnboarding`, which must stay reachable mid-onboarding, uses
// `requireSession` rather than `requireOnboardedSession`, and `logout` uses no
// gate at all.
//
// A sign-in's result carries the session's token. It goes into the httpOnly
// cookie and nowhere else: never return that result to the browser.

/**
 * Signing in or out changes what the layout should show, and the layout is
 * cached per path, so it has to be invalidated explicitly, not just navigated
 * past. `redirect` works by throwing, so this never returns and must never be
 * called inside a `try`.
 */
function leaveFor(destination: string): never {
  revalidatePath("/", "layout");
  redirect(destination);
}

/** First login, and the only way back in after a forgotten password. */
export async function loginWithCode(code: string): Promise<ActionResult> {
  const result = await accounts.loginWithCode(code);
  if (!result.ok) return toActionResult(result);

  await setSessionCookie(result.token);
  leaveFor(result.needsPassword ? "/welcome" : "/");
}

/** Everyday sign-in, once an account has finished onboarding. */
export async function loginWithPassword(
  nickname: string,
  password: string,
): Promise<ActionResult> {
  const result = await accounts.loginWithPassword(nickname, password, "web");
  if (!result.ok) return toActionResult(result);

  await setSessionCookie(result.token);
  leaveFor("/");
}

/**
 * Revokes the current session. Succeeds even when there isn't one.
 *
 * The one action here with no service: all it does is end the session its own
 * cookie names.
 */
export async function logout(): Promise<ActionResult> {
  try {
    await destroySession();
  } catch (error) {
    return toResult(error);
  }

  leaveFor("/login");
}

/** Ends every session on the account, including this one. */
export async function signOutEverywhere(): Promise<ActionResult> {
  const { user } = await requireOnboardedSession();

  const result = await accounts.signOutEverywhere(user.id);
  if (!result.ok) return toActionResult(result);

  // Cookie only. The service already took this session's row with the rest, so
  // `destroySession` would spend a round trip deleting nothing — but the cookie
  // still has to go, or the browser keeps presenting a token until it expires
  // and every request pays a lookup to be told it's invalid.
  await clearSessionCookie();
  leaveFor("/login");
}

/** Finishes an account: nickname and password, chosen together. */
export async function completeOnboarding(
  rawNickname: string,
  password: string,
): Promise<ActionResult> {
  const { user } = await requireSession();

  const result = await accounts.completeOnboarding(user, rawNickname, password);
  if (!result.ok) return toActionResult(result);

  leaveFor("/");
}

/** Changes the password, proving ownership with the account code. */
export async function changePassword(
  code: string,
  newPassword: string,
): Promise<ActionResult> {
  const session = await requireOnboardedSession();

  return toActionResult(
    await accounts.changePassword(session, code, newPassword),
  );
}
