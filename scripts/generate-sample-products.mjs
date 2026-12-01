#!/usr/bin/env node
// Placeholder public/data/products.json for local preview, marked sample: true
// so the page shows the "sample data" banner. Real data comes from
// fetch-products.mjs. Never run this in CI.

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import productConfig from '../config/products.json' with { type: 'json' };
import site from '../config/site.json' with { type: 'json' };
import { reportWindow, emptyMonth } from './lib/products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const win = reportWindow(new Date());

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const migrationMonth = (site.migrationDate || '2025-10').slice(0, 7);
const products = productConfig.products.map((p, i) => {
  const base = Math.round(9000 / (i + 1.4) + rand() * 400);
  const growth = 0.01 + rand() * 0.06 - (i % 5 === 3 ? 0.05 : 0);
  let level = base;
  const monthly = win.months.map((m, idx) => {
    const row = emptyMonth(m);
    const pre = m < migrationMonth;
    const dip = m === migrationMonth ? 0.62 : 1;
    level *= 1 + growth + (rand() - 0.5) * 0.05;
    const clicks = pre && !p.legacyPaths ? Math.round(level * 0.08) : Math.round(level * dip);
    row.clicks = clicks;
    row.impressions = Math.round(clicks * (28 + rand() * 20));
    row.position = +(6 + rand() * 9).toFixed(2);
    row.sessions = Math.round(clicks * (1.15 + rand() * 0.1));
    row.engagedSessions = Math.round(row.sessions * 0.58);
    row.keyEvents = Math.round(row.sessions * (0.012 + rand() * 0.01));
    row.demandImpressions = Math.round(base * 3.2 * (1 + idx * growth * 0.7) * (0.92 + rand() * 0.16));
    row.demandClicks = Math.round(row.demandImpressions * 0.24);
    return row;
  });
  return { key: p.key, label: p.label, family: p.family, url: `https://netwrix.com/en/products/${p.paths[0]}/`, hasLegacyPaths: Boolean(p.legacyPaths?.length), monthly };
});

const siteMonthly = win.months.map((m, idx) => {
  const row = emptyMonth(m);
  const sum = (k) => products.reduce((n, p) => n + p.monthly[idx][k], 0);
  row.clicks = Math.round(sum('clicks') * 6.5);
  row.impressions = Math.round(sum('impressions') * 9);
  row.sessions = Math.round(sum('sessions') * 6.2);
  row.engagedSessions = Math.round(row.sessions * 0.52);
  row.keyEvents = Math.round(sum('keyEvents') * 3.1);
  return row;
});

await writeFile(
  path.join(__dirname, '..', 'public', 'data', 'products.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), sample: true, migrationDate: site.migrationDate, window: win, keyEventMetric: 'keyEvents', site: { monthly: siteMonthly }, products, errors: [] }, null, 2)
);
console.log(`Wrote sample products.json (${products.length} products, ${win.months.length} months).`);
