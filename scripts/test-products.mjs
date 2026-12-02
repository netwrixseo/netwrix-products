#!/usr/bin/env node
// Checks product/path matching, Sanity content mapping and the reporting window.
import assert from 'node:assert/strict';
import config from '../config/products.json' with { type: 'json' };
import { productForPath, reportWindow, monthBounds } from './lib/products.mjs';
import { pathKey, isProductPath, buildContentMap } from './lib/sanity.mjs';

const P = config.products;

// URL normalisation: host, language, query and slashes all drop out.
assert.equal(pathKey('https://netwrix.com/en/resources/blog/x/?utm=1'), 'resources/blog/x');
assert.equal(pathKey('/de/products/auditor/'), 'products/auditor');
assert.equal(pathKey('/pt-br/resources/guides/y'), 'resources/guides/y');
assert.equal(pathKey('resources/blog/z'), 'resources/blog/z');
assert.equal(pathKey('https://www.netwrix.com/en/'), '');

// Product pages by path.
assert.equal(productForPath('products/auditor', P), 'auditor');
assert.equal(productForPath('products/auditor/sql-server', P), 'auditor');
assert.equal(productForPath('products/auditor-x', P), null);
assert.equal(productForPath('products/1secure-msps/pricing', P), '1secure');
assert.equal(productForPath('resources/blog/auditor', P), null);
assert.ok(isProductPath('products/pingcastle'));
assert.ok(!isProductPath('resources/blog/products'));

// Sanity mapping: tags -> products, "all" excluded, multi-tag split, product paths skipped.
const ids = Object.fromEntries(P.map((p) => [p.key, p.sanityTaxIds[0]]));
const { map, unmappedTax } = buildContentMap(
  [
    { _type: 'blogs', slug: 'resources/blog/a', tax: [ids.auditor] },
    { _type: 'guides', slug: 'resources/guides/b', tax: [ids.auditor, ids.pingcastle, 'all-id'] },
    { _type: 'products', slug: 'products/auditor', tax: [ids.auditor] },
    { _type: 'blogs', slug: 'resources/blog/c', tax: ['unknown-id'] },
    { _type: 'blogs', slug: 'resources/blog/d', tax: ['all-id'] },
  ],
  P,
  new Set(['all-id'])
);
assert.deepEqual(map.get('resources/blog/a'), { type: 'blogs', products: { auditor: 1 } });
assert.deepEqual(map.get('resources/guides/b').products, { auditor: 0.5, pingcastle: 0.5 });
assert.ok(!map.has('products/auditor'));
assert.ok(!map.has('resources/blog/c') && !map.has('resources/blog/d'));
assert.deepEqual(unmappedTax, { 'unknown-id': 1 });

// Config sanity.
for (const p of P) {
  assert.ok(p.paths?.length, `${p.key} has no paths`);
  assert.ok(p.sanityTaxIds?.length, `${p.key} has no Sanity taxonomy id`);
  if (p.demand) new RegExp(p.demand);
}

// Window: only months whose last day is 3+ days old.
assert.equal(reportWindow(new Date('2026-12-01T12:00:00Z')).end, '2026-10-31');
assert.equal(reportWindow(new Date('2026-12-03T12:00:00Z')).end, '2026-11-30');
const w = reportWindow(new Date('2026-12-08T12:00:00Z'));
assert.equal(w.months.length, 15);
assert.equal(w.months.at(-1), '2026-11');
assert.deepEqual(monthBounds('2026-02'), { start: '2026-02-01', end: '2026-02-28' });

console.log('test-products: ok');

// ---- daily window, presets, groups, AI sources ----
import { dailyWindow, dayRange, presetRange, buildGroups, chunkFrags, gscRegex, ga4Regex } from './lib/products.mjs';
import { aiAssistantFor } from './lib/ai.mjs';

const dw = dailyWindow(new Date('2026-12-01T12:00:00Z'));
assert.equal(dw.end, '2026-11-28');
assert.equal(dayRange(dw.start, dw.end).length, 480);
assert.deepEqual(presetRange('2026-11-28', 30), { start: '2026-10-30', end: '2026-11-28', prevStart: '2026-09-30', prevEnd: '2026-10-29' });

