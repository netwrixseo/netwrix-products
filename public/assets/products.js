// "Organic growth by product". Reads data/products.json - daily GA4 + Search
// Console series per product, split into the product's own pages and associated
// content tagged in Sanity, plus AI-assistant referrals - and does every period
// comparison client-side.

import { renderHeader, renderFooter, setUpdatedBadge } from './layout.js';
import { formatNumber, deltaChip, changePct } from './format.js';

const COLORS = ['#5851DB', '#41F27C', '#F4B400', '#219EBC', '#F36A1D', '#C14589', '#9B97E9'];
const OTHER_COLOR = 'rgba(252,250,245,0.22)';
const TOP_N = 6;
const DAY = 86400000;
// Below this many clicks per day of baseline, a percentage is noise ("+400%" on 20 clicks).
const MIN_LEADER_PER_DAY = 2.8;

const SCOPES = [
  { key: 'all', label: 'Product pages + content', long: 'product pages and associated content' },
  { key: 'pages', label: 'Product pages', long: 'product pages' },
  { key: 'content', label: 'Associated content', long: 'associated content' },
];
const COMPARES = [
  { key: 'prev', label: 'Previous period', short: 'vs prior period' },
  { key: 'yoy', label: 'Same period last year', short: 'vs last year' },
  { key: 'none', label: 'No comparison', short: '' },
];
const METRICS = [
  { key: 'clicks', label: 'Clicks', long: 'organic clicks', source: 'Search Console', pageBased: true },
  { key: 'sessions', label: 'Sessions', long: 'organic sessions', source: 'GA4', pageBased: true },
  { key: 'keyEvents', label: 'Key events', long: 'key events from organic sessions', source: 'GA4', pageBased: true },
  { key: 'ai', label: 'AI sessions', long: 'sessions referred by AI assistants', source: 'GA4', pageBased: true },
  { key: 'demand', label: 'Search demand', long: 'searches naming the product (impressions)', source: 'Search Console', pageBased: false },
];

const state = { data: null, geos: [], geo: 'all', geoCache: new Map(), preset: 'd90', custom: null, compare: 'prev', scope: 'all', metric: 'clicks', focus: null, sort: { key: 'clicks', dir: -1 }, aiSort: { key: 'total', dir: -1 }, charts: {} };

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (cur, prev) => (prev > 0 ? changePct(cur, prev) : null);
const compact = (v) =>
  v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 10e3 ? `${Math.round(v / 1e3)}K` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : formatNumber(v);
const signedPct = (v) => (v === null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0)}%`);
const scopeInfo = () => SCOPES.find((s) => s.key === state.scope);
const compareInfo = () => COMPARES.find((c) => c.key === state.compare);
const dateOf = (i) => new Date(Date.parse(`${state.data.start}T00:00:00Z`) + i * DAY);
const fmtDay = (i, year = true) =>
  dateOf(i).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const sum = (arr, r) => {
  if (!r) return 0;
  let s = 0;
  for (let i = r.a; i <= r.b; i++) s += arr[i] || 0;
  return s;
};

/** The daily array(s) for a metric in the current scope, as one array. */
function arrFor(series, metric, scope = state.scope) {
  if (metric === 'demand') return series.demand.impressions;
  const buckets = scope === 'pages' ? [series.pages] : scope === 'content' ? [series.content] : [series.pages, series.content];
  const pick = (b) => (metric === 'ai' ? Object.values(b.ai) : metric === 'aiKeyEvents' ? [b.aiKeyEvents] : [b[metric]]);
  const arrays = buckets.flatMap(pick);
  if (arrays.length === 1) return arrays[0];
  return arrays[0].map((_, i) => arrays.reduce((s, a) => s + (a[i] || 0), 0));
}
function aiArr(series, assistant, scope = state.scope) {
  const buckets = scope === 'pages' ? [series.pages] : scope === 'content' ? [series.content] : [series.pages, series.content];
  const arrays = buckets.map((b) => b.ai[assistant]);
  return arrays.length === 1 ? arrays[0] : arrays[0].map((v, i) => v + arrays[1][i]);
}

function sparkline(values, { width = 110, height = 28, stretch = false } = {}) {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 3 - ((v - min) / span) * (height - 6)]);
  const up = values[values.length - 1] >= values[0];
  const color = up ? 'var(--beacon-green)' : 'var(--flashpoint-orange)';
  const line = pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="pg-spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"${stretch ? ' preserveAspectRatio="none"' : ''} aria-hidden="true">
    <polygon points="0,${height} ${line} ${width},${height}" fill="${color}" opacity="0.12"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
    <circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.4" fill="${color}"/></svg>`;
}

// ---------- data loading ----------
/** Zero-run decoding: a negative number stands for that many zeros. */
function decodeZeros(arr) {
  const out = [];
  for (const v of arr) {
    if (v < 0) for (let i = 0; i < -v; i++) out.push(0);
    else out.push(v);
  }
  return out;
}
const decodeDeep = (o) => (Array.isArray(o) ? decodeZeros(o) : Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decodeDeep(v)])));

async function loadGeo(key) {
  if (state.geoCache.has(key)) return state.geoCache.get(key);
  const url = key === 'all' ? 'data/products.json' : `data/geo/${encodeURIComponent(key)}.json`;
  const res = await fetch(`${url}?v=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const data = await res.json();
  if (data.version !== 3) throw new Error('data is in an older format; re-run the "Update product data" workflow');
  if (data.encoding === 'zero-runs') {
    data.site.series = decodeDeep(data.site.series);
    for (const p of data.products) p.series = decodeDeep(p.series);
  }
  state.geoCache.set(key, data);
  return data;
}

async function setGeo(key) {
  const wrap = document.querySelector('main.container');
  wrap.classList.add('pg-loading');
  try {
    state.data = await loadGeo(key);
    state.geo = key;
  } catch (err) {
    alert(`Could not load that region (${err.message}).`);
  } finally {
    wrap.classList.remove('pg-loading');
  }
  renderAll();
}
const geoInfo = () => state.geos.find((g) => g.key === state.geo) || { key: 'all', label: 'All regions', type: 'all' };

// ---------- periods ----------
const isoOf = (i) => dateOf(i).toISOString().slice(0, 10);
const indexOf = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${state.data.start}T00:00:00Z`)) / DAY);

