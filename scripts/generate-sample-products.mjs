#!/usr/bin/env node
// Placeholder public/data/products.json (format v2, daily series) for local
// preview, marked sample: true so the page shows the "sample data" banner.
// Real data comes from fetch-products.mjs. Never run this in CI.

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import productConfig from '../config/products.json' with { type: 'json' };
import site from '../config/site.json' with { type: 'json' };
import { dailyWindow, dayRange, PRESETS } from './lib/products.mjs';
import { AI_ASSISTANTS } from './lib/ai.mjs';
import { REGIONS, encodeZeros } from './lib/geo.mjs';
import { mkdir, rm } from 'node:fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const win = dailyWindow(new Date());
const days = dayRange(win.start, win.end);
const n = days.length;
let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const TYPES = ['Blog posts', 'Guides', 'Webinars', 'Free tools'];
const AI_MIX = [0.62, 0.14, 0.1, 0.08, 0.04, 0.02];
const z = () => new Array(n).fill(0);

function bucket(level, ai) {
  const b = { clicks: z(), impressions: z(), sessions: z(), keyEvents: z(), aiKeyEvents: z(), ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, z()])) };
  for (let i = 0; i < n; i++) {
    const weekday = [0, 6].includes(new Date(`${days[i]}T00:00:00Z`).getUTCDay()) ? 0.55 : 1;
    const pre = days[i] < (site.migrationDate || '');
    const c = Math.round(level[i] * weekday * (pre ? 0.1 : 1) * (0.85 + rand() * 0.3));
    b.clicks[i] = c;
    b.impressions[i] = Math.round(c * (30 + rand() * 15));
    b.sessions[i] = Math.round(c * (1.1 + rand() * 0.15));
    b.keyEvents[i] = rand() < b.sessions[i] * 0.012 ? 1 + Math.round(rand() * b.sessions[i] * 0.01) : 0;
    const aiTotal = Math.round(ai[i] * weekday * (0.7 + rand() * 0.6));
    AI_ASSISTANTS.forEach((a, k) => (b.ai[a.key][i] = Math.round(aiTotal * AI_MIX[k])));
    b.aiKeyEvents[i] = rand() < 0.08 ? 1 : 0;
  }
  return b;
}

const products = productConfig.products.map((p, idx) => {
  const base = 140 / (idx + 1.3) + rand() * 6;
  const growth = (0.0006 + rand() * 0.0015) * (idx % 5 === 3 ? -1 : 1);
  const level = days.map((_, i) => base * Math.exp(growth * i));
  const ai = days.map((_, i) => base * 0.03 * Math.exp((0.004 + rand() * 0.002) * i) / 4);
  const ratio = 1.5 + rand() * 3;
  const pages = bucket(level, ai);
  const content = bucket(level.map((v) => v * ratio), ai.map((v) => v * 1.6));
  const share = [0.55, 0.25, 0.12, 0.08];
  const types = Object.fromEntries(TYPES.map((t, k) => [t, content.clicks.map((v) => Math.round(v * share[k]))]));
  const demand = { impressions: days.map((_, i) => Math.round(base * 6 * (1 + i * growth))), clicks: z() };
  demand.clicks = demand.impressions.map((v) => Math.round(v * 0.25));
  const topPages = Object.fromEntries(
    PRESETS.map((pr) => [
      pr.key,
      [
        { path: `products/${p.paths[0]}`, kind: 'Product page' },
        { path: `resources/blog/sample-${p.key}-post`, kind: 'Blog posts' },
        { path: `resources/guides/sample-${p.key}-guide`, kind: 'Guides' },
      ].map((t, k) => {
        const c = Math.round(base * pr.days * (1 - k * 0.25));
        return { ...t, url: `https://netwrix.com/en/${t.path}/`, clicks: c, clicksPrev: Math.round(c * (0.85 + rand() * 0.3)), sessions: Math.round(c * 1.2), aiSessions: Math.round(c * 0.02) };
      }),
    ])
  );
  return { key: p.key, label: p.label, family: p.family, url: `https://netwrix.com/en/products/${p.paths[0]}/`, hasLegacyPaths: false, contentPages: 20 + Math.round(rand() * 100), series: { pages, content, demand, types }, topPages };
});

const sumAll = (f) => days.map((_, i) => products.reduce((s, p) => s + f(p.series, i), 0));
const siteSeries = {
  clicks: sumAll((s, i) => (s.pages.clicks[i] + s.content.clicks[i]) * 1.7).map(Math.round),
  sessions: sumAll((s, i) => (s.pages.sessions[i] + s.content.sessions[i]) * 1.7).map(Math.round),
  keyEvents: sumAll((s, i) => (s.pages.keyEvents[i] + s.content.keyEvents[i]) * 2).map(Math.round),
  ai: Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, sumAll((s, i) => (s.pages.ai[a.key][i] + s.content.ai[a.key][i]) * 1.5).map(Math.round)])),
};

// Geographies: regions and a few countries, as fixed shares of the total.
const geos = [
  { key: 'all', label: 'All regions', type: 'all', share: 1 },
  ...REGIONS.map((r) => ({ key: r.key, label: r.label, type: 'region', share: { emea: 0.31, na: 0.46, latam: 0.06, apac: 0.17 }[r.key] })),
  { key: 'us', label: 'United States', type: 'country', region: 'na', share: 0.41 },
  { key: 'gb', label: 'United Kingdom', type: 'country', region: 'emea', share: 0.08 },
  { key: 'de', label: 'Germany', type: 'country', region: 'emea', share: 0.05 },
  { key: 'fr', label: 'France', type: 'country', region: 'emea', share: 0.03 },
  { key: 'in', label: 'India', type: 'country', region: 'apac', share: 0.07 },
];
const scale = (o, f) => (Array.isArray(o) ? encodeZeros(o.map((v) => Math.round(v * f * (0.85 + rand() * 0.3)))) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, scale(v, f)])));
const dataDir = path.join(__dirname, '..', 'public', 'data');
await rm(path.join(dataDir, 'geo'), { recursive: true, force: true });
await mkdir(path.join(dataDir, 'geo'), { recursive: true });
for (const geo of geos) {
  const { share, ...meta } = geo;
  const payload = {
    version: 3, encoding: 'zero-runs', generatedAt: new Date().toISOString(), sample: true, geo: meta, migrationDate: site.migrationDate, start: win.start, end: win.end, keyEventMetric: 'keyEvents',
    presets: PRESETS, assistants: AI_ASSISTANTS.map(({ key, label }) => ({ key, label })), sanity: { documents: 0, mappedPaths: 0 },
    ...(geo.key === 'all' ? { geos: geos.map(({ share: _s, ...g }) => g) } : {}),
    site: { series: scale(siteSeries, share) },
    products: products.map((p) => ({ ...p, series: scale(p.series, share), topPages: JSON.parse(JSON.stringify(p.topPages)) })),
    errors: [],
  };
  await writeFile(geo.key === 'all' ? path.join(dataDir, 'products.json') : path.join(dataDir, 'geo', `${geo.key}.json`), JSON.stringify(payload));
}
console.log(`Wrote sample data (${products.length} products, ${n} days, ${geos.length} geographies).`);