const groups = buildGroups(P, new Map([['resources/blog/a', { type: 'blogs', products: { auditor: 1 } }], ['resources/guides/b', { type: 'guides', products: { auditor: 0.5, pingcastle: 0.5 } }]]));
assert.equal(groups.filter((g) => g.bucket === 'pages').length, P.length);
assert.ok(groups.some((g) => g.id === 'content:auditor+pingcastle:guides'));
const auditorPages = groups.find((g) => g.id === 'pages:auditor');
const ga = new RegExp(ga4Regex(auditorPages.frags));
assert.ok(ga.test('/en/products/auditor/') && ga.test('/de/products/auditor/sql-server/') && !ga.test('/en/products/auditorx/'));
const gs = new RegExp(gscRegex(['resources/blog/a']).replace('(?i)', ''), 'i');
assert.ok(gs.test('https://netwrix.com/en/resources/blog/a/') && gs.test('https://netwrix.com/FR/resources/blog/a') && !gs.test('https://netwrix.com/en/resources/blog/ab/'));
assert.equal(chunkFrags(['a'.repeat(1500), 'b'.repeat(1500), 'c']).length, 2);

assert.equal(aiAssistantFor('chatgpt.com'), 'chatgpt');
assert.equal(aiAssistantFor('perplexity.ai'), 'perplexity');
assert.equal(aiAssistantFor('gemini.google.com'), 'gemini');
assert.equal(aiAssistantFor('copilot.microsoft.com'), 'copilot');
assert.equal(aiAssistantFor('claude.ai'), 'claude');
assert.equal(aiAssistantFor('google'), null);
console.log('test-products (daily/AI): ok');

// ---- geography ----
import { countryFor, geoKeysFor, pickBreakout, encodeZeros, decodeZeros, gscCountryRegex, countriesInRegion } from './lib/geo.mjs';
assert.equal(countryFor('gbr').iso2, 'GB');
assert.equal(countryFor('GB').iso3, 'GBR');
assert.equal(countryFor('usa').region, 'na');
assert.equal(countryFor('MX').region, 'latam');
assert.equal(countryFor('AE').region, 'emea');
assert.equal(countryFor('IN').region, 'apac');
assert.equal(countryFor('zzz'), null);
assert.deepEqual(geoKeysFor('deu', new Set(['de'])), ['all', 'emea', 'de']);
assert.deepEqual(geoKeysFor('FR', new Set(['de'])), ['all', 'emea']);
assert.deepEqual(geoKeysFor('(not set)', new Set()), ['all']);
const picked = pickBreakout(
  [['usa', 900], ['ind', 300], ['gbr', 200], ['can', 150], ['aus', 100], ['deu', 90], ['fra', 50], ['nld', 40], ['ita', 30], ['esp', 20], ['che', 10]].map(([code, clicks]) => ({ code, clicks })),
  { overall: 4, emeaMin: 4, max: 8 }
);
assert.deepEqual(picked.map((c) => c.iso2), ['US', 'IN', 'GB', 'CA', 'DE', 'FR', 'NL']);
const sample = [0, 0, 0, 5, 0, 7, 0, 0];
assert.deepEqual(encodeZeros(sample), [-3, 5, -1, 7, -2]);
assert.deepEqual(decodeZeros(encodeZeros(sample)), sample);
assert.ok(new RegExp(gscCountryRegex(countriesInRegion('emea'))).test('gbr'));
assert.ok(!new RegExp(gscCountryRegex(countriesInRegion('emea'))).test('usa'));
console.log('test-products (geo): ok');

// ---- cache segmentation ----
import { monthSegments, isSettled, segmented } from './lib/cache.mjs';
assert.deepEqual(monthSegments({ start: '2026-01-20', end: '2026-03-05' }), [
  { start: '2026-01-20', end: '2026-01-31' },
  { start: '2026-02-01', end: '2026-02-28' },
  { start: '2026-03-01', end: '2026-03-05' },
]);
const nowT = new Date('2026-12-02T12:00:00Z');
assert.ok(isSettled('2026-11-20', nowT) && !isSettled('2026-11-29', nowT));
{
  const store = new Map();
  const mem = { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) };
  let calls = 0;
  const fetchSeg = async (seg) => (calls++, [seg.start]);
  const w = { start: '2026-10-15', end: '2026-11-29' };
  assert.deepEqual(await segmented(mem, 'k', w, nowT, fetchSeg), ['2026-10-15', '2026-11-01']);
  assert.equal(calls, 2);
  await segmented(mem, 'k', w, nowT, fetchSeg);
  assert.equal(calls, 3, 'settled October is served from cache; open November is refetched');
}
console.log('test-products (cache): ok');