function periods() {
  const d = state.data;
  const n = d.site.series.clicks.length;
  const clamp = (i) => Math.max(0, Math.min(n - 1, i));
  let cur;
  let name;
  let presetKey = null;
  if (state.custom) {
    let a = clamp(indexOf(state.custom.from));
    let b = clamp(indexOf(state.custom.to));
    if (a > b) [a, b] = [b, a];
    cur = { a, b };
    name = 'Custom range';
  } else {
    const preset = d.presets.find((p) => p.key === state.preset);
    cur = { a: n - Math.min(preset.days, n), b: n - 1 };
    name = preset.label;
    presetKey = preset.key;
  }
  const len = cur.b - cur.a + 1;
  const shift = state.compare === 'yoy' ? 364 : len; // 52 weeks keeps weekdays aligned
  const cmp = state.compare !== 'none' && cur.a - shift >= 0 ? { a: cur.a - shift, b: cur.b - shift } : null;
  // Pages changed URL at the migration, so a page-based comparison is only fair
  // if the comparison period starts after it.
  const cleanFrom = d.migrationDate ? indexOf(d.migrationDate) + 1 : 0;
  const cmpPageOk = Boolean(cmp && cmp.a >= cleanFrom);
  const label = (r) => (r ? `${fmtDay(r.a, dateOf(r.a).getUTCFullYear() !== dateOf(r.b).getUTCFullYear())} – ${fmtDay(r.b)}` : '');
  const phrase = presetKey ? `the ${name.toLowerCase()}` : label(cur);
  return { n, len, cur, cmp, cmpPageOk, name, presetKey, phrase, label, cleanFrom, comparing: state.compare !== 'none' };
}

// ---------- analysis ----------
function analyse() {
  const d = state.data;
  const per = periods();
  const { cur, cmp, cmpPageOk } = per;
  const cmpFor = (metric) => (metric === 'demand' ? cmp : cmpPageOk ? cmp : null);
  const measure = (series, metric, scope) => {
    const arr = arrFor(series, metric, scope);
    const c = cmpFor(metric);
    const now = sum(arr, cur);
    const then = c ? sum(arr, c) : null;
    return { now, then, change: then === null ? null : pct(now, then) };
  };

  const products = d.products.map((p) => {
    const s = p.series;
    const clicks = measure(s, 'clicks');
    const row = {
      ...p,
      clicks: clicks.now,
      clicksThen: clicks.then,
      change: clicks.change,
      clickGain: clicks.then === null ? null : clicks.now - clicks.then,
      sessions: measure(s, 'sessions'),
      keyEvents: measure(s, 'keyEvents'),
      ai: measure(s, 'ai'),
      aiKeyEvents: sum(arrFor(s, 'aiKeyEvents'), cur),
      demand: measure(s, 'demand'),
      pageClicks: sum(s.pages.clicks, cur),
      contentClicks: sum(s.content.clicks, cur),
      assistants: Object.fromEntries(d.assistants.map((a) => [a.key, sum(aiArr(s, a.key), cur)])),
    };
    row.contentShare = row.pageClicks + row.contentClicks ? row.contentClicks / (row.pageClicks + row.contentClicks) : 0;
    row.aiShare = row.sessions.now + row.ai.now ? row.ai.now / (row.sessions.now + row.ai.now) : 0;
    row.trend = bucketize(arrFor(s, 'clicks'), cur).map((b) => b.v);
    return row;
  });

  const tot = (f) => products.reduce((a, p) => a + (f(p) || 0), 0);
  const totPair = (k) => {
    const now = tot((p) => p[k].now);
    const then = products.some((p) => p[k].then === null) ? null : tot((p) => p[k].then);
    return { now, then, change: then === null ? null : pct(now, then) };
  };
  const site = d.site.series;
  const siteClicks = sum(site.clicks, cur);
  const siteClicksThen = cmpPageOk ? sum(site.clicks, cmp) : null;
  const clicksThen = cmpPageOk ? tot((p) => p.clicksThen) : null;
  const pf = {
    clicks: tot((p) => p.clicks),
    clicksThen,
    sessions: totPair('sessions'),
    keyEvents: totPair('keyEvents'),
    ai: totPair('ai'),
    demand: totPair('demand'),
    pageClicks: tot((p) => p.pageClicks),
    contentClicks: tot((p) => p.contentClicks),
    siteClicks,
    siteChange: siteClicksThen === null ? null : pct(siteClicks, siteClicksThen),
  };
  pf.change = clicksThen === null ? null : pct(pf.clicks, clicksThen);
  pf.share = siteClicks ? pf.clicks / siteClicks : null;
  pf.shareThen = siteClicksThen ? clicksThen / siteClicksThen : null;
  products.forEach((p) => (p.mix = pf.clicks ? p.clicks / pf.clicks : 0));

  // Associated content by type, all products.
  const types = new Map();
  for (const p of d.products) {
    for (const [label, arr] of Object.entries(p.series.types || {})) {
      const t = types.get(label) || { label, now: 0, then: 0 };
      t.now += sum(arr, cur);
      if (cmpPageOk) t.then += sum(arr, cmp);
      types.set(label, t);
    }
  }
  const contentTypes = [...types.values()].map((t) => ({ ...t, change: cmpPageOk ? pct(t.now, t.then) : null })).sort((a, b) => b.now - a.now);
  const pageNow = pf.pageClicks;
  const pageThen = cmpPageOk ? tot((p) => sum(p.series.pages.clicks, cmp)) : null;

  return { per, products, portfolio: pf, contentTypes, pageType: { now: pageNow, change: pageThen === null ? null : pct(pageNow, pageThen) } };
}

/** Chart buckets for a range: daily up to 62 days, weekly up to 120, else calendar months. Partial buckets say so. */
function bucketize(arr, r) {
  const len = r.b - r.a + 1;
  const out = [];
  if (len <= 62) {
    for (let i = r.a; i <= r.b; i++) out.push({ label: fmtDay(i, false), v: arr[i] || 0, a: i, b: i });
  } else if (len <= 120) {
    // Weeks counted back from the last day, so the final bar is a full week.
    for (let b = r.b; b >= r.a; b -= 7) {
      const a = Math.max(r.a, b - 6);
      let v = 0;
      for (let i = a; i <= b; i++) v += arr[i] || 0;
      out.unshift({ label: `w/c ${fmtDay(a, false)}${b - a + 1 < 7 ? ` (${b - a + 1}d)` : ''}`, v, a, b });
    }
  } else {
    let curKey = null;
    for (let i = r.a; i <= r.b; i++) {
      const dt = dateOf(i);
      const key = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;
      if (key !== curKey) {
        out.push({ label: dt.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }), v: 0, a: i, b: i });
        curKey = key;
      }
      out[out.length - 1].v += arr[i] || 0;
      out[out.length - 1].b = i;
    }
    // A month cut by the range start or end is a partial month; say so on the axis.
    const daysIn = (i) => new Date(Date.UTC(dateOf(i).getUTCFullYear(), dateOf(i).getUTCMonth() + 1, 0)).getUTCDate();
    for (const bkt of out) if (bkt.b - bkt.a + 1 < daysIn(bkt.a)) bkt.label += ' (partial)';
  }
  return out;
}

