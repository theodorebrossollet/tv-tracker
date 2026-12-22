import { beforeEach, describe, expect, it, vi } from "vitest";

import { toActionResult, toResult, toServiceFailure } from "@/lib/action-result";
import { NewMovieLimitError } from "@/lib/movies";
import { NewShowLimitError } from "@/lib/shows";
import { TmdbError } from "@/lib/tmdb";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("toServiceFailure", () => {
  it("calls a title TMDB doesn't have not_found, not a TMDB failure", () => {
    expect(
      toServiceFailure(new TmdbError("TMDB request failed (404).", 404)),
    ).toMatchObject({ ok: false, code: "not_found" });
  });

  it("calls a TMDB failure upstream and keeps its message", () => {
    expect(toServiceFailure(new TmdbError("Could not reach TMDB."))).toEqual({
      ok: false,
      code: "upstream",
      error: "Could not reach TMDB.",
    });
  });

  it("calls the hourly allowance for new titles limited", () => {
    expect(toServiceFailure(new NewShowLimitError()).code).toBe("limited");
    expect(toServiceFailure(new NewMovieLimitError()).code).toBe("limited");
  });

  it("calls a database behind the code updating", () => {
    expect(toServiceFailure(new Error("no such column: main.Movie.rating"))).toEqual({
      ok: false,
      code: "updating",
      error: "The app is being updated. Please try again in a minute.",
    });
  });

  it("calls anything else unexpected, without quoting it", () => {
    expect(toServiceFailure(new Error("internal detail"))).toEqual({
      ok: false,
      code: "unexpected",
      error: "Something went wrong. Please try again.",
    });
  });
});

describe("toActionResult", () => {
  it("drops the code, so the browser gets what it always did", () => {
    expect(
      toActionResult({ ok: false, code: "invalid", error: "Missing movie id." }),
    ).toEqual({ ok: false, error: "Missing movie id." });
    expect(toActionResult({ ok: true })).toEqual({ ok: true });
  });
});

describe("toResult", () => {
  it("is the same message without a code", () => {
    expect(toResult(new TmdbError("Could not reach TMDB."))).toEqual({
      ok: false,
      error: "Could not reach TMDB.",
    });
  });
});
