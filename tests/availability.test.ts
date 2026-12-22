import { describe, expect, it } from "vitest";

import { whereToWatch } from "@/lib/availability";

const country = (code: string, ids: number[]) => ({
  code,
  flatrate: ids.map((id) => ({ id })),
  free: [],
});
const COUNTRIES = [country("BE", [8]), country("FR", [9]), country("GB", [8])];
const REGIONS = [{ code: "FR", name: "France" }];
const ask = (
  settings: { country: string | null; providerIds: string | null },
  requested?: string | string[],
) => whereToWatch(COUNTRIES, REGIONS, settings, requested);

describe("whereToWatch", () => {
  it("measures 'elsewhere' from home, whatever country is being browsed", () => {
    const mine = { country: "FR", providerIds: "8" };

    for (const requested of [undefined, "GB", "BE"]) {
      expect(ask(mine, requested).elsewhere.map((c) => c.code)).toEqual(["BE", "GB"]);
    }
    expect(ask(mine, "GB").selected?.code).toBe("GB");
  });

  it("points nowhere else when home has it, or no home is set", () => {
    expect(ask({ country: "BE", providerIds: "8" }, "FR").elsewhere).toEqual([]);
    expect(ask({ country: null, providerIds: "8" })).toMatchObject({
      elsewhere: [],
      homeUnavailable: null,
      selected: { code: "BE" },
    });
  });

  it("names countries, falling back to the code", () => {
    expect(ask({ country: "ES", providerIds: null })).toMatchObject({
      options: [
        { code: "BE", name: "BE" },
        { code: "FR", name: "France" },
        { code: "GB", name: "GB" },
      ],
      homeUnavailable: { code: "ES", name: "ES" },
    });
  });
});