// ---------- controls ----------
function toggle(el, items, current, onPick, attr) {
  el.innerHTML = items
    .map((s) => `<button type="button" role="tab" data-${attr}="${s.key}" class="${s.key === current ? 'active' : ''}" aria-selected="${s.key === current}">${s.label}</button>`)
    .join('');
  el.onclick = (e) => {
    const b = e.target.closest(`button[data-${attr}]`);
    if (b && b.dataset[attr] !== current) onPick(b.dataset[attr]);
  };
}

function renderControls() {
  const d = state.data;
  const presetItems = [...d.presets, { key: 'custom', label: 'Custom' }];
  toggle(
    document.getElementById('pg-preset'),
    presetItems,
    state.custom ? 'custom' : state.preset,
    (v) => {
      if (v === 'custom') {
        const { cur } = periods();
        state.custom = { from: isoOf(cur.a), to: isoOf(cur.b) };
      } else {
        state.preset = v;
        state.custom = null;
      }
      renderAll();
    },
    'preset'
  );
  const custom = document.getElementById('pg-custom');
  custom.hidden = !state.custom;
  const from = document.getElementById('pg-from');
  const to = document.getElementById('pg-to');
  for (const input of [from, to]) {
    input.min = d.start;
    input.max = d.end;
  }
  if (state.custom) {
    from.value = state.custom.from;
    to.value = state.custom.to;
  }
  const onDate = () => {
    if (!from.value || !to.value) return;
    state.custom = { from: from.value, to: to.value };
    renderAll();
  };
  from.onchange = onDate;
  to.onchange = onDate;

  const select = (id, items, current, onPick) => {
    const el = document.getElementById(id);
    el.innerHTML = items.map((i) => `<option value="${i.key}" ${i.key === current ? 'selected' : ''}>${i.label}</option>`).join('');
    el.onchange = () => onPick(el.value);
  };
  select('pg-compare', COMPARES, state.compare, (v) => ((state.compare = v), renderAll()));
  const geo = geoInfo();
  const regionKey = geo.type === 'country' ? geo.region : geo.key;
  const regions = state.geos.filter((g) => g.type === 'all' || g.type === 'region');
  select('pg-region', regions, regionKey, (v) => setGeo(v));
  const countries = state.geos.filter((g) => g.type === 'country' && (regionKey === 'all' || g.region === regionKey)).sort((x, y) => x.label.localeCompare(y.label));
  const allLabel = regionKey === 'all' ? 'All countries' : `All of ${regions.find((r) => r.key === regionKey)?.label || 'region'}`;
  select('pg-country', [{ key: regionKey, label: allLabel }, ...countries], geo.type === 'country' ? geo.key : regionKey, (v) => setGeo(v));
  document.getElementById('pg-country').disabled = countries.length === 0;
  select('pg-scope', SCOPES, state.scope, (v) => ((state.scope = v), renderAll()));
  toggle(document.getElementById('pg-metric'), METRICS, state.metric, (v) => ((state.metric = v), renderControls(), renderChart(state.analysis)), 'metric');
}

// ---------- sections ----------
const chip = (v, none = '<span class="delta new">n/a</span>') => (v === null || v === undefined ? none : deltaChip(v));

function renderHeadline(a) {
  const { per, portfolio: pf, products } = a;
  document.getElementById('pg-period').textContent = `Organic search · ${geoInfo().type === 'all' ? 'All regions' : geoInfo().label} · ${per.label(per.cur)}${per.cmp ? ` · compared with ${per.label(per.cmp)}` : ''}`;
  const grew = products.filter((p) => p.change !== null && p.change > 0).length;
  const rated = products.filter((p) => p.change !== null).length;
  const leaders = products
    .filter((p) => p.clickGain > 0)
    .sort((x, y) => y.clickGain - x.clickGain)
    .slice(0, 3)
    .map((p) => `<strong>${esc(p.label)}</strong>`);
  const dir = (v) => (v >= 0 ? 'up' : 'down');
  const where = geoInfo().type === 'all' ? '' : `In ${esc(geoInfo().label)}, `;
  let html = `${where}Netwrix ${scopeInfo().long} earned <strong>${formatNumber(pf.clicks)}</strong> organic search clicks in ${per.phrase}`;
  if (pf.change !== null) {
    html += `, ${dir(pf.change)} <strong>${Math.abs(pf.change).toFixed(1)}%</strong> ${compareInfo().short}`;
    if (pf.siteChange !== null) html += ` (all of netwrix.com${geoInfo().type === 'all' ? '' : ` in ${esc(geoInfo().label)}`}: ${signedPct(pf.siteChange)})`;
  }
  html += '.';
  if (state.scope === 'all' && pf.clicks) html += ` Associated content drove <strong>${Math.round((pf.contentClicks / pf.clicks) * 100)}%</strong> of those clicks.`;
  if (pf.ai.now) html += ` AI assistants referred <strong>${formatNumber(pf.ai.now)}</strong> sessions${pf.ai.change !== null ? ` (${signedPct(pf.ai.change)})` : ''}.`;
  if (rated) {
    const list = leaders.length > 2 ? `${leaders.slice(0, -1).join(', ')} and ${leaders.at(-1)}` : leaders.join(' and ');
    html += ` ${grew} of ${rated} products grew${leaders.length ? `, led by ${list}` : ''}.`;
  }
  if (a.per.comparing && !a.per.cmpPageOk) html += ` <span class="pg-muted">Page comparisons are unavailable for this period because the comparison window falls before the ${state.data.migrationDate} site migration.</span>`;
  document.getElementById('pg-headline').innerHTML = html;
}

