// URL and query matching for the product report. Kept separate from the
// fetcher so the regexes can be unit-tested without Google credentials.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Search Console `page` regex (RE2, partial match against the full URL).
 * Matches /<any-lang>/products/<slug>/... plus any pre-migration paths.
 */
export function gscPageRegex(product) {
  const parts = [`/products/(${product.paths.map(escapeRe).join('|')})(/|$)`];
  if (product.legacyPaths?.length) {
    parts.push(`netwrix\\.com/(${product.legacyPaths.map(escapeRe).join('|')})($|\\?)`);
  }
  return parts.join('|');
}

/**
 * GA4 `landingPage` regex. GA4 reports the path only (no host, no query string).
 */
export function ga4LandingRegex(product) {
  const parts = [`^/([a-z]{2}(-[a-z]{2})?/)?products/(${product.paths.map(escapeRe).join('|')})(/|$)`];
  if (product.legacyPaths?.length) {
    parts.push(`^/(${product.legacyPaths.map(escapeRe).join('|')})$`);
  }
  return parts.join('|');
}

/** Month key "YYYY-MM" for a "YYYY-MM-DD" or "YYYYMMDD" date string. */
export function monthOf(date) {
  const s = date.includes('-') ? date : `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  return s.slice(0, 7);
}

/**
 * The reporting window: every complete calendar month whose last day is at
 * least `lagDays` old, going back `months` months. Search Console keeps ~16
 * months, so 15 is the most that is reliably complete at the far end.
 */
export function reportWindow(now, { months = 15, lagDays = 3 } = {}) {
  const settled = new Date(now.getTime() - lagDays * 86400000);
  // First day of the month *after* the last complete one.
  let endExclusive = new Date(Date.UTC(settled.getUTCFullYear(), settled.getUTCMonth(), 1));
  const lastDayOfThatMonth = new Date(Date.UTC(settled.getUTCFullYear(), settled.getUTCMonth() + 1, 0));
  if (settled.getUTCDate() === lastDayOfThatMonth.getUTCDate()) {
    endExclusive = new Date(Date.UTC(settled.getUTCFullYear(), settled.getUTCMonth() + 1, 1));
  }
  const end = new Date(endExclusive.getTime() - 86400000);
  const start = new Date(Date.UTC(endExclusive.getUTCFullYear(), endExclusive.getUTCMonth() - months, 1));
  const monthKeys = [];
  for (let d = new Date(start); d < endExclusive; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    monthKeys.push(d.toISOString().slice(0, 7));
  }
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), months: monthKeys };
}

export function emptyMonth(m) {
  return {
    m,
    clicks: 0,
    impressions: 0,
    position: null,
    sessions: 0,
    engagedSessions: 0,
    keyEvents: 0,
    demandClicks: 0,
    demandImpressions: 0,
  };
}
