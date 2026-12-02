// Disk cache for API responses over settled date ranges. Search Console and
// GA4 data stops changing a few days after the fact, so a month that ended
// more than SETTLE_DAYS ago is fetched once and reused on every later run.
// The cache directory is persisted between runs by the GitHub Actions cache.

import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const SETTLE_DAYS = 5;

export function createCache(dir) {
  let hits = 0;
  let misses = 0;
  const file = (key) => path.join(dir, `${createHash('sha1').update(key).digest('hex')}.json`);
  return {
    async get(key) {
      try {
        const v = JSON.parse(await readFile(file(key), 'utf8'));
        hits += 1;
        return v;
      } catch {
        misses += 1;
        return undefined;
      }
    },
    async set(key, value) {
      await mkdir(dir, { recursive: true });
      await writeFile(file(key), JSON.stringify(value));
    },
    stats: () => ({ hits, misses }),
  };
}

/** Splits { start, end } into calendar-month pieces. */
export function monthSegments({ start, end }) {
  const out = [];
  let s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  while (s <= e) {
    const monthEnd = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0));
    const segEnd = monthEnd < e ? monthEnd : e;
    out.push({ start: s.toISOString().slice(0, 10), end: segEnd.toISOString().slice(0, 10) });
    s = new Date(segEnd.getTime() + 86400000);
  }
  return out;
}

export const isSettled = (segEnd, now) => new Date(`${segEnd}T00:00:00Z`).getTime() < now.getTime() - SETTLE_DAYS * 86400000;

/**
 * Fetches a long range month by month, serving settled months from the cache.
 * `fetchSeg(seg)` returns an array of rows; results are concatenated.
 */
export async function segmented(cache, keyBase, win, now, fetchSeg) {
  const rows = [];
  for (const seg of monthSegments(win)) {
    const key = `${keyBase}|${seg.start}|${seg.end}`;
    const settled = isSettled(seg.end, now);
    let part = settled ? await cache.get(key) : undefined;
    if (part === undefined) {
      part = await fetchSeg(seg);
      if (settled) await cache.set(key, part);
    }
    rows.push(...part);
  }
  return rows;
}
