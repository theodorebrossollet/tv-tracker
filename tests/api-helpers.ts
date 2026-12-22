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

/** Midnight US Eastern in winter, the way air dates are stored. */
export const day = (date: string) => new Date(`${date}T05:00:00.000Z`);

export interface SeedShow {
  id: string;
  name: string;
  status: string;
  /** Air dates by season; null is announced with no date. */
  seasons: Array<Array<string | null>>;
  /** Episode ids, with when each was watched and its rating. */
  watched?: Array<[id: string, at: string, rating?: number]>;
  art?: boolean;
  tmdb?: string;
}

/** A show with its episodes ("100-s1e1"), tracked by one account. */
export async function addShow(
  userId: string,
  { id, name, seasons, watched, ...show }: SeedShow,
) {
  await prisma.show.create({
    data: {
      id,
      name,
      status: show.tmdb ?? "Returning Series",
      posterPath: `/poster-${id}.jpg`,
      backdropPath: show.art ? `/backdrop-${id}.jpg` : null,
      overview: "Never in a response.",
      episodes: {
        create: seasons.flatMap((dates, s) =>
          dates.map((date, e) => ({
            id: `${id}-s${s + 1}e${e + 1}`,
            seasonNumber: s + 1,
            episodeNumber: e + 1,
            name: `Part ${e + 1}`,
            runtime: 48,
            airDate: date && day(date),
            stillPath: show.art ? `/still-${id}-${e + 1}.jpg` : null,
          })),
        ),
      },
      tracked: {
        create: { userId, status: show.status, addedAt: day("2026-11-01") },
      },
    },
  });
  for (const [episodeId, at, rating] of watched ?? []) {
    await prisma.watchedEpisode.create({
      data: { userId, episodeId, watchedAt: new Date(at), rating },
    });
  }
}
