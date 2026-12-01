// Product matching and reporting-window helpers. Kept separate from the
// fetcher so they can be unit-tested without Google credentials.

/** Product key for a product page path ("products/auditor/sql-server"), or null. */
export function productForPath(key, products) {
  for (const p of products) {
    for (const s of p.paths) {
      const base = `products/${s}`.toLowerCase();
      if (key === base || key.startsWith(`${base}/`)) return p.key;
    }
    for (const l of p.legacyPaths || []) {
      if (key === l.toLowerCase()) return p.key;
    }
  }
  return null;
}

/** Month key "YYYY-MM" for a "YYYY-MM-DD" or "YYYYMMDD"/"YYYYMM" date string. */
export function monthOf(date) {
  const s = date.includes('-') ? date : `${date.slice(0, 4)}-${date.slice(4, 6)}`;
  return s.slice(0, 7);
}

/** First and last day of a "YYYY-MM" month. */
export function monthBounds(m) {
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m}-01`, end: `${m}-${String(last).padStart(2, '0')}` };
}

/**
 * The reporting window: every complete calendar month whose last day is at
 * least `lagDays` old, going back `months` months. Search Console keeps ~16
 * months, so 15 is the most that is reliably complete at the far end.
 */
export function reportWindow(now, { months = 15, lagDays = 3 } = {}) {
  const settled = new Date(now.getTime() - lagDays * 86400000);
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

export const METRIC_KEYS = ['clicks', 'impressions', 'sessions', 'engagedSessions', 'keyEvents'];
export const emptyBucket = () => Object.fromEntries(METRIC_KEYS.map((k) => [k, 0]));

export function emptyMonth(m) {
  return { m, pages: emptyBucket(), content: emptyBucket(), demandClicks: 0, demandImpressions: 0 };
}

// ---------- page groups ----------
//
// Search Console and GA4 can't be asked "which product is this page?", so the
// pipeline asks the reverse: for each group of pages that share the same
// product(s), bucket and content type, give me daily totals. A group becomes
// one or more regex filters, short enough for the APIs to accept.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Groups from the product config and the Sanity content map.
 * Each group: { id, bucket: 'pages'|'content', type, weights: {productKey: w}, frags: [regex fragments] }.
 */
export function buildGroups(products, contentMap) {
  const groups = [];
  for (const p of products) {
    const frags = [`products/(${p.paths.map(escapeRe).join('|')})(/[^?#]*)?`];
    for (const l of p.legacyPaths || []) frags.push(escapeRe(l.toLowerCase()));
    groups.push({ id: `pages:${p.key}`, bucket: 'pages', type: 'products', weights: { [p.key]: 1 }, frags });
  }
  const byKey = new Map();
  for (const [path, c] of contentMap) {
    const keys = Object.keys(c.products).sort();
    const id = `content:${keys.join('+')}:${c.type}`;
    if (!byKey.has(id)) byKey.set(id, { id, bucket: 'content', type: c.type, weights: c.products, frags: [] });
    byKey.get(id).frags.push(escapeRe(path));
  }
  return groups.concat([...byKey.values()]);
}

/** Splits fragments into chunks whose joined length stays under `maxLen`. */
export function chunkFrags(frags, maxLen = 2500) {
  const chunks = [];
  let cur = [];
  let len = 0;
  for (const f of frags) {
    if (cur.length && len + f.length + 1 > maxLen) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(f);
    len += f.length + 1;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

const LANG = '([a-z]{2}(-[a-z]{2})?/)?';
/** Search Console `page` regex (full URL, case-insensitive). */
export const gscRegex = (frags) => `(?i)^https?://[^/]+/${LANG}(${frags.join('|')})/?$`;
/** GA4 `landingPage` regex (path only). */
export const ga4Regex = (frags) => `^/${LANG}(${frags.join('|')})/?$`;

/** Every date "YYYY-MM-DD" from start to end inclusive. */
export function dayRange(start, end) {
  const out = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d = new Date(d.getTime() + 86400000)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Daily data window: from `days` before the settled end date (today minus lag). */
export function dailyWindow(now, { days = 480, lagDays = 3 } = {}) {
  const end = new Date(now.getTime() - lagDays * 86400000);
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

/** Date presets the page offers, ending on the window's last day. */
export const PRESETS = [
  { key: 'd30', label: 'Last 30 days', days: 30 },
  { key: 'd90', label: 'Last 90 days', days: 90 },
  { key: 'd180', label: 'Last 6 months', days: 182 },
  { key: 'd365', label: 'Last 12 months', days: 365 },
];

/** { start, end } for a preset, plus the equal-length period before it. */
export function presetRange(end, days) {
  const e = new Date(`${end}T00:00:00Z`);
  const iso = (d) => d.toISOString().slice(0, 10);
  const start = new Date(e.getTime() - (days - 1) * 86400000);
  const prevEnd = new Date(start.getTime() - 86400000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86400000);
  return { start: iso(start), end, prevStart: iso(prevStart), prevEnd: iso(prevEnd) };
}
