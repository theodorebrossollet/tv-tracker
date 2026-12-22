import "server-only";

import { isAccountCode, normalizeCode } from "@/lib/account-code";
import {
  isUniqueConstraintError,
  toServiceFailure,
  type ServiceResult,
} from "@/lib/action-result";
import {
  hashCode,
  issueSession,
  newSession,
  type SessionClient,
  type SessionContext,
} from "@/lib/auth";
import {
  describeWait,
  FAILURE_THRESHOLD,
  isLockedOut,
  lockoutMs,
} from "@/lib/login-throttle";
import { logger } from "@/lib/logger";
import { NICKNAME_MAX, validateNickname } from "@/lib/nickname";
import { fakeVerify, hashPassword, verifyPassword } from "@/lib/password";
import { PASSWORD_MAX, validatePassword } from "@/lib/password-rules";
import { prisma } from "@/lib/prisma";

// Signing in, signing out everywhere, finishing an account, changing a
// password: the one implementation behind the web's server actions
// (`app/account-actions.ts`) and, later, the iPhone app's API.
//
// **There is no gate here.** A user id, user or session passed in is trusted,
// so it must come from a session gate, never from a request. The two sign-ins
// take none, because they run before there is a session. Everything else is raw
// input: every argument is checked at runtime, whatever its TypeScript type
// says, and every Prisma call is scoped to the one account.
//
// Nothing here reads or writes a cookie, or refreshes the web's cache: a
// sign-in returns the session's token, and carrying it is the caller's job.
//
// **A refusal's `code` must tell no more than its sentence does.** A malformed
// account code and a wrong one are the same answer, and so are an unknown
// nickname and a wrong password.
//
// Two credentials, hashed two different ways on purpose: the account code is a
// 128-bit invite (SHA-256, indexed lookup) and the password is user-chosen
// (scrypt, salted, slow). `lib/password.ts` explains why one treatment would be
// wrong for both.

const NO_CODE = {
  ok: false,
  code: "invalid",
  error: "Enter your account code.",
} as const;

const WRONG_CODE = {
  ok: false,
  code: "not_allowed",
  error: "That code isn't recognised.",
} as const;

const NO_CREDENTIALS = {
  ok: false,
  code: "invalid",
  error: "Enter your nickname and password.",
} as const;

const WRONG_CREDENTIALS = {
  ok: false,
  code: "not_allowed",
  error: "Wrong nickname or password.",
} as const;

/**
 * First login, and the only way back in after a forgotten password.
 *
 * The code is an invite rather than the day-to-day credential: it survives
 * onboarding precisely so that losing a password isn't losing the account.
 * There is no other recovery route, and no email to send one to.
 *
 * Returns the new session's token, once: the web puts it in a cookie, and it is
 * stored only as a hash. `needsPassword` says the account still has to go
 * through onboarding.
 */
