// Country and region helpers. Search Console reports countries as lowercase
// ISO 3166 alpha-3 ("gbr"), GA4 as alpha-2 ("GB"); everything here is keyed
// by alpha-2 so the two line up.

import countryConfig from '../../config/countries.json' with { type: 'json' };

export const REGIONS = countryConfig.regions;
const byIso3 = new Map(countryConfig.countries.map((c) => [c.iso3.toLowerCase(), c]));
const byIso2 = new Map(countryConfig.countries.map((c) => [c.iso2.toUpperCase(), c]));

/** { iso2, iso3, name, region } for a GSC (alpha-3) or GA4 (alpha-2) code, or null. */
export function countryFor(code) {
  const c = String(code || '');
  return c.length === 3 ? byIso3.get(c.toLowerCase()) || null : byIso2.get(c.toUpperCase()) || null;
}

/**
 * The geo keys one country's traffic counts toward: everything, its region,
 * and the country itself when it is broken out on its own.
 */
export function geoKeysFor(code, breakout) {
  const c = countryFor(code);
  const keys = ['all'];
  if (!c) return keys;
  if (c.region && c.region !== 'other') keys.push(c.region);
  const k = c.iso2.toLowerCase();
  if (breakout.has(k)) keys.push(k);
  return keys;
}

/**
 * Countries to break out individually: the top `overall` by clicks, then more
 * EMEA countries until `emeaMin` of them are in, capped at `max`.
 */
export function pickBreakout(rows, { overall = 10, emeaMin = 8, max = 16 } = {}) {
  const ranked = rows
    .map((r) => ({ c: countryFor(r.code), clicks: r.clicks }))
    .filter((r) => r.c)
    .sort((a, b) => b.clicks - a.clicks);
  const picked = [];
  for (const r of ranked.slice(0, overall)) picked.push(r.c);
  for (const r of ranked) {
    if (picked.length >= max || picked.filter((c) => c.region === 'emea').length >= emeaMin) break;
    if (r.c.region === 'emea' && !picked.includes(r.c)) picked.push(r.c);
  }
  return picked.slice(0, max);
}

/** Search Console country regex for a set of countries (alpha-3, anchored). */
export const gscCountryRegex = (countries) => `^(${countries.map((c) => c.iso3.toLowerCase()).join('|')})$`;
export const countriesInRegion = (region) => countryConfig.countries.filter((c) => c.region === region);

/**
 * Zero-run encoding for the daily arrays: runs of zeros become one negative
 * number (-5 = five zeros). Country files are mostly zeros, so this keeps them
 * small; the page decodes them on load.
 */
export function encodeZeros(arr) {
  const out = [];
  let z = 0;
  for (const v of arr) {
    if (v === 0) z += 1;
    else {
      if (z) out.push(-z);
      z = 0;
      out.push(v);
    }
  }
  if (z) out.push(-z);
  return out;
}
export function decodeZeros(arr) {
  const out = [];
  for (const v of arr) {
    if (v < 0) for (let i = 0; i < -v; i++) out.push(0);
    else out.push(v);
  }
  return out;
}