function kpi(label, value, deltaHtml, foot) {
  return `<div class="stat-tile pg-kpi"><div class="stat-tile__label">${label}</div><div class="stat-tile__value">${value}</div>
    <div class="stat-tile__delta">${deltaHtml}</div>${foot ? `<div class="pg-kpi__foot">${foot}</div>` : ''}</div>`;
}

function renderKpis(a) {
  const { portfolio: pf } = a;
  const vs = `<span class="pg-vs">${compareInfo().short}</span>`;
  const comparing = a.per.comparing;
  const d = (v) => (!comparing ? '' : v === null ? '<span class="delta new">n/a</span>' : `${deltaChip(v)} ${vs}`);
  const pts = pf.share !== null && pf.shareThen !== null ? (pf.share - pf.shareThen) * 100 : null;
  const shareDelta = !comparing
    ? ''
    : pts === null ? '<span class="delta new">n/a</span>' : `<span class="delta ${Math.abs(pts) < 0.05 ? 'flat' : pts > 0 ? 'up' : 'down'}">${pts >= 0 ? '▲' : '▼'} ${Math.abs(pts).toFixed(1)} pts</span> ${vs}`;
  document.getElementById('pg-kpis').innerHTML = [
    kpi('Organic clicks', compact(pf.clicks), d(pf.change), state.scope === 'all' ? `${compact(pf.pageClicks)} product pages · ${compact(pf.contentClicks)} content` : 'Google Search Console'),
    kpi('Organic sessions', compact(pf.sessions.now), d(pf.sessions.change), 'GA4 · Organic Search'),
    kpi('Key events from organic', formatNumber(pf.keyEvents.now), d(pf.keyEvents.change), 'Demo, trial and download actions'),
    kpi('AI-referred sessions', formatNumber(pf.ai.now), d(pf.ai.change), 'ChatGPT, Perplexity, Gemini, Copilot…'),
    kpi('Product-name searches', compact(pf.demand.now), d(pf.demand.change), 'Impressions for queries naming a product'),
    kpi('Share of site organic clicks', pf.share === null ? '—' : `${(pf.share * 100).toFixed(1)}%`, shareDelta, geoInfo().type === 'all' ? 'vs all of netwrix.com' : `vs all of netwrix.com in ${esc(geoInfo().label)}`),
  ].join('');
}

