#!/usr/bin/env node
// Checks the product URL/query regexes and the reporting window.
import assert from 'node:assert/strict';
import config from '../config/products.json' with { type: 'json' };
import { gscPageRegex, ga4LandingRegex, reportWindow } from './lib/products.mjs';

const byKey = Object.fromEntries(config.products.map((p) => [p.key, p]));

const ga4 = new RegExp(ga4LandingRegex(byKey.auditor));
assert.ok(ga4.test('/en/products/auditor/'));
assert.ok(ga4.test('/de/products/auditor/active-directory/'));
assert.ok(!ga4.test('/en/products/auditor-x/'));
assert.ok(!ga4.test('/en/blog/auditor/'));

const gsc = new RegExp(gscPageRegex(byKey['1secure']));
assert.ok(gsc.test('https://netwrix.com/en/products/1secure/'));
assert.ok(gsc.test('https://netwrix.com/fr/products/1secure-msps/pricing/'));
assert.ok(!gsc.test('https://netwrix.com/en/products/1securex/'));

const legacy = new RegExp(ga4LandingRegex({ paths: ['auditor'], legacyPaths: ['auditor.html'] }));
assert.ok(legacy.test('/auditor.html'));
assert.ok(!legacy.test('/auditor.html.bak'));

// Every slug and demand pattern must be a valid regex.
for (const p of config.products) {
  assert.ok(p.paths?.length, `${p.key} has no paths`);
  new RegExp(gscPageRegex(p));
  if (p.demand) new RegExp(p.demand);
}

// Window: only months whose last day is 3+ days old.
assert.equal(reportWindow(new Date('2026-12-01T12:00:00Z')).end, '2026-10-31');
assert.equal(reportWindow(new Date('2026-12-03T12:00:00Z')).end, '2026-11-30');
const w = reportWindow(new Date('2026-12-08T12:00:00Z'));
assert.equal(w.months.length, 15);
assert.equal(w.months.at(-1), '2026-11');
assert.equal(w.start, '2025-09-01');

console.log('test-products: ok');
