#!/usr/bin/env node
// Organic growth by product. Writes public/data/products.json with DAILY
// series per product (so the page can offer any preset period), split into:
//
//   pages    the product's own pages: everything under /<lang>/products/<product>/
//   content  associated content: blogs, guides, webinars, free tools and other
//            pages tagged with the product in Sanity (read live each run)
//   demand   Search Console clicks/impressions for queries naming the product
//   ai       GA4 sessions referred by AI assistants (ChatGPT, Perplexity, ...)
//
// Plus per-page "top pages" lists for each date preset.
//
// Env: GOOGLE_SERVICE_ACCOUNT_KEY, GA4_PROPERTY_ID, GSC_SITE_URL.

import { google } from 'googleapis';
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import productConfig from '../config/products.json' with { type: 'json' };
import site from '../config/site.json' with { type: 'json' };
import {
  productForPath,
  buildGroups,
  chunkFrags,
  gscRegex,
  ga4Regex,
  dayRange,
  dailyWindow,
  PRESETS,
  presetRange,
} from './lib/products.mjs';
import { fetchTaggedContent, buildContentMap, pathKey, isProductPath, contentTypeLabel } from './lib/sanity.mjs';
import { AI_ASSISTANTS, AI_SOURCE_REGEX, aiAssistantFor } from './lib/ai.mjs';
import { createLimiter } from './lib/pLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(__dirname, '..', 'public', 'data', 'products.json');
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

// ---------- Search Console ----------

async function gscDaily(webmasters, siteUrl, win, filters = []) {
  const { data } = await webmasters.searchanalytics.query({
    siteUrl,
    requestBody: {
      startDate: win.start,
      endDate: win.end,
      dimensions: ['date'],
      ...(filters.length ? { dimensionFilterGroups: [{ filters }] } : {}),
      rowLimit: 25000,
    },
  });
  return (data.rows || []).map((r) => ({ d: r.keys[0], clicks: r.clicks || 0, impressions: r.impressions || 0 }));
}

async function gscByPage(webmasters, siteUrl, start, end) {
  const rows = [];
  for (let startRow = 0; ; startRow += 25000) {
    const { data } = await webmasters.searchanalytics.query({
      siteUrl,
      requestBody: { startDate: start, endDate: end, dimensions: ['page'], rowLimit: 25000, startRow },
    });
    const batch = data.rows || [];
    rows.push(...batch.map((r) => ({ page: r.keys[0], clicks: r.clicks || 0 })));
    if (batch.length < 25000) break;
  }
  return rows;
}

// ---------- GA4 ----------

let keyEventMetric = 'keyEvents';

/** Organic Search OR AI-assistant sessions, by the given dimensions. */
async function ga4Traffic(client, propertyId, { start, end }, dims, landingRegex) {
  const trafficFilter = {
    orGroup: {
      expressions: [
        { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'Organic Search' } } },
        { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_SOURCE_REGEX, caseSensitive: false } } },
      ],
    },
  };
  const dimensionFilter = landingRegex
    ? {
        andGroup: {
          expressions: [
            trafficFilter,
            { filter: { fieldName: 'landingPage', stringFilter: { matchType: 'FULL_REGEXP', value: landingRegex, caseSensitive: false } } },
          ],
        },
      }
    : trafficFilter;
  const request = (metric, offset) =>
    client.runReport({
      property: `properties/${propertyId}`,
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: [...dims, 'sessionDefaultChannelGroup', 'sessionSource'].map((name) => ({ name })),
      metrics: [{ name: 'sessions' }, { name: metric }],
      dimensionFilter,
      limit: 100000,
      offset,
    });
  const rows = [];
  for (let offset = 0; ; offset += 100000) {
    let response;
    try {
      [response] = await request(keyEventMetric, offset);
    } catch (err) {
      if (keyEventMetric !== 'keyEvents' || !/keyEvents/i.test(err.message)) throw err;
      console.warn(`[products] keyEvents metric rejected; falling back to conversions.`);
      keyEventMetric = 'conversions';
      [response] = await request(keyEventMetric, offset);
    }
    for (const r of response.rows || []) {
      const v = r.dimensionValues.map((x) => x.value);
      const [sessions, keyEvents] = r.metricValues.map((x) => Number(x.value) || 0);
      const source = v[dims.length + 1];
      const ai = aiAssistantFor(source);
      const organic = v[dims.length] === 'Organic Search' && !ai;
      if (!ai && !organic) continue;
      rows.push({ dims: v.slice(0, dims.length), ai, sessions, keyEvents });
    }
    if ((response.rows || []).length < 100000) break;
  }
  return rows;
}