function chartOptions(stacked) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom', labels: { color: 'rgba(252,250,245,0.72)', boxWidth: 10, font: { size: 11.5 }, padding: 14 } },
      tooltip: {
        backgroundColor: '#26214e',
        borderColor: 'rgba(252,250,245,0.15)',
        borderWidth: 1,
        titleColor: '#FCFAF5',
        bodyColor: '#FCFAF5',
        callbacks: {
          label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y === null ? '—' : formatNumber(ctx.parsed.y)}`,
          footer: (items) => (!stacked || items.length < 2 ? '' : `Total: ${formatNumber(items.reduce((n, it) => n + (it.parsed.y || 0), 0))}`),
        },
      },
    },
    scales: {
      x: { stacked, ticks: { color: 'rgba(252,250,245,0.55)', font: { size: 11 }, maxRotation: 0, autoSkip: true }, grid: { display: false } },
      y: { stacked, beginAtZero: true, ticks: { color: 'rgba(252,250,245,0.55)', font: { size: 11 }, callback: (v) => compact(v) }, grid: { color: 'rgba(252,250,245,0.07)' } },
    },
  };
}

function drawChart(id, labels, datasets, stacked = true) {
  if (state.charts[id]) state.charts[id].destroy();
  state.charts[id] = new Chart(document.getElementById(id), { type: 'bar', data: { labels, datasets }, options: chartOptions(stacked) });
}

function renderChart(a) {
  const metric = METRICS.find((m) => m.key === state.metric);
  const { cur } = a.per;
  const focus = state.focus && a.products.find((p) => p.key === state.focus);
  const ds = (label, arr, color) => {
    const b = bucketize(arr, cur);
    return { label, data: b.map((x) => x.v), backgroundColor: color, borderRadius: 2, stack: 's', _labels: b.map((x) => x.label) };
  };
  let datasets = [];
  if (focus) {
    const s = focus.series;
    if (metric.key === 'demand') datasets = [ds(`Searches naming ${focus.label}`, s.demand.impressions, COLORS[0])];
    else if (metric.key === 'ai') datasets = state.data.assistants.map((as, k) => ds(as.label, aiArr(s, as.key), COLORS[k % COLORS.length]));
    else {
      if (state.scope !== 'content') datasets.push(ds('Product pages', s.pages[metric.key], COLORS[0]));
      if (state.scope !== 'pages') {
        if (metric.key === 'clicks' && Object.keys(s.types || {}).length) {
          Object.entries(s.types)
            .sort((x, y) => sum(y[1], cur) - sum(x[1], cur))
            .forEach(([label, arr], k) => datasets.push(ds(label, arr, COLORS[(k + 1) % COLORS.length])));
        } else datasets.push(ds('Associated content', s.content[metric.key], COLORS[1]));
      }
    }
  } else {
    const ranked = [...a.products].sort((x, y) => sum(arrFor(y.series, metric.key), cur) - sum(arrFor(x.series, metric.key), cur));
    datasets = ranked.slice(0, TOP_N).map((p, k) => ds(p.label, arrFor(p.series, metric.key), COLORS[k]));
    const rest = ranked.slice(TOP_N);
    if (rest.length) {
      const arrs = rest.map((p) => arrFor(p.series, metric.key));
      datasets.push(ds(`Other ${rest.length} products`, arrs[0].map((_, i) => arrs.reduce((s2, x) => s2 + (x[i] || 0), 0)), OTHER_COLOR));
    }
  }
  const labels = datasets[0]?._labels || [];
  const gran = cur.b - cur.a + 1 <= 62 ? 'daily' : cur.b - cur.a + 1 <= 120 ? 'weekly' : 'monthly';
  document.getElementById('pg-chart-title').textContent = focus ? `${focus.label}: ${gran} ${metric.long}` : `${gran[0].toUpperCase()}${gran.slice(1)} ${metric.long} by product`;
  document.getElementById('pg-chart-sub').innerHTML =
    `${metric.source}${metric.pageBased ? ` · ${scopeInfo().long}` : ''} · ${a.per.label(cur)}` +
    (focus ? ` · <button type="button" class="pg-link" id="pg-clear">← All products</button>` : ' · top 6 products, the rest grouped');
  const clear = document.getElementById('pg-clear');
  if (clear) clear.onclick = () => setFocus(null);
  drawChart('pg-trend', labels, datasets);
  renderTopPages(a, focus);
}

function renderTopPages(a, focus) {
  const el = document.getElementById('pg-top-pages');
  if (!focus) {
    el.innerHTML = '';
    return;
  }
  const list = (a.per.presetKey && focus.topPages?.[a.per.presetKey]) || [];
  const shown = list.filter((p) => state.scope === 'all' || (state.scope === 'pages') === (p.kind === 'Product page'));
  const change = (now, prev) => (prev > 0 ? deltaChip(changePct(now, prev)) : now > 0 ? '<span class="delta new">New</span>' : '<span class="pg-muted">—</span>');
  const rows = shown
    .map(
      (p) => `<tr><td class="pg-tp-path"><a href="${esc(p.url)}" target="_blank" rel="noopener">/${esc(p.path)}/</a></td>
        <td><span class="pg-kind ${p.kind === 'Product page' ? 'pg-kind--page' : ''}">${esc(p.kind)}</span></td>
        <td class="num"><strong>${formatNumber(p.clicks)}</strong></td><td class="num">${change(p.clicks, p.clicksPrev)}</td>
        <td class="num">${formatNumber(p.sessions)}</td><td class="num">${formatNumber(p.aiSessions || 0)}</td></tr>`
    )
    .join('');
  const sumOf = (k) => shown.reduce((t, p) => t + (p[k] || 0), 0);
  const pagesCounted = (state.scope !== 'content' ? 1 : 0) + (state.scope !== 'pages' ? focus.contentPages : 0);
  const subtotal = shown.length
    ? `<tr class="pg-subtotal"><td>Top ${shown.length} pages shown</td><td></td>
        <td class="num"><strong>${formatNumber(sumOf('clicks'))}</strong></td><td class="num">${change(sumOf('clicks'), sumOf('clicksPrev'))}</td>
        <td class="num">${formatNumber(sumOf('sessions'))}</td><td class="num">${formatNumber(sumOf('aiSessions'))}</td></tr>`
    : '';
  // Totals come from the daily series, so they cover every page and any date range.
  const totalChange = !a.per.comparing ? '' : focus.clicksThen === 0 && focus.clicks > 0 ? '<span class="delta new">New</span>' : chip(focus.change, '<span class="pg-muted">n/a</span>');
  const what = state.scope === 'pages' ? 'product pages' : state.scope === 'content' ? 'associated content' : 'pages';
  const detail = state.scope === 'pages' ? 'Everything under /products/' : `${formatNumber(pagesCounted)} pages${state.scope === 'all' ? ' (product pages + tagged content)' : ''}`;
  const total = `<tr class="pg-total"><td><div class="pg-prod">All ${esc(focus.label)} ${what}</div><div class="pg-fam">${detail}</div></td><td></td>
      <td class="num"><strong>${formatNumber(focus.clicks)}</strong></td><td class="num">${totalChange}</td>
      <td class="num">${formatNumber(focus.sessions.now)}</td><td class="num">${formatNumber(focus.ai.now)}</td></tr>`;
  const note = !a.per.presetKey
    ? '<p class="pg-sub pg-tp-note">Page-by-page detail is prepared for the preset periods; pick one to see individual pages. The total below covers your custom range.</p>'
    : geoInfo().type === 'country'
      ? `<p class="pg-sub pg-tp-note">Page-by-page detail is prepared for regions; pick ${esc(state.geos.find((g) => g.key === geoInfo().region)?.label || 'its region')} to see individual pages. The total below covers ${esc(geoInfo().label)}.</p>`
      : '';
  const cmpHead = a.per.presetKey ? 'vs prior period' : a.per.comparing ? compareInfo().short : '';
  el.innerHTML = `<h3 class="pg-tp-title">Top pages for ${esc(focus.label)} · ${esc(a.per.presetKey ? a.per.name.toLowerCase() : a.per.phrase)}</h3>${note}
      <div class="pg-tp-wrap"><table class="report-table pg-table pg-tp"><thead><tr><th>Page</th><th>Type</th><th class="num">Clicks</th><th class="num">${cmpHead}</th><th class="num">Organic sessions</th><th class="num">AI sessions</th></tr></thead>
      <tbody>${rows}</tbody><tfoot>${subtotal}${total}</tfoot></table></div>`;
}

function renderContentTypes(a) {
  const section = document.getElementById('pg-types-section');
  const types = a.contentTypes.filter((t) => t.now > 0);
  section.hidden = state.scope === 'pages' || !types.length;
  if (section.hidden) return;
  document.getElementById('pg-types-sub').textContent = `Organic clicks by page type, all products, ${a.per.phrase}${a.per.comparing ? ` ${compareInfo().short}` : ''}.`;
  const items = [...(state.scope === 'all' ? [{ label: 'Product pages', now: a.pageType.now, change: a.pageType.change, page: true }] : []), ...types];
  const max = Math.max(...items.map((t) => t.now), 1);
  document.getElementById('pg-types').innerHTML = items
    .map(
      (t) => `<div class="pg-type"><div class="pg-type__label">${esc(t.label)}</div>
      <div class="pg-type__bar"><span class="${t.page ? 'pg-type__bar--page' : ''}" style="width:${((t.now / max) * 100).toFixed(1)}%"></span></div>
      <div class="pg-type__value">${formatNumber(Math.round(t.now))}</div><div class="pg-type__delta">${chip(t.change, '')}</div></div>`
    )
    .join('');
}

function renderAi(a) {
  const assistants = state.data.assistants;
  const { cur } = a.per;
  const focus = state.focus && a.products.find((p) => p.key === state.focus);
  // Chart: AI sessions by assistant, for all products or the focused one.
  const src = focus ? [focus] : a.products;
  const datasets = assistants.map((as, k) => {
    const arrs = src.map((p) => aiArr(p.series, as.key));
    const merged = arrs[0].map((_, i) => arrs.reduce((s, x) => s + (x[i] || 0), 0));
    const b = bucketize(merged, cur);
    return { label: as.label, data: b.map((x) => x.v), backgroundColor: COLORS[k % COLORS.length], borderRadius: 2, stack: 's', _labels: b.map((x) => x.label) };
  });
  document.getElementById('pg-ai-sub').innerHTML = `GA4 sessions referred by AI assistants, landing on ${focus ? `${esc(focus.label)}'s` : 'each product’s'} ${scopeInfo().long} · ${a.per.label(cur)}${focus ? ' · <button type="button" class="pg-link" id="pg-ai-clear">← All products</button>' : ''}`;
  const clr = document.getElementById('pg-ai-clear');
  if (clr) clr.onclick = () => setFocus(null);
  drawChart('pg-ai-chart', datasets[0]?._labels || [], datasets);

  // Table: one row per product.
  if (state.aiSort.key === 'change' && !a.per.comparing) state.aiSort = { key: 'total', dir: -1 };
  const { key, dir } = state.aiSort;
  const get = (p) => (key === 'label' ? p.label.toLowerCase() : key === 'total' ? p.ai.now : key === 'change' ? p.ai.change : key === 'aiKeyEvents' ? p.aiKeyEvents : key === 'aiShare' ? p.aiShare : p.assistants[key]);
  const rows = [...a.products].sort((x, y) => {
    const vx = get(x);
    const vy = get(y);
    if (vx === null) return 1;
    if (vy === null) return -1;
    return (vx > vy ? 1 : vx < vy ? -1 : 0) * dir;
  });
  const cols = [
    { key: 'label', label: 'Product' },
    ...assistants.map((as) => ({ key: as.key, label: as.label, num: true })),
    { key: 'total', label: 'Total AI<br><span>sessions</span>', num: true },
    ...(a.per.comparing ? [{ key: 'change', label: `Change<br><span>${compareInfo().short}</span>`, num: true }] : []),
    { key: 'aiKeyEvents', label: 'Key events<br><span>from AI</span>', num: true },
    { key: 'aiShare', label: 'AI share<br><span>of search + AI</span>', num: true },
  ];
  const head = cols.map((c) => `<th data-key="${c.key}" class="${c.num ? 'num' : ''} ${c.key === key ? 'sorted' : ''}" ${c.key === key ? `data-dir="${dir > 0 ? '▲' : '▼'}"` : ''}>${c.label}</th>`).join('');
  const maxCell = Math.max(1, ...a.products.flatMap((p) => assistants.map((as) => p.assistants[as.key])));
  const heat = (v) => `style="background: rgba(88,81,219,${(0.06 + 0.5 * (v / maxCell)).toFixed(2)})"`;
  const body = rows
    .map(
      (p) => `<tr class="data-row ${state.focus === p.key ? 'expanded' : ''}" data-key="${p.key}">
      <td><div class="pg-prod">${esc(p.label)}</div><div class="pg-fam">${esc(p.family || '')}</div></td>
      ${assistants.map((as) => `<td class="num pg-heat" ${p.assistants[as.key] ? heat(p.assistants[as.key]) : ''}>${p.assistants[as.key] ? formatNumber(p.assistants[as.key]) : '<span class="pg-muted">0</span>'}</td>`).join('')}
      <td class="num"><strong>${formatNumber(p.ai.now)}</strong></td>
      ${!a.per.comparing ? '' : `<td class="num">${p.ai.then === null ? '<span class="pg-muted">—</span>' : p.ai.then === 0 && p.ai.now > 0 ? '<span class="delta new">New</span>' : chip(p.ai.change, '<span class="pg-muted">—</span>')}</td>`}
      <td class="num">${formatNumber(p.aiKeyEvents)}</td>
      <td class="num">${(p.aiShare * 100).toFixed(1)}%</td></tr>`
    )
    .join('');
  const totA = Object.fromEntries(assistants.map((as) => [as.key, a.products.reduce((s, p) => s + p.assistants[as.key], 0)]));
  const pf = a.portfolio;
  const foot = `<tr class="pg-total"><td><div class="pg-prod">All products</div></td>${assistants.map((as) => `<td class="num">${formatNumber(totA[as.key])}</td>`).join('')}
    <td class="num"><strong>${formatNumber(pf.ai.now)}</strong></td>${a.per.comparing ? `<td class="num">${chip(pf.ai.change, '—')}</td>` : ''}
    <td class="num">${formatNumber(a.products.reduce((s, p) => s + p.aiKeyEvents, 0))}</td>
    <td class="num">${pf.sessions.now + pf.ai.now ? ((pf.ai.now / (pf.sessions.now + pf.ai.now)) * 100).toFixed(1) : 0}%</td></tr>`;
  const wrap = document.getElementById('pg-ai-table');
  wrap.innerHTML = `<table class="report-table pg-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`;
  wrap.querySelector('thead').onclick = (e) => {
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    const k = th.dataset.key;
    state.aiSort = { key: k, dir: state.aiSort.key === k ? -state.aiSort.dir : k === 'label' ? 1 : -1 };
    renderAi(a);
  };
  wrap.querySelector('tbody').onclick = (e) => {
    const tr = e.target.closest('tr[data-key]');
    if (tr) setFocus(state.focus === tr.dataset.key ? null : tr.dataset.key, 'pg-ai-section');
  };
}

