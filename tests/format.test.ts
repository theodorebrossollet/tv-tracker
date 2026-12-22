import { afterEach, describe, expect, it, vi } from "vitest";

import {
  caughtUpLabel,
  countdownTo,
  daysUntil,
  formatAirDate,
  formatWatchedDate,
  formatAirDateShort,
  formatRuntime,
  formatWatchTime,
  movieMetaLine,
  progressPercent,
  relativeAirDate,
  showMetaLine,
} from "@/lib/format";

afterEach(() => {
  vi.useRealTimers();
});

describe("formatAirDate", () => {
  it("formats an ISO instant as a plain date", () => {
    expect(formatAirDate("2026-07-30T04:00:00.000Z")).toBe("30 Jul 2026");
  });

  it("uses the UTC calendar day regardless of the machine's timezone", () => {
    // Air dates are stored as midnight US Eastern. Formatting in local time
    // would show the previous day for anyone west of UTC.
    expect(formatAirDate("2026-01-15T05:00:00.000Z")).toBe("15 Jan 2026");
  });

  it("falls back to TBA for missing or unparseable input", () => {
    expect(formatAirDate(null)).toBe("TBA");
    expect(formatAirDate("")).toBe("TBA");
    expect(formatAirDate("not a date")).toBe("TBA");
  });
});

describe("formatWatchedDate", () => {
  it("uses the app-time (US Eastern) day for an evening watch", () => {
    // 21:30 EDT on 1 Oct is 01:30Z on 2 Oct.
    expect(formatWatchedDate("2026-10-02T01:30:00Z")).toBe("1 Oct 2026");
  });

  it("keeps the day for a mid-day instant", () => {
    expect(formatWatchedDate("2026-03-14T12:00:00Z")).toBe("14 Mar 2026");
  });

  it("falls back to TBA like formatAirDate", () => {
    expect(formatWatchedDate(null)).toBe("TBA");
    expect(formatWatchedDate(undefined)).toBe("TBA");
    expect(formatWatchedDate("")).toBe("TBA");
    expect(formatWatchedDate("not a date")).toBe("TBA");
  });
});

describe("formatAirDateShort", () => {
  it("drops the year for dates in the current year", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(formatAirDateShort("2026-08-06T04:00:00.000Z")).toBe("6 Aug");
  });

  it("keeps the year for other years", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(formatAirDateShort("2025-08-06T04:00:00.000Z")).toBe("6 Aug 2025");
  });
});

describe("daysUntil", () => {
  it("counts whole days ahead", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(daysUntil("2026-08-01T04:00:00.000Z")).toBe(3);
  });

  it("floors at zero for dates in the past", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(daysUntil("2026-07-01T04:00:00.000Z")).toBe(0);
  });

  it("stays on Eastern's calendar day, not UTC's, in the evening rollover window", () => {
    // 2026-08-27T23:00:00-04:00 EDT is already 2026-08-28T03:00:00Z: the UTC
    // calendar day has rolled over to the 28th while it's still the 27th in
    // Eastern, which is the zone air dates are anchored to. An episode airing
    // at Eastern midnight on the 28th is still a day away, not "today".
    vi.setSystemTime(new Date("2026-08-28T03:00:00.000Z"));

    expect(daysUntil("2026-08-28T04:00:00.000Z")).toBe(1);
  });
});

describe("relativeAirDate", () => {
  it("says Today for an air date later the same day", () => {
    vi.setSystemTime(new Date("2026-07-30T12:00:00.000Z"));

    expect(relativeAirDate("2026-07-30T04:00:00.000Z")).toBe("Today");
  });

  it("says Tomorrow one day out", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(relativeAirDate("2026-07-30T04:00:00.000Z")).toBe("Tomorrow");
  });

  it("counts days within the coming week", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(relativeAirDate("2026-08-01T04:00:00.000Z")).toBe("In 3 days");
  });

  it("switches to a plain date beyond a week", () => {
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));

    expect(relativeAirDate("2026-08-20T04:00:00.000Z")).toBe("20 Aug");
  });
});

describe("showMetaLine", () => {
  const base = {
    firstAirDate: new Date("2007-07-19T04:00:00.000Z"),
    lastAirDate: new Date("2015-05-17T04:00:00.000Z"),
    showStatus: "Ended",
    network: "AMC",
    genres: "Drama",
  };

  it("closes the range for an ended show, without saying so twice", () => {
    // "2007–2015" already means ended; repeating it adds nothing.
    expect(showMetaLine(base)).toBe("2007–2015 · AMC · Drama");
  });

  it("uses –present for a returning show rather than its latest episode year", () => {
    // lastAirDate is just the most recent episode, not an end date; printing it
    // as one would say a running show had finished.
    expect(
      showMetaLine({
        ...base,
        firstAirDate: new Date("2022-08-21T04:00:00.000Z"),
        showStatus: "Returning Series",
        network: "HBO",
      }),
    ).toBe("2022–present · HBO · Drama");
  });

  it("keeps Canceled, which a date range cannot express", () => {
    // "ended in 2015" and "cancelled in 2015" are different facts.
    expect(showMetaLine({ ...base, showStatus: "Canceled" })).toBe(
      "2007–2015 · Canceled · AMC · Drama",
    );
  });

  it("collapses a single-year run to one year", () => {
    expect(
      showMetaLine({
        ...base,
        lastAirDate: new Date("2007-12-01T05:00:00.000Z"),
      }),
    ).toBe("2007 · AMC · Drama");
  });

  it("omits the years for a show that hasn't aired", () => {
    expect(
      showMetaLine({
        ...base,
        firstAirDate: null,
        lastAirDate: null,
        showStatus: "In Production",
      }),
    ).toBe("In Production · AMC · Drama");
  });

  it("reads years in UTC so a 1 January premiere isn't off by one", () => {
    expect(
      showMetaLine({
        ...base,
        firstAirDate: new Date("2010-01-01T05:00:00.000Z"),
        lastAirDate: new Date("2012-01-01T05:00:00.000Z"),
      }),
    ).toBe("2010–2012 · AMC · Drama");
  });

  it("returns null when TMDB gave us nothing", () => {
    expect(
      showMetaLine({
        firstAirDate: null,
        lastAirDate: null,
        showStatus: null,
        network: null,
        genres: null,
      }),
    ).toBeNull();
  });
});

