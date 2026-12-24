import { generateKeyPairSync, verify } from "node:crypto";
import { createServer, type Http2Server, type IncomingHttpHeaders } from "node:http2";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APNS_HOSTS, apnsConfig, createApnsSender, type ApnsConfig } from "@/lib/apns";
import { TEST_PAYLOAD } from "@/lib/push";

// The real sender against a real HTTP/2 server on this machine, standing in for
// Apple's. What it can't show is Apple accepting the key.

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const TOKEN = "ab".repeat(32);

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

const servers: Http2Server[] = [];

/** Gives every request the same answer; "lost" hangs up, "silent" says nothing. */
async function apple(status: number | "lost" | "silent", body = "") {
  const received: Received[] = [];
  const server = createServer();
  servers.push(server);
  server.on("stream", (stream, headers) => {
    let text = "";
    stream.on("error", () => {});
    stream.on("data", (chunk) => (text += chunk));
    stream.on("end", () => {
      received.push({ headers, body: text });
      if (status === "lost") return void stream.session?.destroy();
      if (status === "silent") return;
      stream.respond({ ":status": status });
      stream.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { host: `http://127.0.0.1:${port}`, received };
}

let id = 0;
/** A fresh key id each time, since the signed token is kept between senders. */
const config = (): ApnsConfig => ({
  key: privateKey,
  keyId: `KEY${++id}`,
  teamId: "TEAM",
  topic: "com.example.tv",
});

const said: string[] = [];

beforeEach(() => {
  said.length = 0;
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line) => void said.push(line));
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
});

describe("the sender", () => {
  it("sends what Apple asks for, signed with the key", async () => {
    const { host, received } = await apple(200);
    const settings = config();
    const sender = createApnsSender(settings, { production: host, sandbox: "http://127.0.0.1:1" });

    expect(
      await sender.send({ token: TOKEN, environment: "production" }, TEST_PAYLOAD),
    ).toEqual({ status: "sent" });
    sender.close();

    const [{ headers, body }] = received;
    expect(JSON.parse(body)).toEqual(TEST_PAYLOAD);
    expect(headers).toMatchObject({
      ":method": "POST",
      ":path": `/3/device/${TOKEN}`,
      "apns-topic": "com.example.tv",
      "apns-push-type": "alert",
      "apns-priority": "10",
    });
    const hours = (Number(headers["apns-expiration"]) * 1000 - Date.now()) / 3_600_000;
    expect(hours).toBeCloseTo(24, 0);

    const [scheme, jwt] = headers.authorization!.split(" ");
    const [head, claims, signature] = jwt.split(".");
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(scheme).toBe("bearer");
    expect(decode(head)).toEqual({ alg: "ES256", kid: settings.keyId });
    expect(decode(claims)).toEqual({ iss: "TEAM", iat: expect.any(Number) });
    expect(Math.abs(decode(claims).iat - Date.now() / 1000)).toBeLessThan(5);
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });

  it("sends each phone to the server that knows its token", async () => {
    const production = await apple(200);
    const sandbox = await apple(200);
    const sender = createApnsSender(config(), {
      production: production.host,
      sandbox: sandbox.host,
    });

    await sender.send({ token: "a1", environment: "sandbox" }, TEST_PAYLOAD);
    await sender.send({ token: "b2", environment: "production" }, TEST_PAYLOAD);
    expect(
      await sender.send({ token: "c3", environment: "other" }, TEST_PAYLOAD),
    ).toMatchObject({ status: "failed" });
    sender.close();

    const paths = (server: typeof sandbox) =>
      server.received.map(({ headers }) => headers[":path"]);
    expect(paths(sandbox)).toEqual(["/3/device/a1"]);
    expect(paths(production)).toEqual(["/3/device/b2"]);
    expect(APNS_HOSTS).toEqual({
      production: "https://api.push.apple.com",
      sandbox: "https://api.sandbox.push.apple.com",
    });
  });

  it("tells a phone that is gone from every other failure, and logs nothing", async () => {
    const outcomes = [];
    for (const [status, body] of [
      [410, '{"reason":"Unregistered","timestamp":1}'],
      [400, '{"reason":"BadDeviceToken"}'],
      [503, "<html>"],
      [403, JSON.stringify({ reason: `no such token ${TOKEN}` })],
      ["lost", ""],
    ] as const) {
      const { host } = await apple(status, body);
      const sender = createApnsSender(config(), { production: host, sandbox: host });
      outcomes.push(await sender.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD));
      sender.close();
    }
    const nobody = createApnsSender(config(), {
      production: "http://127.0.0.1:1",
      sandbox: "http://127.0.0.1:1",
    });
    outcomes.push(await nobody.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD));

    expect(outcomes).toEqual([
      { status: "gone" },
      { status: "failed", reason: "BadDeviceToken" },
      { status: "failed", reason: "Http503" },
      { status: "failed", reason: "Http403" },
      { status: "failed", reason: expect.any(String) },
      { status: "failed", reason: "ECONNREFUSED" },
    ]);
    expect(said).toEqual([]);
  });

  it("connects again after a lost connection", async () => {
    const lost = await apple("lost");
    const hosts = { production: lost.host, sandbox: lost.host };
    const sender = createApnsSender(config(), hosts);
    await sender.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD);
    hosts.sandbox = (await apple(200)).host;

    expect(
      await sender.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD),
    ).toEqual({ status: "sent" });
    sender.close();
  });

  it("gives up on an answer that never comes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { host, received } = await apple("silent");
    const sender = createApnsSender(config(), { production: host, sandbox: host });
    const outcome = sender.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD);
    while (received.length === 0) await new Promise(setImmediate);

    vi.advanceTimersByTime(10_000);
    expect(await outcome).toEqual({ status: "failed", reason: "Timeout" });
    sender.close();
  });

  it("reuses its signed token for under an hour, then signs another", async () => {
    const { host, received } = await apple(200);
    const settings = config();
    const start = Date.now();
    vi.useFakeTimers({ now: start, toFake: ["Date"] });

    for (const minutes of [0, 45, 59]) {
      vi.setSystemTime(start + minutes * 60_000);
      const sender = createApnsSender(settings, { production: host, sandbox: host });
      await sender.send({ token: TOKEN, environment: "sandbox" }, TEST_PAYLOAD);
      sender.close();
    }

    const [first, second, third] = received.map(({ headers }) => headers.authorization);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });
});