function leaderCard(title, p, big, sub, values) {
  if (!p) return `<div class="pg-leader pg-leader--empty"><div class="pg-leader__title">${title}</div><div class="pg-sub">Not enough data for this period</div></div>`;
  return `<button type="button" class="pg-leader" data-key="${p.key}"><div class="pg-leader__title">${title}</div>
    <div class="pg-leader__name">${esc(p.label)}</div><div class="pg-leader__big">${big}</div><div class="pg-leader__sub">${sub}</div>
    ${sparkline(values, { width: 220, height: 40, stretch: true })}</button>`;
}

function renderLeaders(a) {
  const ps = a.products;
  const min = Math.max(40, Math.round(a.per.len * MIN_LEADER_PER_DAY));
  const vs = compareInfo().short;
  const fastest = ps.filter((p) => p.change !== null && p.clicksThen >= min && p.change > 0).sort((x, y) => y.change - x.change)[0];
  const biggest = ps.filter((p) => p.clickGain > 0 && p.clicksThen >= min).sort((x, y) => y.clickGain - x.clickGain)[0];
  const aiLead = ps.filter((p) => p.ai.now > 0).sort((x, y) => y.ai.now - x.ai.now)[0];
  const el = document.getElementById('pg-leaders');
  document.getElementById('pg-leaders-title').textContent = a.per.comparing ? 'Growth leaders' : 'Leaders';
  if (!a.per.comparing) {
    // Nothing to grow against: show who is biggest instead.
    const top = (f) => [...ps].sort((x, y) => f(y) - f(x))[0];
    const byClicks = top((p) => p.clicks);
    const byDemand = top((p) => p.demand.now);
    const byAi = top((p) => p.ai.now);
    el.innerHTML = [
      leaderCard('Most organic clicks', byClicks, compact(byClicks.clicks), `${Math.round(byClicks.mix * 100)}% of all product clicks`, byClicks.trend),
      leaderCard('Most product-name searches', byDemand, compact(byDemand.demand.now), `searches naming ${esc(byDemand.label)}`, bucketize(byDemand.series.demand.impressions, a.per.cur).map((b) => b.v)),
      leaderCard('Most AI-referred traffic', byAi, formatNumber(byAi.ai.now), 'sessions from AI assistants', bucketize(arrFor(byAi.series, 'ai'), a.per.cur).map((b) => b.v)),
    ].join('');
  } else el.innerHTML = [
    leaderCard('Fastest-growing product', fastest, fastest ? signedPct(fastest.change) : '', fastest ? `${formatNumber(fastest.clicks)} organic clicks, ${vs}` : '', fastest?.trend || []),
    leaderCard('Biggest gain in clicks', biggest, biggest ? `+${formatNumber(biggest.clickGain)}` : '', biggest ? `more organic clicks ${vs} (${signedPct(biggest.change)})` : '', biggest?.trend || []),
    leaderCard('Most AI-referred traffic', aiLead, aiLead ? formatNumber(aiLead.ai.now) : '', aiLead ? `sessions from AI assistants${aiLead.ai.change !== null ? ` (${signedPct(aiLead.ai.change)} ${vs})` : ''}` : '', aiLead ? bucketize(arrFor(aiLead.series, 'ai'), a.per.cur).map((b) => b.v) : []),
  ].join('');
  el.onclick = (e) => {
    const card = e.target.closest('[data-key]');
    if (card) setFocus(card.dataset.key);
  };
}