describe("caughtUpLabel", () => {
  it("distinguishes a finished series from being merely up to date", () => {
    expect(caughtUpLabel("Ended")).toBe("Series finished");
    expect(caughtUpLabel("Canceled")).toBe("Series finished");
    expect(caughtUpLabel("Returning Series")).toBe("Caught up");
    expect(caughtUpLabel(null)).toBe("Caught up");
  });
});

describe("progressPercent", () => {
  it("rounds to a whole percent", () => {
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(2, 3)).toBe(67);
    expect(progressPercent(3, 3)).toBe(100);
  });

  it("is 0 when nothing has aired, rather than NaN", () => {
    // The reason this is shared rather than written at each call site. A show
    // added from a search result before its premiere has 0 aired episodes, and
    // `0 / 0` reaches a progress bar as `width: NaN%` — which renders as an
    // empty bar and fails nowhere a test would catch.
    expect(progressPercent(0, 0)).toBe(0);
    expect(Number.isNaN(progressPercent(0, 0))).toBe(false);
  });
});

describe("formatRuntime", () => {
  it("keeps a sub-hour episode in minutes", () => {
    expect(formatRuntime(49)).toBe("49m");
  });

  it("splits a longer one, and drops a zero remainder", () => {
    expect(formatRuntime(95)).toBe("1h 35m");
    expect(formatRuntime(120)).toBe("2h");
  });
});

describe("formatWatchTime", () => {
  it("stays in minutes under an hour, including nothing at all", () => {
    expect(formatWatchTime(0)).toBe("0m");
    expect(formatWatchTime(45)).toBe("45m");
  });

  it("drops to whole hours past one, with a thousands separator", () => {
    expect(formatWatchTime(60)).toBe("1h");
    expect(formatWatchTime(18_759)).toBe("312h");
    expect(formatWatchTime(72_240)).toBe("1,204h");
  });
});

describe("countdownTo", () => {
  // The caught-up card's pill. Coarser than relativeAirDate on purpose: it
  // sits beside the full date, so what it adds is scale, not precision.
  function at(now: string) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
  }

  it("names today and tomorrow rather than counting them", () => {
    at("2026-07-29T12:00:00.000Z");
    expect(countdownTo("2026-07-29T04:00:00.000Z")).toBe("Airs today");
    expect(countdownTo("2026-07-30T04:00:00.000Z")).toBe("Airs tomorrow");
  });

  it("counts days up to a fortnight", () => {
    at("2026-07-29T12:00:00.000Z");
    expect(countdownTo("2026-08-05T04:00:00.000Z")).toBe("In 7 days");
    expect(countdownTo("2026-08-11T04:00:00.000Z")).toBe("In 13 days");
  });

  it("switches to weeks at a fortnight, not before", () => {
    // The boundary is the whole point of the scale — a fortnight reported as
    // "In 14 days" is the units failing to change where they were meant to.
    at("2026-07-29T12:00:00.000Z");
    expect(countdownTo("2026-08-12T04:00:00.000Z")).toBe("In 2 weeks");
  });

  it("switches to months at two, not before", () => {
    at("2026-07-29T12:00:00.000Z");
    // 59 days out is still weeks; 60 is months.
    expect(countdownTo("2026-09-25T04:00:00.000Z")).toBe("In 8 weeks");
    expect(countdownTo("2026-09-27T04:00:00.000Z")).toBe("In 2 months");
  });

  it("handles a date well over a year out", () => {
    at("2026-07-29T12:00:00.000Z");
    expect(countdownTo("2027-09-21T04:00:00.000Z")).toBe("In 14 months");
  });
});

describe("movieMetaLine", () => {
  it("joins what is known, reading the year in UTC", () => {
    const releaseDate = new Date("2019-01-01T05:00:00.000Z");

    expect(movieMetaLine({ releaseDate, runtime: 95, genres: "Drama" })).toBe(
      "2019 · 1h 35m · Drama",
    );
    expect(movieMetaLine({ releaseDate: null, runtime: null, genres: "Drama" })).toBe("Drama");
    expect(
      movieMetaLine({ releaseDate: new Date("nope"), runtime: 0, genres: null }),
    ).toBeNull();
  });
});
