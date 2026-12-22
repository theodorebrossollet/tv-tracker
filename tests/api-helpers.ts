import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect } from "vitest";

import { prisma } from "@/lib/prisma";

export const DAY = 86_400_000;

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The example response both this suite and the Swift tests read. */
export const fixture = async (name: string) =>
  JSON.parse(
    await readFile(new URL(`./api-fixtures/${name}.json`, import.meta.url), "utf8"),
  );

/** Gives an account a session whose token is `token`. */
export const addSession = (userId: string, token: string, expiresIn = 90 * DAY) =>
  prisma.session.create({
    data: {
      id: sha256(token),
      userId,
      expiresAt: new Date(Date.now() + expiresIn),
    },
  });

/** The status, code and body, having checked what every response must have. */
export async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  return { status: response.status, code: body?.error?.code, body };
}