export async function loginWithCode(
  code: string,
): Promise<ServiceResult<{ token: string; needsPassword: boolean }>> {
  const trimmed = typeof code === "string" ? normalizeCode(code) : "";

  if (!trimmed) return NO_CODE;

  // Checked before anything touches the database. This action is the only one
  // reachable without a session and nothing bounds it, so every attempt that
  // gets past here costs an invocation and an indexed read — see the note in
  // lib/account-code.ts. Malformed input cannot be a code this app issued, so
  // rejecting it spends nothing.
  //
  // Same answer as a wrong code on purpose, `code` included: "that isn't the right shape" tells
  // a script what shape to send.
  if (!isAccountCode(trimmed)) return WRONG_CODE;

  try {
    const user = await prisma.user.findUnique({
      where: { codeHash: hashCode(trimmed) },
      select: { id: true, nickname: true, passwordHash: true },
    });

    // Deliberately the same message whether the code is malformed or simply
    // wrong. There is nothing useful to distinguish, and no account
    // enumeration to enable.
    if (!user) return WRONG_CODE;

    // An account with a password already set that still reaches this action
    // is here to *recover*, not just sign in — the whole reason "forgot your
    // password? use your code" exists is to get back in when the current
    // password is the thing they lost. Leaving the old hash in place would
    // sign them in with a password they still don't know, and next time
    // they'd be right back here. Clearing it forces the same "choose a
    // password" step first-login already goes through.
    const needsNewPassword = user.passwordHash !== null;

    // Always the web: recovering an account and choosing a password stay there.
    const { token, data: session } = newSession(user.id, "web");

    // One transaction, because this throws away the old way in before handing
    // over the new one. Run separately, a failure at the last step (a late
    // migration did it for real) left the account with no password, no sessions
    // and no way in.
    const [, , { count: revoked }] = await prisma.$transaction([
      // The code proves ownership, so it clears any password lockout. That is
      // what keeps a stranger from locking someone out of their own account by
      // guessing at their nickname: the way back in never depended on the
      // password.
      prisma.user.update({
        where: { id: user.id },
        data: {
          failedLogins: 0,
          lockedUntil: null,
          ...(needsNewPassword ? { passwordHash: null } : {}),
        },
      }),
      prisma.session.create({ data: session }),
      // Recovering means the existing credentials can't be trusted — the whole
      // reason to be here is that something went wrong with them. Every session
      // but the new one goes, so "sign in with your code" actually evicts
      // whoever prompted it rather than joining them.
      //
      // Matches nothing on a plain code sign-in: an account with no password
      // set yet is mid-onboarding, not recovering, and has nothing worth
      // evicting.
      prisma.session.deleteMany({
        where: {
          userId: user.id,
          id: needsNewPassword ? { not: session.id } : { in: [] },
        },
      }),
    ]);

    // The code itself is never logged — see the note in lib/logger.ts about
    // TMDB URLs, which applies with more force to a credential its owner
    // cannot rotate.
    logger.info("auth.login", { userId: user.id, via: "code" });
    if (needsNewPassword) {
      logger.info("auth.password_reset_via_code", {
        userId: user.id,
        sessionsRevoked: revoked,
      });
    }

    return {
      ok: true,
      token,
      needsPassword: user.nickname === null || needsNewPassword,
    };
  } catch (error) {
    return toServiceFailure(error);
  }
}

/**
 * Everyday sign-in, once an account has finished onboarding. Returns the new
 * session's token, once.
 *
 * `client` is the caller saying which one it is, never part of the request.
 */
export async function loginWithPassword(
  nickname: string,
  password: string,
  client: SessionClient,
): Promise<ServiceResult<{ token: string }>> {
  if (typeof nickname !== "string" || typeof password !== "string") {
    return NO_CREDENTIALS;
  }

  const key = nickname.trim().toLowerCase();

  if (!key || !password) return NO_CREDENTIALS;

  // `PASSWORD_MAX` exists to bound scrypt's input (see password-rules.ts), but
  // it was only ever applied when *setting* a password — not here, which is the
  // one path an unauthenticated caller can drive. Every attempt costs ~100ms of
  // CPU and 32MB, an unknown nickname included, since `fakeVerify` runs to keep
  // the timing flat. Without a cap the caller chooses how much work to ask for.
  //
  // Checked before the lookup, so it costs a round trip as well as the hash.
  // Same message as a wrong password: an over-length value was never a
  // credential, and saying which half was wrong would tell an attacker whether
  // the nickname exists.
  if (password.length > PASSWORD_MAX || key.length > NICKNAME_MAX) {
    return WRONG_CREDENTIALS;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { nicknameKey: key },
      select: {
        id: true,
        passwordHash: true,
        failedLogins: true,
        lockedUntil: true,
      },
    });

    // One message for every failure, and a matching amount of work for each.
    // Skipping the hash when the nickname is unknown would make the response
    // time say which half was wrong — and nicknames are meant to be publicly
    // visible eventually, so they're the half an attacker already has.
    if (!user?.passwordHash) {
      await fakeVerify();
      return WRONG_CREDENTIALS;
    }

    // Checked before the hash, so a locked account costs an attacker nothing
    // to discover but also gains them nothing: the wait is what stops them.
    // Saying so plainly is the right trade — the alternative is a legitimate
    // owner staring at "wrong password" for a password they know is right.
    if (isLockedOut(user.lockedUntil)) {
      logger.warn("auth.login_locked_out", { userId: user.id });
      return {
        ok: false,
        code: "limited",
        error: `Too many attempts. Try again ${describeWait(user.lockedUntil!)}, or sign in with your code.`,
      };
    }

    // The attempt is counted *before* it is checked, and the database does the
    // arithmetic. Reading the count, verifying, then writing would let a batch
    // of concurrent requests all pass the lockout check above before any of
    // them recorded a failure, so the lock bounded nothing against parallel
    // guesses. Reserving first means at most FAILURE_THRESHOLD attempts per run
    // ever reach the hash, however many arrive at once.
    const { failedLogins: attempt, lockedUntil } = await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: { increment: 1 } },
      select: { failedLogins: true, lockedUntil: true },
    });

    const lockFor = lockoutMs(attempt);

    if (attempt > FAILURE_THRESHOLD) {
      // Past the tolerated run: one probe is allowed per lock window, and the
      // conditional write is what picks which request gets it. Anything that
      // loses the claim is refused without touching the hash.
      const { count } = await prisma.user.updateMany({
        where: {
          id: user.id,
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }],
        },
        data: { lockedUntil: new Date(Date.now() + lockFor) },
      });

      if (count === 0) {
        logger.warn("auth.login_locked_out", { userId: user.id });
        return {
          ok: false,
          code: "limited",
          error: `Too many attempts. Try again ${describeWait(lockedUntil ?? new Date(Date.now() + lockFor))}, or sign in with your code.`,
        };
      }
    }

    if (!(await verifyPassword(password, user.passwordHash))) {
      // The lock that follows the final tolerated failure. Later ones were
      // already written by the claim above.
      if (attempt === FAILURE_THRESHOLD) {
        await prisma.user.update({
          where: { id: user.id },
          data: { lockedUntil: new Date(Date.now() + lockFor) },
        });
      }

      logger.warn("auth.login_failed", { userId: user.id, failedLogins: attempt });
      return WRONG_CREDENTIALS;
    }

    // Cleared on success, so the counter measures a *run* of failures rather
    // than accumulating over months of ordinary typos.
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: 0, lockedUntil: null },
    });

    const token = await issueSession(user.id, client);
    logger.info("auth.login", { userId: user.id, via: "password", client });

    return { ok: true, token };
  } catch (error) {
    return toServiceFailure(error);
  }
}