// ---------- series ----------

function newSeries(n) {
  const z = () => new Array(n).fill(0);
  const bucket = () => ({ clicks: z(), impressions: z(), sessions: z(), keyEvents: z(), aiKeyEvents: z(), ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, z()])) });
  return { pages: bucket(), content: bucket(), demand: { clicks: z(), impressions: z() }, types: {} };
}

const roundDeep = (o) =>
  Array.isArray(o) ? o.map((v) => Math.round(v)) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, roundDeep(v)]));

/** Runs fn over a group's regex chunks, halving a chunk the API rejects. */
async function perChunk(frags, fn, label) {
  const run = async (part) => {
    try {
      return await fn(part);
    } catch (err) {
      if (part.length > 1 && /regex|regular expression|too long|invalid|400/i.test(err.message)) {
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
    console.warn(`[products] Skipping - missing env vars: ${missing.join(', ')}. Leaving products.json untouched.`);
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
  // associated content, so stop and keep yesterday's file instead.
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
  const limit = createLimiter(Number(process.env.FETCH_CONCURRENCY || 4));

  const series = new Map(products.map((p) => [p.key, newSeries(n)]));
  const siteSeries = { clicks: new Array(n).fill(0), sessions: new Array(n).fill(0), keyEvents: new Array(n).fill(0), ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, new Array(n).fill(0)])) };

  // 1. Each page group: daily Search Console + daily GA4 organic/AI.
  let calls = 0;
  await Promise.all(
    groups.map((g) =>
      limit(async () => {
        const gsc = await perChunk(g.frags, (c) => gscDaily(webmasters, siteUrl, win, [{ dimension: 'page', operator: 'includingRegex', expression: gscRegex(c) }]), `gsc ${g.id}`);
        const ga = await perChunk(g.frags, (c) => ga4Traffic(ga4, propertyId, win, ['date'], ga4Regex(c)), `ga4 ${g.id}`);
        calls += 2;
        for (const [pk, w] of Object.entries(g.weights)) {
          const s = series.get(pk);
          const b = s[g.bucket];
          let typeArr = null;
          if (g.bucket === 'content') {
            const label = contentTypeLabel(g.type);
            typeArr = s.types[label] || (s.types[label] = new Array(n).fill(0));
          }
          for (const r of gsc) {
            const i = dayIdx.get(r.d);
            if (i === undefined) continue;
            b.clicks[i] += r.clicks * w;
            b.impressions[i] += r.impressions * w;
            if (typeArr) typeArr[i] += r.clicks * w;
          }
          for (const r of ga) {
            const i = dayIdx.get(isoDate(r.dims[0]));
            if (i === undefined) continue;
            if (r.ai) {
              b.ai[r.ai][i] += r.sessions * w;
              b.aiKeyEvents[i] += r.keyEvents * w;
            } else {
              b.sessions[i] += r.sessions * w;
              b.keyEvents[i] += r.keyEvents * w;
            }
          }
        }
      })
    )
  );
  console.log(`[products] Page groups done (${calls} group fetches).`);

  // 2. Demand per product, site totals.
  await Promise.all([
    ...products.map((p) =>
      p.demand
        ? limit(async () => {
            const rows = await gscDaily(webmasters, siteUrl, win, [{ dimension: 'query', operator: 'includingRegex', expression: p.demand }]);
            const d = series.get(p.key).demand;
            for (const r of rows) {
              const i = dayIdx.get(r.d);
              if (i !== undefined) {
                d.clicks[i] += r.clicks;
                d.impressions[i] += r.impressions;
              }
            }
          })
        : null
    ),
    limit(async () => {
      for (const r of await gscDaily(webmasters, siteUrl, win)) {
        const i = dayIdx.get(r.d);
        if (i !== undefined) siteSeries.clicks[i] += r.clicks;
      }
    }),
    limit(async () => {
      for (const r of await ga4Traffic(ga4, propertyId, win, ['date'])) {
        const i = dayIdx.get(isoDate(r.dims[0]));
        if (i === undefined) continue;
        if (r.ai) siteSeries.ai[r.ai][i] += r.sessions;
        else {
          siteSeries.sessions[i] += r.sessions;
          siteSeries.keyEvents[i] += r.keyEvents;
        }
      }
    }),
  ]);

  // 3. Top pages per preset: per-page clicks now and in the prior period, sessions now.
  const classify = (page) => {
    const key = pathKey(page);
    if (isProductPath(key) || productForPath(key, products)) {
      const p = productForPath(key, products);
      return p ? { key, kind: 'Product page', weights: { [p]: 1 } } : null;
    }
    const c = contentMap.get(key);
    return c ? { key, kind: contentTypeLabel(c.type), weights: c.products } : null;
  };
  const topPages = Object.fromEntries(products.map((p) => [p.key, {}]));
  await Promise.all(
    PRESETS.map((preset) =>
      limit(async () => {
        const r = presetRange(win.end, preset.days);
        const [cur, prev, ga] = await Promise.all([
          gscByPage(webmasters, siteUrl, r.start, r.end),
          gscByPage(webmasters, siteUrl, r.prevStart, r.prevEnd),
          ga4Traffic(ga4, propertyId, { start: r.start, end: r.end }, ['landingPage']),
        ]);
        const stats = new Map(products.map((p) => [p.key, new Map()]));
        const stat = (pk, cls) => {
          const m = stats.get(pk);
          if (!m.has(cls.key)) m.set(cls.key, { path: cls.key, kind: cls.kind, clicks: 0, clicksPrev: 0, sessions: 0, aiSessions: 0 });
          return m.get(cls.key);
        };
        for (const row of cur) {
          const cls = classify(row.page);
          if (cls) for (const [pk, w] of Object.entries(cls.weights)) stat(pk, cls).clicks += row.clicks * w;
        }
        for (const row of prev) {
          const cls = classify(row.page);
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
          topPages[pk][preset.key] = [...m.values()]
            .filter((s) => s.clicks > 0 || s.aiSessions > 0)
            .sort((a, b) => b.clicks - a.clicks)
            .slice(0, TOP_PAGES)
            .map((s) => ({ ...s, url: `https://netwrix.com/en/${s.path}/`, clicks: Math.round(s.clicks), clicksPrev: Math.round(s.clicksPrev), sessions: Math.round(s.sessions), aiSessions: Math.round(s.aiSessions) }));
        }
      })
    )
  );

  const result = products.map((p) => {
    const s = series.get(p.key);
    const total = s.pages.clicks.concat(s.content.clicks).reduce((a, v) => a + v, 0);
    const contentPages = [...contentMap.values()].filter((c) => c.products[p.key]).length;
    console.log(`[products] ${p.label}: ${Math.round(total)} clicks over ${n} days (${contentPages} tagged content pages)`);
    return {
      key: p.key,
      label: p.label,
      family: p.family,
      url: `https://netwrix.com/en/products/${p.paths[0]}/`,
      hasLegacyPaths: Boolean(p.legacyPaths?.length),
      contentPages,
      series: roundDeep(s),
      topPages: topPages[p.key],
    };
  });

  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(
    OUTPUT,
    JSON.stringify({
      version: 2,
      generatedAt: now.toISOString(),
      sample: false,
      migrationDate: site.migrationDate || null,
      start: win.start,
      end: win.end,
      keyEventMetric,
      presets: PRESETS,
      assistants: AI_ASSISTANTS.map(({ key, label }) => ({ key, label })),
      sanity: { documents: docs.length, mappedPaths: contentMap.size, unmappedTaxonomyIds: unmappedTax },
      site: { series: roundDeep(siteSeries) },
      products: result,
      errors: [],
    })
  );
  console.log(`[products] Wrote ${result.length} products.`);
}

main().catch((err) => {
  console.error('[products] Fatal:', err);
  process.exit(1);
});