describe("the configuration", () => {
  const all = {
    APNS_KEY: PEM,
    APNS_KEY_ID: "KEY",
    APNS_TEAM_ID: "TEAM",
    APNS_TOPIC: "com.example.tv",
  };
  const stub = (values: Partial<typeof all>) => {
    for (const name of Object.keys(all)) {
      vi.stubEnv(name, values[name as keyof typeof all] ?? "");
    }
  };

  it("is off unless every variable is there", () => {
    stub({});
    expect(apnsConfig()).toBeNull();
    for (const missing of Object.keys(all)) {
      stub({ ...all, [missing]: undefined });
      expect(apnsConfig(), missing).toBeNull();
    }
  });

  it("reads the key with real line breaks or written-out ones", () => {
    for (const pem of [PEM, PEM.replaceAll("\n", "\\n")]) {
      stub({ ...all, APNS_KEY: pem });
      expect(apnsConfig()).toMatchObject({ keyId: "KEY", topic: "com.example.tv" });
    }
  });

  it("refuses a key it can't use without repeating it", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    for (const key of ["secret-ish", rsa.export({ type: "pkcs8", format: "pem" }) as string]) {
      stub({ ...all, APNS_KEY: key });
      expect(() => apnsConfig()).toThrow(/^APNS_KEY is not a usable \.p8 key\.$/);
    }
  });
});
