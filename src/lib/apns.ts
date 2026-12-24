import "server-only";

import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import {
  connect,
  constants,
  type ClientHttp2Session,
  type IncomingHttpHeaders,
} from "node:http2";

import type { PushPayload } from "@/lib/api/types";

// Sending to Apple's push service (APNs): HTTP/2, and a short-lived signed
// token instead of a certificate. See docs/technical-design-ios.md, section 3.
//
// **Nothing here logs.** A phone's address is in the path and the signed token
// in a header, so what leaves this file is an outcome and Apple's own one-word
// reason for it.

/** Where a phone's token is known: TestFlight builds, or installs from Xcode. */
export type PushEnvironment = "production" | "sandbox";

export type PushOutcome =
  | { status: "sent" }
  /** The app is gone from that phone: its token is dead. */
  | { status: "gone" }
  | { status: "failed"; reason: string };

/** The seam tests replace. `send` answers for every failure, and never throws. */
export interface PushSender {
  send(
    device: { token: string; environment: string },
    payload: PushPayload,
  ): Promise<PushOutcome>;
  /** Ends the connections, which would otherwise keep the function running. */
  close(): void;
}

export interface ApnsConfig {
  key: KeyObject;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  topic: string;
}

export const APNS_HOSTS: Record<PushEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

const REQUEST_TIMEOUT_MS = 10_000;

/** Apple keeps trying this long: a phone off overnight gets it in the morning. */
const EXPIRES_AFTER_S = 24 * 60 * 60;

/** Apple refuses a token over an hour old, and one renewed too often. */
const TOKEN_LIFETIME_MS = 50 * 60 * 1000;

/**
 * The four `APNS_*` variables, or null unless all are set: notifications are
 * off, which is how the server runs until there is an Apple key.
 *
 * Throws when they are set and the key can't be used.
 */
export function apnsConfig(): ApnsConfig | null {
  const { APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC } = process.env;
  if (!APNS_KEY || !APNS_KEY_ID || !APNS_TEAM_ID || !APNS_TOPIC) return null;

  return {
    key: readKey(APNS_KEY),
    keyId: APNS_KEY_ID.trim(),
    teamId: APNS_TEAM_ID.trim(),
    topic: APNS_TOPIC.trim(),
  };
}

function readKey(pem: string): KeyObject {
  try {
    // Pasting a file into an env var can turn its line breaks into "\n".
    const key = createPrivateKey(pem.replaceAll("\\n", "\n"));
    if (key.asymmetricKeyDetails?.namedCurve === "prime256v1") return key;
  } catch {
    // Said below, without anything the key might be quoted in.
  }

  throw new Error("APNS_KEY is not a usable .p8 key.");
}

/** Shared by the runs one instance serves, because Apple limits renewals. */
let signed: { config: string; token: string; issuedAt: number } | undefined;

function providerToken({ key, keyId, teamId }: ApnsConfig): string {
  const now = Date.now();
  const config = `${teamId}.${keyId}`;
  if (signed?.config === config && now - signed.issuedAt < TOKEN_LIFETIME_MS) {
    return signed.token;
  }

  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  const claims = `${encode({ alg: "ES256", kid: keyId })}.${encode({
    iss: teamId,
    iat: Math.floor(now / 1000),
  })}`;
  // A JWT wants the two numbers of the signature side by side, not Node's DER.
  const signature = sign("sha256", Buffer.from(claims), {
    key,
    dsaEncoding: "ieee-p1363",
  });

  signed = {
    config,
    token: `${claims}.${signature.toString("base64url")}`,
    issuedAt: now,
  };
  return signed.token;
}

/** Sends to Apple. Each phone goes to the server that knows its token. */
export function createApnsSender(
  config: ApnsConfig,
  hosts: Record<PushEnvironment, string> = APNS_HOSTS,
): PushSender {
  // One connection per server, opened by the first phone that needs it.
  const sessions = new Map<PushEnvironment, ClientHttp2Session>();

  function sessionFor(environment: PushEnvironment): ClientHttp2Session {
    const open = sessions.get(environment);
    if (open && !open.closed && !open.destroyed) return open;

    const session = connect(hosts[environment]);
    // Each request reports its own failure; without a listener this would be
    // an uncaught exception.
    session.on("error", () => {});
    sessions.set(environment, session);
    return session;
  }

  return {
    async send({ token, environment }, payload) {
      if (environment !== "production" && environment !== "sandbox") {
        return { status: "failed", reason: "UnknownEnvironment" };
      }

      try {
        const { status, body } = await post(
          sessionFor(environment),
          {
            ":method": "POST",
            ":path": `/3/device/${token}`,
            authorization: `bearer ${providerToken(config)}`,
            "apns-topic": config.topic,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": String(
              Math.floor(Date.now() / 1000) + EXPIRES_AFTER_S,
            ),
          },
          JSON.stringify(payload),
        );

        if (status === 200) return { status: "sent" };
        if (status === 410) return { status: "gone" };
        return { status: "failed", reason: reasonIn(body) ?? `Http${status}` };
      } catch (error) {
        return { status: "failed", reason: codeOf(error) };
      }
    },

    close() {
      for (const session of sessions.values()) session.close();
      sessions.clear();
    },
  };
}

function post(
  session: ClientHttp2Session,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = session.request(headers);
    const chunks: Buffer[] = [];
    let status = 0;

    const timer = setTimeout(() => {
      reject(Object.assign(new Error("Timed out"), { code: "Timeout" }));
      // The connection goes too: the next phone would only wait on it as long.
      request.close(constants.NGHTTP2_CANCEL);
      session.destroy();
    }, REQUEST_TIMEOUT_MS);

    request.on("response", (response: IncomingHttpHeaders) => {
      status = Number(response[":status"]);
    });
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("error", reject);
    // Follows an error too, and ends a request that was cut off without one.
    request.on("close", () => {
      clearTimeout(timer);
      if (status) resolve({ status, body: Buffer.concat(chunks).toString() });
      else reject(new Error("Closed before an answer"));
    });
    request.end(body);
  });
}

/** Like "ECONNREFUSED". A request only says it was cancelled; its cause why. */
function codeOf(error: unknown): string {
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
  const found = cause?.code ?? code;
  return typeof found === "string" ? found : "ConnectionFailed";
}

/** Apple's reason, like "BadDeviceToken": one word, or it isn't theirs. */
function reasonIn(body: string): string | null {
  try {
    const { reason } = JSON.parse(body) as { reason?: unknown };
    return typeof reason === "string" && /^\w{1,64}$/.test(reason)
      ? reason
      : null;
  } catch {
    return null;
  }
}