const COLUMNS = [
  { key: 'label', label: 'Product', get: (p) => p.label.toLowerCase() },
  { key: 'clicks', label: 'Organic clicks', num: true, get: (p) => p.clicks },
  { key: 'change', label: 'Change<br><span>CMP</span>', num: true, get: (p) => p.change, cmpOnly: true },
  { key: 'contentShare', label: 'From content<br><span>vs product pages</span>', num: true, scope: 'all', get: (p) => p.contentShare },
  { key: 'sessions', label: 'Organic sessions<br><span>GA4</span>', num: true, get: (p) => p.sessions.now },
  { key: 'keyEvents', label: 'Key events<br><span>GA4</span>', num: true, get: (p) => p.keyEvents.now },
  { key: 'ai', label: 'AI sessions', num: true, get: (p) => p.ai.now },
  { key: 'demand', label: 'Search demand<br><span>CMP</span>', num: true, get: (p) => p.demand.change, cmpOnly: true },
  { key: 'demandNow', label: 'Search demand<br><span>impressions</span>', num: true, get: (p) => p.demand.now, noCmpOnly: true },
  { key: 'mix', label: 'Share of<br><span>product clicks</span>', num: true, get: (p) => p.mix },
  { key: 'trend', label: 'Trend<br><span>this period</span>', nosort: true },
];

function renderTable(a) {
  const cmpOn = a.per.comparing;
  const cols = COLUMNS.filter((c) => (!c.scope || c.scope === state.scope) && !(c.cmpOnly && !cmpOn) && !(c.noCmpOnly && cmpOn));
  if (!cols.some((c) => c.key === state.sort.key)) state.sort = { key: 'clicks', dir: -1 };
  const { key, dir } = state.sort;
  const get = cols.find((c) => c.key === key).get;
  const rows = [...a.products].sort((x, y) => {
    const vx = get(x);
    const vy = get(y);
    if (vx === null) return 1;
    if (vy === null) return -1;
    return (vx > vy ? 1 : vx < vy ? -1 : 0) * dir;
  });
  const pf = a.portfolio;
  const maxMix = Math.max(...a.products.map((p) => p.mix), 0.0001);
  const head = cols
    .map((c) => `<th data-key="${c.key}" class="${c.num ? 'num' : ''} ${c.key === key ? 'sorted' : ''}" ${c.key === key ? `data-dir="${dir > 0 ? '▲' : '▼'}"` : ''}>${c.label.replace('CMP', compareInfo().short)}</th>`)
    .join('');
  const small = (v) => (v === null || !cmpOn ? '' : `<small class="${v >= 0 ? 'pg-up' : 'pg-down'}">${signedPct(v)}</small>`);
  const cell = {
    label: (p) => `<td><div class="pg-prod">${esc(p.label)}</div><div class="pg-fam">${esc(p.family || '')}${p.contentPages ? ` · ${p.contentPages} tagged pages` : ''}</div></td>`,
    clicks: (p) => `<td class="num"><strong>${formatNumber(p.clicks)}</strong></td>`,
    change: (p) => `<td class="num">${p.clicksThen === 0 && p.clicks > 0 ? '<span class="delta new">New</span>' : chip(p.change, '<span class="pg-muted">—</span>')}</td>`,
    contentShare: (p) => `<td class="num"><div class="pg-split" title="${formatNumber(p.pageClicks)} product pages · ${formatNumber(p.contentClicks)} content"><span style="width:${(p.contentShare * 100).toFixed(1)}%"></span></div>${Math.round(p.contentShare * 100)}%</td>`,
    sessions: (p) => `<td class="num">${formatNumber(p.sessions.now)} ${small(p.sessions.change)}</td>`,
    keyEvents: (p) => `<td class="num">${formatNumber(p.keyEvents.now)} ${small(p.keyEvents.change)}</td>`,
    ai: (p) => `<td class="num">${formatNumber(p.ai.now)} ${small(p.ai.change)}</td>`,
    demand: (p) => `<td class="num">${chip(p.demand.change, '<span class="pg-muted">—</span>')}</td>`,
    demandNow: (p) => `<td class="num">${formatNumber(p.demand.now)}</td>`,
    mix: (p) => `<td class="num"><div class="pg-bar"><span style="width:${((p.mix / maxMix) * 100).toFixed(1)}%"></span></div>${(p.mix * 100).toFixed(1)}%</td>`,
    trend: (p) => `<td>${sparkline(p.trend)}</td>`,
  };
  const footCell = {
    label: () => '<td><div class="pg-prod">All products</div></td>',
    clicks: () => `<td class="num"><strong>${formatNumber(pf.clicks)}</strong></td>`,
    change: () => `<td class="num">${chip(pf.change, '—')}</td>`,
    contentShare: () => `<td class="num">${pf.clicks ? Math.round((pf.contentClicks / pf.clicks) * 100) : 0}%</td>`,
    sessions: () => `<td class="num">${formatNumber(pf.sessions.now)} ${small(pf.sessions.change)}</td>`,
    keyEvents: () => `<td class="num">${formatNumber(pf.keyEvents.now)} ${small(pf.keyEvents.change)}</td>`,
    ai: () => `<td class="num">${formatNumber(pf.ai.now)} ${small(pf.ai.change)}</td>`,
    demand: () => `<td class="num">${chip(pf.demand.change, '—')}</td>`,
    demandNow: () => `<td class="num">${formatNumber(pf.demand.now)}</td>`,
    mix: () => '<td class="num">100%</td>',
    trend: () => '<td></td>',
  };
  const wrap = document.getElementById('pg-table');
  wrap.innerHTML = `<table class="report-table pg-table"><thead><tr>${head}</tr></thead><tbody>${rows
    .map((p) => `<tr class="data-row ${state.focus === p.key ? 'expanded' : ''}" data-key="${p.key}">${cols.map((c) => cell[c.key](p)).join('')}</tr>`)
    .join('')}</tbody><tfoot><tr class="pg-total">${cols.map((c) => footCell[c.key]()).join('')}</tr></tfoot></table>`;
  wrap.querySelector('thead').onclick = (e) => {
    const th = e.target.closest('th[data-key]');
    const c = th && cols.find((x) => x.key === th.dataset.key);
    if (!c || c.nosort) return;
    state.sort = { key: c.key, dir: state.sort.key === c.key ? -state.sort.dir : c.key === 'label' ? 1 : -1 };
    renderTable(a);
  };
  wrap.querySelector('tbody').onclick = (e) => {
    const tr = e.target.closest('tr[data-key]');
    if (tr) setFocus(state.focus === tr.dataset.key ? null : tr.dataset.key);
  };
}

