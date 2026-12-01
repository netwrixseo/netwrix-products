#!/usr/bin/env node
// Organic growth by product: monthly GA4 (Organic Search) and Search Console
// performance for each product in config/products.json, written to
// public/data/products.json. Runs daily after fetch-data.mjs.
//
// Three measures per product per month:
//   - Search Console clicks/impressions/position on the product's pages
//   - GA4 Organic Search sessions, engaged sessions and key events for sessions
//     that landed on the product's pages
//   - "Demand": Search Console clicks/impressions for queries naming the product,
//     site-wide. Query-based, so it is unaffected by the 2025 URL migration.
//
// Env: GOOGLE_SERVICE_ACCOUNT_KEY, GA4_PROPERTY_ID, GSC_SITE_URL (same as fetch-data).

import { google } from 'googleapis';
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import productConfig from '../config/products.json' with { type: 'json' };
import site from '../config/site.json' with { type: 'json' };
import { gscPageRegex, ga4LandingRegex, monthOf, reportWindow, emptyMonth } from './lib/products.mjs';
import { createLimiter } from './lib/pLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(__dirname, '..', 'public', 'data', 'products.json');
const REQUIRED_ENV = ['GOOGLE_SERVICE_ACCOUNT_KEY', 'GA4_PROPERTY_ID', 'GSC_SITE_URL'];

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

/** Daily Search Console rows bucketed to months. `filters` is a GSC filter list. */
async function gscMonthly(webmasters, siteUrl, win, filters) {
  const out = new Map();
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
  for (const row of data.rows || []) {
    const m = monthOf(row.keys[0]);
    const b = out.get(m) || { clicks: 0, impressions: 0, posWeighted: 0 };
    b.clicks += row.clicks || 0;
    b.impressions += row.impressions || 0;
    b.posWeighted += (row.position || 0) * (row.impressions || 0);
    out.set(m, b);
  }
  return out;
}

let keyEventMetric = 'keyEvents';

/** GA4 Organic Search sessions by month, optionally restricted to a landing-page regex. */
async function ga4Monthly(client, propertyId, win, landingRegex) {
  const expressions = [
    { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'Organic Search' } } },
  ];
  if (landingRegex) {
    expressions.push({ filter: { fieldName: 'landingPage', stringFilter: { matchType: 'PARTIAL_REGEXP', value: landingRegex } } });
  }
  const run = (metric) =>
    client.runReport({
      property: `properties/${propertyId}`,
      dateRanges: [{ startDate: win.start, endDate: win.end }],
      dimensions: [{ name: 'yearMonth' }],
      metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: metric }],
      dimensionFilter: { andGroup: { expressions } },
      limit: 1000,
    });
  let response;
  try {
    [response] = await run(keyEventMetric);
  } catch (err) {
    // Older properties/API versions only know the pre-2024 name.
    if (keyEventMetric === 'keyEvents') {
      console.warn(`[products] keyEvents metric rejected (${err.message}); falling back to conversions.`);
      keyEventMetric = 'conversions';
      [response] = await run(keyEventMetric);
    } else throw err;
  }
  const out = new Map();
  for (const row of response.rows || []) {
    const ym = row.dimensionValues[0].value; // YYYYMM
    const [s, e, k] = row.metricValues.map((v) => Number(v.value) || 0);
    out.set(`${ym.slice(0, 4)}-${ym.slice(4, 6)}`, { sessions: s, engagedSessions: e, keyEvents: k });
  }
  return out;
}

function assemble(months, { pages, ga4, demand }) {
  return months.map((m) => {
    const row = emptyMonth(m);
    const p = pages?.get(m);
    if (p) {
      row.clicks = Math.round(p.clicks);
      row.impressions = Math.round(p.impressions);
      row.position = p.impressions ? +(p.posWeighted / p.impressions).toFixed(2) : null;
    }
    const g = ga4?.get(m);
    if (g) Object.assign(row, g);
    const d = demand?.get(m);
    if (d) {
      row.demandClicks = Math.round(d.clicks);
      row.demandImpressions = Math.round(d.impressions);
    }
    return row;
  });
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
  const win = reportWindow(now);
  console.log(`[products] Window ${win.start}..${win.end} (${win.months.length} months)`);

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
  });
  await auth.authorize();
  const webmasters = google.searchconsole({ version: 'v1', auth });
  const ga4 = new BetaAnalyticsDataClient({ credentials });
  const limit = createLimiter(Number(process.env.FETCH_CONCURRENCY || 4));
  const errors = [];

  const safe = (label, fn) =>
    limit(async () => {
      try {
        return await fn();
      } catch (err) {
        console.error(`[products] ${label}: ${err.message}`);
        errors.push({ label, message: err.message });
        return null;
      }
    });

  // Site-wide organic totals, for share-of-organic context.
  const [sitePages, siteGa4] = await Promise.all([
    safe('site gsc', () => gscMonthly(webmasters, siteUrl, win, [])),
    safe('site ga4', () => ga4Monthly(ga4, propertyId, win, null)),
  ]);

  const products = await Promise.all(
    productConfig.products.map(async (p) => {
      const [pages, ga4Rows, demand] = await Promise.all([
        safe(`${p.key} gsc pages`, () =>
          gscMonthly(webmasters, siteUrl, win, [{ dimension: 'page', operator: 'includingRegex', expression: gscPageRegex(p) }])
        ),
        safe(`${p.key} ga4`, () => ga4Monthly(ga4, propertyId, win, ga4LandingRegex(p))),
        p.demand
          ? safe(`${p.key} gsc demand`, () =>
              gscMonthly(webmasters, siteUrl, win, [{ dimension: 'query', operator: 'includingRegex', expression: p.demand }])
            )
          : null,
      ]);
      const monthly = assemble(win.months, { pages, ga4: ga4Rows, demand });
      const total = monthly.reduce((n, r) => n + r.clicks, 0);
      console.log(`[products] ${p.label}: ${total} clicks, ${monthly.reduce((n, r) => n + r.sessions, 0)} organic sessions`);
      return {
        key: p.key,
        label: p.label,
        family: p.family,
        url: `https://netwrix.com/en/products/${p.paths[0]}/`,
        hasLegacyPaths: Boolean(p.legacyPaths?.length),
        monthly,
      };
    })
  );

  if (errors.length > productConfig.products.length * 2) {
    // Most calls failed - likely credentials/permissions. Keep the last good file.
    throw new Error(`${errors.length} API calls failed; not overwriting products.json.`);
  }

  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(
    OUTPUT,
    JSON.stringify(
      {
        generatedAt: now.toISOString(),
        sample: false,
        migrationDate: site.migrationDate || null,
        window: win,
        keyEventMetric,
        site: { monthly: assemble(win.months, { pages: sitePages, ga4: siteGa4 }) },
        products,
        errors,
      },
      null,
      2
    )
  );
  console.log(`[products] Wrote ${products.length} products${errors.length ? ` with ${errors.length} error(s)` : ''}.`);
}

main().catch((err) => {
  console.error('[products] Fatal:', err);
  process.exit(1);
});
