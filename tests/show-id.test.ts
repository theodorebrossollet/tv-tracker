import { describe, expect, it } from "vitest";

import { isEpisodeId, isTmdbMovieId, isTmdbShowId } from "@/lib/show-id";

describe("show id validation", () => {
  it("accepts a plain TMDB id", () => {
    expect(isTmdbShowId("1399")).toBe(true);
  });

  it("rejects values that redirect the TMDB request path", () => {
    // Each of these interpolates into `/tv/${id}` as a different endpoint —
    // the last one because `new URL` normalises the traversal away.
    for (const crafted of [
      "1399/season/1",
      "1399?append_to_response=x",
      "1399/../../authentication",
      "1399#fragment",
    ]) {
      expect(isTmdbShowId(crafted)).toBe(false);
    }
  });

  it("rejects the empty and whitespace-only cases", () => {
    expect(isTmdbShowId("")).toBe(false);
    expect(isTmdbShowId("  ")).toBe(false);
    expect(isTmdbShowId(" 1399 ")).toBe(false);
  });

  it("rejects ids that merely start with digits", () => {
    // `\d+` unanchored would let this through, and it is the shape a crafted
    // value actually takes.
    expect(isTmdbShowId("1399abc")).toBe(false);
  });
});

describe("movie id validation", () => {
  it("accepts a plain TMDB id", () => {
    expect(isTmdbMovieId("12")).toBe(true);
  });

  it("rejects values that redirect the TMDB request path", () => {
    expect(isTmdbMovieId("12/x")).toBe(false);
    expect(isTmdbMovieId("1?x")).toBe(false);
    expect(isTmdbMovieId("")).toBe(false);
  });
});

describe("isEpisodeId", () => {
  it("accepts text of 1 to 64 characters", () => {
    expect(isEpisodeId("62085")).toBe(true);
    expect(isEpisodeId("x".repeat(64))).toBe(true);
  });

  it.each(["", "x".repeat(65), 62085, null, undefined, {}, ["62085"]])(
    "refuses %j",
    (bad) => {
      expect(isEpisodeId(bad)).toBe(false);
    },
  );
});
