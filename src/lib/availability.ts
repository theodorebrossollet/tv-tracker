import {
  coveredAtHome,
  findAlternateCountries,
  parseProviderIds,
} from "@/lib/alternate-countries";
import { pickCountry } from "@/lib/pick-country";

interface Provider {
  id: number;
}

interface CountryLike {
  code: string;
  flatrate: Provider[];
  free: Provider[];
}

/**
 * What a "Where to watch" section says, from TMDB's answer for every country.
 * Shared by the web and the API, so both show the same country first.
 *
 * `requested` is the country being browsed, if any. It is untrusted, and one
 * the title isn't available in falls through to the usual choice.
 */
export function whereToWatch<C extends CountryLike>(
  countries: C[],
  regions: Array<{ code: string; name: string }>,
  settings: { country: string | null; providerIds: string | null },
  requested: string | string[] | undefined,
) {
  const named = (code: string) => ({
    code,
    name: regions.find((region) => region.code === code)?.name ?? code,
  });

  const selected = pickCountry(countries, requested, settings.country);
  const home = settings.country;

  // Measured against the settings country, NOT `selected`. The country
  // switcher is a browsing affordance — "do I already have this at home"
  // doesn't change when you peek at another region, and keying off the browsed
  // country got it wrong both ways: peeking at GB while living in FR listed FR
  // itself as somewhere to VPN to, and a show with no FR listing at all fell
  // back to some arbitrary first country whose coverage then suppressed the
  // section entirely. Undefined when no country is set, which yields nothing.
  const homeCountry = home ?? undefined;
  const providerIds = parseProviderIds(settings.providerIds);
  const elsewhere = coveredAtHome(countries, providerIds, homeCountry)
    ? []
    : findAlternateCountries(countries, providerIds, homeCountry);

  return {
    /** Null when the title isn't listed anywhere. */
    selected: selected ? { ...selected, ...named(selected.code) } : null,
    /** Every country that can be browsed. */
    options: countries.map((country) => named(country.code)),
    /** The settings country, when the title isn't available there. */
    homeUnavailable:
      home && !countries.some((country) => country.code === home)
        ? named(home)
        : null,
    /** Other countries where a service the account has carries the title. */
    elsewhere: elsewhere.map((country) => ({
      ...country,
      ...named(country.code),
    })),
  };
}