/**
 * Ends one session, the caller's own. Both ids come from the gate. Already gone
 * is a success: signed out is what was asked for.
 */
export async function signOut({
  sessionId,
  user,
}: SessionContext): Promise<ServiceResult> {
  try {
    await prisma.session.deleteMany({ where: { id: sessionId, userId: user.id } });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Ends every session on the account, including this one.
 *
 * `changePassword` already revokes the others, but only as a side effect of
 * picking a new password — so the answer to "I left myself signed in on a
 * borrowed laptop" was to change a password that was never the problem. This
 * does that one job on its own.
 *
 * Everything goes, this session included. Keeping the current one would mean
 * deciding it is the trustworthy one, and someone reaching for this doesn't
 * necessarily know which device they are on; signing out and back in is a
 * cheap, unambiguous end state. That's also why it needs no confirmation
 * beyond the button: the worst case is typing your password again.
 */
export async function signOutEverywhere(
  userId: string,
): Promise<ServiceResult> {
  try {
    const { count } = await prisma.session.deleteMany({
      where: { userId },
    });

    logger.info("auth.signed_out_everywhere", {
      userId,
      sessionsRevoked: count,
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Finishes an account: nickname and password, chosen together at first login.
 *
 * Both are written in one update. Setting them separately would leave an
 * account that is half-configured if the second step is abandoned, and
 * `requireOnboardedSession` would have to describe which half.
 *
 * The nickname is permanent, and enforced here rather than by hiding the UI:
 * a missing check would let a direct POST rename an account that is supposed to
 * be locked.
 *
 * `user` is the gate's, so its nickname is as trusted as its id.
 */
export async function completeOnboarding(
  user: Pick<SessionContext["user"], "id" | "nickname">,
  rawNickname: string,
  password: string,
): Promise<ServiceResult> {
  // An account that already has a nickname is only here for the password —
  // it keeps the name it chose, and the submitted one is ignored rather than
  // silently applied.
  const existing = user.nickname;

  const checkedNickname = existing
    ? ({ ok: true, nickname: existing, key: existing.toLowerCase() } as const)
    : validateNickname(rawNickname);

  if (!checkedNickname.ok) {
    return { ok: false, code: "invalid", error: checkedNickname.error };
  }

  const checkedPassword = validatePassword(password, {
    nickname: checkedNickname.nickname,
  });

  if (!checkedPassword.ok) {
    return { ok: false, code: "invalid", error: checkedPassword.error };
  }

  try {
    const passwordHash = await hashPassword(password);

    // Both conditions live in the filter so they are properties of the write
    // itself: reading first and then updating would leave a window where two
    // concurrent posts both see the account unfinished.
    //
    // `passwordHash: null` is the load-bearing half. Without it this action
    // re-hashes and overwrites the password of an *already finished* account —
    // and since server actions are POST-able directly, that is a password
    // change with no knowledge of the current one. Onboarding runs once.
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, nickname: existing, passwordHash: null },
      data: {
        nickname: checkedNickname.nickname,
        nicknameKey: checkedNickname.key,
        passwordHash,
      },
    });

    if (count === 0) {
      return {
        ok: false,
        code: "not_allowed",
        error: "Your account has already been set up.",
      };
    }

    logger.info("auth.onboarded", { userId: user.id });
  } catch (error) {
    // The unique index on `nicknameKey` is what actually decides this, rather
    // than a lookup beforehand — two people claiming the same name at once
    // would both pass a check-then-write.
    if (isUniqueConstraintError(error)) {
      return {
        ok: false,
        code: "not_allowed",
        error: "That nickname is taken.",
      };
    }

    return toServiceFailure(error);
  }

  return { ok: true };
}

/**
 * Changes the password on an already-signed-in, already-onboarded account.
 *
 * Re-checks the account code rather than the current password, on purpose:
 * the code is the one credential this app treats as proof of ownership (it's
 * what `loginWithCode` accepts for recovery), so requiring it here means a
 * hijacked *session* alone can't rotate the password — the same bar recovery
 * already has to clear. There's no separate "enter your current password"
 * step, because someone changing their password from settings may well be
 * doing it *because* they've half-forgotten the current one.
 *
 * Takes the whole session from the gate, because the one making the change is
 * the one that survives it.
 */
export async function changePassword(
  session: SessionContext,
  code: string,
  newPassword: string,
): Promise<ServiceResult> {
  // Normalized and shape-checked the same way `loginWithCode` does — a code
  // pasted with a capital letter should work in both places, and neither should
  // reach the database with something that cannot be a code.
  const trimmedCode = typeof code === "string" ? normalizeCode(code) : "";
  if (!trimmedCode) return NO_CODE;
  if (!isAccountCode(trimmedCode)) return WRONG_CODE;

  const checkedPassword = validatePassword(newPassword, {
    nickname: session.user.nickname ?? undefined,
  });
  if (!checkedPassword.ok) {
    return { ok: false, code: "invalid", error: checkedPassword.error };
  }

  try {
    // The code is checked before the hash, not after. scrypt here is ~100ms and
    // 32MB, and hashing first spent all of it on every wrong-code attempt — an
    // allocation an authenticated caller could ask for in a loop, for a write
    // that was never going to land. There is no timing argument for the old
    // order either: this caller is already signed in, and the code isn't being
    // probed for existence, only matched against their own account.
    const matches = await prisma.user.count({
      where: { id: session.user.id, codeHash: hashCode(trimmedCode) },
    });

    // Same message for "wrong code" as a failed `loginWithCode` lookup:
    // nothing useful to distinguish, and no account enumeration to enable.
    if (matches === 0) return WRONG_CODE;

    const passwordHash = await hashPassword(newPassword);

    // `codeHash` stays in the filter rather than relying on the check above —
    // a valid session doesn't satisfy it on its own, and re-stating it makes
    // the write itself conditional on the credential instead of on a decision
    // made a statement earlier. A code rotated in between lands here as a
    // no-op, which is the correct outcome.
    const { count } = await prisma.user.updateMany({
      where: { id: session.user.id, codeHash: hashCode(trimmedCode) },
      data: { passwordHash, failedLogins: 0, lockedUntil: null },
    });

    if (count === 0) return WRONG_CODE;

    // Changing a password is the "I think someone else is in here" action, so
    // the new password has to actually shut them out. Sessions outlive it
    // otherwise: expiry slides forward on every visit, so one exercised
    // monthly never lapses, and nothing else in the app ends a session it
    // isn't holding the cookie for.
    //
    // The session making the change is spared — signing someone out of the
    // page they are standing on to tell them their password changed is a
    // worse experience than the threat is worth.
    const { count: revoked } = await prisma.session.deleteMany({
      where: { userId: session.user.id, id: { not: session.sessionId } },
    });

    logger.info("auth.password_changed", {
      userId: session.user.id,
      sessionsRevoked: revoked,
    });
  } catch (error) {
    return toServiceFailure(error);
  }

  return { ok: true };
}