function setFocus(key, scrollTo = null) {
  state.focus = key;
  renderChart(state.analysis);
  renderAi(state.analysis);
  renderTable(state.analysis);
  if (key) document.getElementById(scrollTo || 'pg-main-chart').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderMethod(a) {
  const d = state.data;
  const items = [
    `<strong>Periods.</strong> Data runs from ${fmtDay(0)} to ${fmtDay(a.per.n - 1)}, the latest day Google has finished processing; presets end on that day and a custom range can be any span within it. "vs previous period" compares with the same number of days immediately before; "vs last year" with the same days 52 weeks earlier. Search Console and GA4 keep about 16 months, so some comparisons are unavailable.`,
    `<strong>Product pages</strong> are everything under <code>/products/&lt;product&gt;/</code>, in every language.`,
    `<strong>Associated content</strong> is every other page tagged with the product in Sanity (the CMS): blog posts, guides, webinars, free tools, news and so on${d.sanity?.mappedPaths ? ` - ${formatNumber(d.sanity.mappedPaths)} pages at the last refresh` : ''}. New posts count as soon as they are tagged. A page tagged with several products has its traffic split equally between them, so product totals add up.`,
    `<strong>Clicks</strong> come from Google Search Console. <strong>Organic sessions and key events</strong> come from GA4: Organic Search sessions whose landing page was one of the product's pages; key events are GA4 ${d.keyEventMetric === 'conversions' ? 'conversions' : 'key events'} (demo, trial and download actions) in those sessions.`,
    `<strong>AI-referred sessions</strong> are GA4 sessions whose source is an AI assistant (chatgpt.com, perplexity.ai, gemini.google.com, Copilot, claude.ai and others), landing on the product's pages. They are counted separately from organic sessions. Only visits where the assistant passes a referrer are counted, so this is a floor.`,
    `<strong>Search demand</strong> counts Search Console impressions for queries that name the product, wherever they land. Search Console withholds rare queries for privacy, so it is a floor, not a total.`,
    `<strong>Regions and countries</strong> come from the visitor's location as Google reports it (Search Console for clicks, GA4 for sessions). EMEA is Europe, Africa and the Middle East; North America is the US and Canada; LATAM is the rest of the Americas including Mexico; APAC is the rest of Asia and Oceania. The largest markets also have their own view. The mapping lives in <code>config/countries.json</code>.`,
    `<strong>Site migration (${d.migrationDate || 'n/a'}).</strong> Pages moved to new URLs, so page-based comparisons are only shown when the comparison period starts after it.`,
  ];
  document.getElementById('pg-method-list').innerHTML = items.map((i) => `<li>${i}</li>`).join('');
}

function renderAll() {
  const a = analyse();
  state.analysis = a;
  renderControls();
  renderHeadline(a);
  renderKpis(a);
  renderChart(a);
  renderContentTypes(a);
  renderLeaders(a);
  renderTable(a);
  renderAi(a);
  renderMethod(a);
  try {
    const params = new URLSearchParams(state.custom ? { from: state.custom.from, to: state.custom.to } : { period: state.preset });
    if (state.geo !== 'all') params.set('geo', state.geo);
    params.set('compare', state.compare);
    params.set('scope', state.scope);
    history.replaceState(null, '', `?${params}`);
  } catch {
    /* sandboxed previews */
  }
}

export async function bootProductsPage() {
  renderHeader();
  renderFooter();
  try {
    const main = await loadGeo('all');
    state.geos = main.geos || [{ key: 'all', label: 'All regions', type: 'all' }];
    state.data = main;
    const q = new URLSearchParams(location.search);
    if (main.presets.some((p) => p.key === q.get('period'))) state.preset = q.get('period');
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (iso.test(q.get('from') || '') && iso.test(q.get('to') || '')) state.custom = { from: q.get('from'), to: q.get('to') };
    if (COMPARES.some((c) => c.key === q.get('compare'))) state.compare = q.get('compare');
    if (SCOPES.some((s) => s.key === q.get('scope'))) state.scope = q.get('scope');
    setUpdatedBadge(main.generatedAt, main.sample);
    const geo = q.get('geo');
    if (geo && geo !== 'all' && state.geos.some((g) => g.key === geo)) await setGeo(geo);
    else renderAll();
  } catch (err) {
    document.getElementById('pg-headline').textContent = '';
    document.getElementById('pg-table').innerHTML = `<div class="error-state">Could not load product data (${esc(err.message)}).</div>`;
  }
}
