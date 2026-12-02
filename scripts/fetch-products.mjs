#!/usr/bin/env node
// Organic growth by product. Writes DAILY series per product so the page can
// offer any period, split into:
//
//   pages    the product's own pages: everything under /<lang>/products/<product>/
//   content  associated content: blogs, guides, webinars, free tools and other
//            pages tagged with the product in Sanity (read live each run)
//   demand   Search Console clicks/impressions for queries naming the product
//   ai       GA4 sessions referred by AI assistants (ChatGPT, Perplexity, ...)
//
// ...and by geography: one file for everything (public/data/products.json),
// one per region (EMEA, North America, LATAM, APAC) and one per broken-out
// country (public/data/geo/<key>.json). Plus per-page "top pages" lists for
// each date preset and geography.
//
// Env: GOOGLE_SERVICE_ACCOUNT_KEY, GA4_PROPERTY_ID, GSC_SITE_URL.

import { google } from 'googleapis';
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import productConfig from '../config/products.json' with { type: 'json' };
import site from '../config/site.json' with { type: 'json' };
import { productForPath, buildGroups, chunkFrags, gscRegex, ga4Regex, dayRange, dailyWindow, PRESETS, presetRange } from './lib/products.mjs';
import { fetchTaggedContent, buildContentMap, pathKey, isProductPath, contentTypeLabel } from './lib/sanity.mjs';
import { AI_ASSISTANTS, AI_SOURCE_REGEX, aiAssistantFor } from './lib/ai.mjs';
import { REGIONS, countryFor, geoKeysFor, pickBreakout, gscCountryRegex, countriesInRegion, encodeZeros } from './lib/geo.mjs';
import { createLimiter } from './lib/pLimit.mjs';
import { createCache, segmented } from './lib/cache.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'public', 'data');
const CACHE_DIR = path.join(__dirname, '..', '.cache', 'api');
// Search Console's load quota is the tight one; GA4 tolerates more.
const gscLimit = createLimiter(Number(process.env.GSC_CONCURRENCY || 2));
const ga4Limit = createLimiter(Number(process.env.GA4_CONCURRENCY || 4));
const REQUIRED_ENV = ['GOOGLE_SERVICE_ACCOUNT_KEY', 'GA4_PROPERTY_ID', 'GSC_SITE_URL'];
const TOP_PAGES = 10;
const products = productConfig.products;

function loadCredentials(raw) {
  for (const candidate of [raw, Buffer.from(raw, 'base64').toString('utf8')]) {
    try {
      const c = JSON.parse(candidate);
      if (c.client_email && c.private_key) return c;
    } catch {
      /* try next */
    }
  }
  throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY is not valid service-account JSON (raw or base64).');
}

const isoDate = (yyyymmdd) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries quota and transient errors with backoff; everything else fails fast. */
async function withRetry(fn, label) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String(err.message || err);
      const retryable = /quota|exhausted|rate|429|50[0234]|server error|backend|deadline|unavailable|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg);
      if (!retryable || attempt >= 8) throw err;
      // Load-quota errors clear on Google's side within minutes, not seconds.
      const base = /load quota/i.test(msg) ? 30000 : 5000;
      const wait = Math.min(300000, base * 2 ** attempt);
      console.warn(`[products] ${label}: ${msg.replace(/\s+/g, ' ').slice(0, 120)} - retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

// ---------- Search Console ----------

/** Rows for any dimensions, all pages of results. */
async function gscQuery(webmasters, siteUrl, { start, end }, dimensions, filters = []) {
  const rows = [];
  for (let startRow = 0; ; startRow += 25000) {
    const { data } = await withRetry(
      () =>
        gscLimit(() => webmasters.searchanalytics.query({
          siteUrl,
          requestBody: {
            startDate: start,
            endDate: end,
            dimensions,
            ...(filters.length ? { dimensionFilterGroups: [{ filters }] } : {}),
            rowLimit: 25000,
            startRow,
          },
        })),
      'gsc'
    );
    const batch = data.rows || [];
    rows.push(...batch.map((r) => ({ keys: r.keys, clicks: r.clicks || 0, impressions: r.impressions || 0 })));
    if (batch.length < 25000) break;
  }
  return rows;
}

// ---------- GA4 ----------

let keyEventMetric = 'keyEvents';

/**
 * Organic Search OR AI-assistant sessions by the given dimensions. Optional
 * landing-page regex and country (alpha-2) list.
 */
async function ga4Traffic(client, propertyId, { start, end }, dims, { landingRegex, countryIds } = {}) {
  const expressions = [
    {
      orGroup: {
        expressions: [
          { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'Organic Search' } } },
          { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_SOURCE_REGEX, caseSensitive: false } } },
        ],
      },
    },
  ];
  if (landingRegex) expressions.push({ filter: { fieldName: 'landingPage', stringFilter: { matchType: 'FULL_REGEXP', value: landingRegex, caseSensitive: false } } });
  if (countryIds) expressions.push({ filter: { fieldName: 'countryId', inListFilter: { values: countryIds } } });
  const request = (metric, offset) =>
    client.runReport({
      property: `properties/${propertyId}`,
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: [...dims, 'sessionDefaultChannelGroup', 'sessionSource'].map((name) => ({ name })),
      metrics: [{ name: 'sessions' }, { name: metric }],
      dimensionFilter: { andGroup: { expressions } },
      limit: 100000,
      offset,
    });
  const rows = [];
  for (let offset = 0; ; offset += 100000) {
    let response;
    try {
      [response] = await withRetry(() => ga4Limit(() => request(keyEventMetric, offset)), 'ga4');
    } catch (err) {
      if (keyEventMetric !== 'keyEvents' || !/keyEvents/i.test(err.message)) throw err;
      console.warn('[products] keyEvents metric rejected; falling back to conversions.');
      keyEventMetric = 'conversions';
      [response] = await withRetry(() => ga4Limit(() => request(keyEventMetric, offset)), 'ga4');
    }
    for (const r of response.rows || []) {
      const v = r.dimensionValues.map((x) => x.value);
      const [sessions, keyEvents] = r.metricValues.map((x) => Number(x.value) || 0);
      const ai = aiAssistantFor(v[dims.length + 1]);
      const organic = v[dims.length] === 'Organic Search' && !ai;
      if (!ai && !organic) continue;
      rows.push({ dims: v.slice(0, dims.length), ai, sessions, keyEvents });
    }
    if ((response.rows || []).length < 100000) break;
  }
  return rows;
}

// ---------- series ----------

const zeros = (n) => new Array(n).fill(0);
function newSeries(n) {
  const bucket = () => ({ clicks: zeros(n), impressions: zeros(n), sessions: zeros(n), keyEvents: zeros(n), aiKeyEvents: zeros(n), ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, zeros(n)])) });
  return { pages: bucket(), content: bucket(), demand: { clicks: zeros(n), impressions: zeros(n) }, types: {} };
}
const newSiteSeries = (n) => ({ clicks: zeros(n), sessions: zeros(n), keyEvents: zeros(n), ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, zeros(n)])) });

/** Rounds every daily array and zero-run encodes it for the output file. */
const pack = (o) => (Array.isArray(o) ? encodeZeros(o.map((v) => Math.round(v))) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, pack(v)])));

/** Runs fn over a group's regex chunks, halving a chunk the API rejects. */
async function perChunk(frags, fn, label) {
  const run = async (part) => {
    try {
      return await fn(part);
    } catch (err) {
      if (part.length > 1 && /regex|regular expression|too long|invalid argument|\b400\b/i.test(err.message) && !/quota|server error|50\d/i.test(err.message)) {
        const mid = Math.ceil(part.length / 2);
        return [...(await run(part.slice(0, mid))), ...(await run(part.slice(mid)))];
      }
      throw new Error(`${label}: ${err.message}`);
    }
  };
  const out = [];
  for (const c of chunkFrags(frags)) out.push(...(await run(c)));
  return out;
}

async function main() {
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
  if (missing.length) {
    console.warn(`[products] Skipping - missing env vars: ${missing.join(', ')}. Leaving data untouched.`);
    return;
  }
  const credentials = loadCredentials(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
  const propertyId = process.env.GA4_PROPERTY_ID;
  const siteUrl = process.env.GSC_SITE_URL;
  const now = new Date();
  const win = dailyWindow(now);
  const days = dayRange(win.start, win.end);
  const dayIdx = new Map(days.map((d, i) => [d, i]));
  const n = days.length;
  console.log(`[products] Window ${win.start}..${win.end} (${n} days)`);

  // Sanity first: if it's unreachable the report would silently lose all
  // associated content, so stop and keep yesterday's files instead.
  const { docs, excludedTaxIds } = await fetchTaggedContent(productConfig.sanity);
  const { map: contentMap, unmappedTax } = buildContentMap(docs, products, excludedTaxIds);
  const groups = buildGroups(products, contentMap);
  console.log(`[products] Sanity: ${docs.length} tagged documents, ${contentMap.size} content pages, ${groups.length} page groups.`);

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
  });
  await auth.authorize();
  const webmasters = google.searchconsole({ version: 'v1', auth });
  const ga4 = new BetaAnalyticsDataClient({ credentials });
  const limit = createLimiter(Number(process.env.FETCH_CONCURRENCY || 6));
  const cache = createCache(CACHE_DIR);
  // Long ranges are fetched month by month so settled months come from the cache.
  const gscSeg = (key, dims, filters) => segmented(cache, `gsc|${siteUrl}|${dims}|${JSON.stringify(filters)}|${key}`, win, now, (seg) => gscQuery(webmasters, siteUrl, seg, dims, filters));
  const ga4Seg = (key, dims, opts = {}) => segmented(cache, `ga4|${propertyId}|${dims}|${JSON.stringify(opts)}|${key}`, win, now, (seg) => ga4Traffic(ga4, propertyId, seg, dims, opts));

  // Which countries get their own view: the biggest markets by organic clicks
  // over the last 12 months, with enough EMEA countries for the EMEA focus.
  const yearRange = presetRange(win.end, 365);
  const countryTotals = await gscQuery(webmasters, siteUrl, { start: yearRange.start, end: yearRange.end }, ['country']);
  const breakoutCountries = pickBreakout(countryTotals.map((r) => ({ code: r.keys[0], clicks: r.clicks })));
  const breakout = new Set(breakoutCountries.map((c) => c.iso2.toLowerCase()));
  const geos = [
    { key: 'all', label: 'All regions', type: 'all' },
    ...REGIONS.map((r) => ({ key: r.key, label: r.label, type: 'region' })),
    ...breakoutCountries.map((c) => ({ key: c.iso2.toLowerCase(), label: c.name, type: 'country', region: c.region })),
  ];
  console.log(`[products] Countries broken out: ${breakoutCountries.map((c) => c.iso2).join(', ')}`);

  const series = new Map(geos.map((g) => [g.key, new Map(products.map((p) => [p.key, newSeries(n)]))]));
  const siteSeries = new Map(geos.map((g) => [g.key, newSiteSeries(n)]));
  const typeArr = (s, label) => s.types[label] || (s.types[label] = zeros(n));

  // 1. Each page group: daily Search Console + daily GA4 organic/AI, by country.
  let done = 0;
  await Promise.all(
    groups.map((g) =>
      limit(async () => {
        const gsc = await perChunk(
          g.frags,
          (c) => gscSeg('group', ['date', 'country'], [{ dimension: 'page', operator: 'includingRegex', expression: gscRegex(c) }]),
          `gsc ${g.id}`
        );
        const ga = await perChunk(g.frags, (c) => ga4Seg('group', ['date', 'countryId'], { landingRegex: ga4Regex(c) }), `ga4 ${g.id}`);
        const label = g.bucket === 'content' ? contentTypeLabel(g.type) : null;
        for (const r of gsc) {
          const i = dayIdx.get(r.keys[0]);
          if (i === undefined) continue;
          for (const geo of geoKeysFor(r.keys[1], breakout)) {
            const byProduct = series.get(geo);
            for (const [pk, w] of Object.entries(g.weights)) {
              const s = byProduct.get(pk);
              s[g.bucket].clicks[i] += r.clicks * w;
              s[g.bucket].impressions[i] += r.impressions * w;
              if (label) typeArr(s, label)[i] += r.clicks * w;
            }
          }
        }
        for (const r of ga) {
          const i = dayIdx.get(isoDate(r.dims[0]));
          if (i === undefined) continue;
          for (const geo of geoKeysFor(r.dims[1], breakout)) {
            const byProduct = series.get(geo);
            for (const [pk, w] of Object.entries(g.weights)) {
              const b = byProduct.get(pk)[g.bucket];
              if (r.ai) {
                b.ai[r.ai][i] += r.sessions * w;
                b.aiKeyEvents[i] += r.keyEvents * w;
              } else {
                b.sessions[i] += r.sessions * w;
                b.keyEvents[i] += r.keyEvents * w;
              }
            }
          }
        }
        done += 1;
        if (done % 20 === 0) console.log(`[products] ${done}/${groups.length} page groups fetched`);
      })
    )
  );

  // 2. Demand per product and site totals, by country.
  await Promise.all([
    ...products.map((p) =>
      p.demand
        ? limit(async () => {
            const rows = await gscSeg('demand', ['date', 'country'], [{ dimension: 'query', operator: 'includingRegex', expression: p.demand }]);
            for (const r of rows) {
              const i = dayIdx.get(r.keys[0]);
              if (i === undefined) continue;
              for (const geo of geoKeysFor(r.keys[1], breakout)) {
                const d = series.get(geo).get(p.key).demand;
                d.clicks[i] += r.clicks;
                d.impressions[i] += r.impressions;
              }
            }
          })
        : null
    ),
    limit(async () => {
      for (const r of await gscSeg('site', ['date', 'country'], [])) {
        const i = dayIdx.get(r.keys[0]);
        if (i !== undefined) for (const geo of geoKeysFor(r.keys[1], breakout)) siteSeries.get(geo).clicks[i] += r.clicks;
      }
    }),
    limit(async () => {
      for (const r of await ga4Seg('site', ['date', 'countryId'])) {
        const i = dayIdx.get(isoDate(r.dims[0]));
        if (i === undefined) continue;
        for (const geo of geoKeysFor(r.dims[1], breakout)) {
          const s = siteSeries.get(geo);
          if (r.ai) s.ai[r.ai][i] += r.sessions;
          else {
            s.sessions[i] += r.sessions;
            s.keyEvents[i] += r.keyEvents;
          }
        }
      }
    }),
  ]);
  console.log('[products] Demand and site totals done.');

  // 3. Top pages per preset and geography.
  const classify = (page) => {
    const key = pathKey(page);
    if (isProductPath(key) || productForPath(key, products)) {
      const p = productForPath(key, products);
      return p ? { key, kind: 'Product page', weights: { [p]: 1 } } : null;
    }
    const c = contentMap.get(key);
    return c ? { key, kind: contentTypeLabel(c.type), weights: c.products } : null;
  };
  const geoFilter = (geo) => {
    if (geo.type === 'all') return { gsc: [], ga4: undefined };
    const list = geo.type === 'region' ? countriesInRegion(geo.key) : [countryFor(geo.key)];
    return {
      gsc: [{ dimension: 'country', operator: geo.type === 'region' ? 'includingRegex' : 'equals', expression: geo.type === 'region' ? gscCountryRegex(list) : list[0].iso3.toLowerCase() }],
      ga4: list.map((c) => c.iso2),
    };
  };
  const topPages = new Map(geos.map((g) => [g.key, Object.fromEntries(products.map((p) => [p.key, {}]))]));
  // Page-level queries are Search Console's most expensive kind, so the
  // per-page lists cover All and the regions; countries get series and totals.
  await Promise.all(
    geos.filter((g) => g.type !== 'country').flatMap((geo) =>
      PRESETS.map((preset) =>
        limit(async () => {
          const r = presetRange(win.end, preset.days);
          const f = geoFilter(geo);
          const [cur, prev, ga] = await Promise.all([
            gscQuery(webmasters, siteUrl, { start: r.start, end: r.end }, ['page'], f.gsc),
            gscQuery(webmasters, siteUrl, { start: r.prevStart, end: r.prevEnd }, ['page'], f.gsc),
            ga4Traffic(ga4, propertyId, { start: r.start, end: r.end }, ['landingPage'], { countryIds: f.ga4 }),
          ]);
          const stats = new Map(products.map((p) => [p.key, new Map()]));
          const stat = (pk, cls) => {
            const m = stats.get(pk);
            if (!m.has(cls.key)) m.set(cls.key, { path: cls.key, kind: cls.kind, clicks: 0, clicksPrev: 0, sessions: 0, aiSessions: 0 });
            return m.get(cls.key);
          };
          for (const row of cur) {
            const cls = classify(row.keys[0]);
            if (cls) for (const [pk, w] of Object.entries(cls.weights)) stat(pk, cls).clicks += row.clicks * w;
          }
          for (const row of prev) {
            const cls = classify(row.keys[0]);
            if (cls) for (const [pk, w] of Object.entries(cls.weights)) stat(pk, cls).clicksPrev += row.clicks * w;
          }
          for (const row of ga) {
            const cls = classify(row.dims[0]);
            if (!cls) continue;
            for (const [pk, w] of Object.entries(cls.weights)) {
              if (row.ai) stat(pk, cls).aiSessions += row.sessions * w;
              else stat(pk, cls).sessions += row.sessions * w;
            }
          }
          for (const [pk, m] of stats) {
            topPages.get(geo.key)[pk][preset.key] = [...m.values()]
              .filter((s) => s.clicks > 0 || s.aiSessions > 0)
              .sort((a, b) => b.clicks - a.clicks)
              .slice(0, TOP_PAGES)
              .map((s) => ({ ...s, url: `https://netwrix.com/en/${s.path}/`, clicks: Math.round(s.clicks), clicksPrev: Math.round(s.clicksPrev), sessions: Math.round(s.sessions), aiSessions: Math.round(s.aiSessions) }));
          }
        })
      )
    )
  );
  console.log('[products] Top pages done.');

  // 4. One file per geography. The main file also lists every geography.
  const contentPages = Object.fromEntries(products.map((p) => [p.key, [...contentMap.values()].filter((c) => c.products[p.key]).length]));
  await mkdir(DATA_DIR, { recursive: true });
  await rm(path.join(DATA_DIR, 'geo'), { recursive: true, force: true });
  await mkdir(path.join(DATA_DIR, 'geo'), { recursive: true });
  for (const geo of geos) {
    const result = products.map((p) => ({
      key: p.key,
      label: p.label,
      family: p.family,
      url: `https://netwrix.com/en/products/${p.paths[0]}/`,
      hasLegacyPaths: Boolean(p.legacyPaths?.length),
      contentPages: contentPages[p.key],
      series: pack(series.get(geo.key).get(p.key)),
      topPages: topPages.get(geo.key)[p.key],
    }));
    if (geo.key === 'all') {
      for (const p of products) {
        const s = series.get('all').get(p.key);
        console.log(`[products] ${p.label}: ${Math.round([...s.pages.clicks, ...s.content.clicks].reduce((a, v) => a + v, 0))} clicks over ${n} days`);
      }
    }
    const payload = {
      version: 3,
      encoding: 'zero-runs',
      generatedAt: now.toISOString(),
      sample: false,
      geo,
      migrationDate: site.migrationDate || null,
      start: win.start,
      end: win.end,
      keyEventMetric,
      presets: PRESETS,
      assistants: AI_ASSISTANTS.map(({ key, label }) => ({ key, label })),
      sanity: { documents: docs.length, mappedPaths: contentMap.size, unmappedTaxonomyIds: unmappedTax },
      ...(geo.key === 'all' ? { geos } : {}),
      site: { series: pack(siteSeries.get(geo.key)) },
      products: result,
      errors: [],
    };
    const file = geo.key === 'all' ? path.join(DATA_DIR, 'products.json') : path.join(DATA_DIR, 'geo', `${geo.key}.json`);
    await writeFile(file, JSON.stringify(payload));
  }
  console.log(`[products] Wrote ${geos.length} geography files. Cache: ${JSON.stringify(cache.stats())}.`);
}

main().catch((err) => {
  console.error('[products] Fatal:', err);
  process.exit(1);
});
