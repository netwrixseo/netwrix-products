// "Organic growth by product" page. Reads data/products.json (monthly GA4 +
// Search Console per product, from scripts/fetch-products.mjs) and does every
// comparison client-side so the windows can change without re-running the
// pipeline.

import { renderHeader, renderFooter, setUpdatedBadge } from './layout.js';
import { formatNumber, deltaChip, changePct } from './format.js';

const COLORS = ['#5851DB', '#41F27C', '#F4B400', '#219EBC', '#F36A1D', '#C14589', '#9B97E9'];
const OTHER_COLOR = 'rgba(252,250,245,0.22)';
const TOP_N = 6;
// Below these baselines a percentage is noise ("+400%" on 20 clicks), so the
// product is left out of the growth leaders rather than headlining them.
const MIN_LEADER_CLICKS = 150;
const MIN_LEADER_DEMAND = 300;

const METRICS = [
  { key: 'clicks', label: 'Clicks', long: 'organic clicks', source: 'Search Console', pageBased: true },
  { key: 'sessions', label: 'Sessions', long: 'organic sessions', source: 'GA4', pageBased: true },
  { key: 'keyEvents', label: 'Key events', long: 'key events from organic sessions', source: 'GA4', pageBased: true },
  { key: 'demandImpressions', label: 'Search demand', long: 'searches naming the product (impressions)', source: 'Search Console', pageBased: false },
];

const state = { data: null, metric: 'clicks', focus: null, sort: { key: 'clicks', dir: -1 }, chart: null };

// ---------- helpers ----------
const monthName = (m, opts = { month: 'short', year: 'numeric' }) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
const range = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const sumAt = (monthly, idxs, key) => idxs.reduce((n, i) => n + (monthly[i]?.[key] || 0), 0);
const periodLabel = (months, idxs) => {
  if (!idxs.length) return '';
  const a = months[idxs[0]];
  const b = months[idxs[idxs.length - 1]];
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${monthName(a, sameYear ? { month: 'short' } : undefined)}–${monthName(b)}`;
};
const pct = (cur, prev) => (prev > 0 ? changePct(cur, prev) : null);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const compact = (v) =>
  v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 10e3 ? `${Math.round(v / 1e3)}K` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : formatNumber(v);
const signedPct = (v) => (v === null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0)}%`);

function sparkline(values, { width = 110, height = 28, stretch = false } = {}) {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 3 - ((v - min) / span) * (height - 6)]);
  const up = values[values.length - 1] >= values[0];
  const color = up ? 'var(--beacon-green)' : 'var(--flashpoint-orange)';
  const line = pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
  const area = `0,${height} ${line} ${width},${height}`;
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="pg-spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"${stretch ? ' preserveAspectRatio="none"' : ''} aria-hidden="true">
    <polygon points="${area}" fill="${color}" opacity="0.12"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
    <circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.4" fill="${color}"/></svg>`;
}

// ---------- analysis ----------
function analyse(data) {
  const months = data.window.months;
  const n = months.length;
  const migM = (data.migrationDate || '0000-00').slice(0, 7);
  // The migration month mixes old and new URLs, so page-based numbers are only
  // comparable from the first full month after it (unless legacy paths are mapped).
  const firstClean = Math.max(0, months.findIndex((m) => m > migM));
  const last = n - 1;
  const L3 = range(n - 3, last);
  const P3 = range(n - 6, n - 4);
  const LY3 = L3.map((i) => i - 12);
  const yoyIdx = last - 12;
  const okPage = (idxs, p) => idxs.every((i) => i >= 0 && (i >= firstClean || p?.hasLegacyPaths));
  const okDemand = (idxs) => idxs.every((i) => i >= 0);

  const products = data.products.map((p) => {
    const m = p.monthly;
    const s = (idxs, k) => sumAt(m, idxs, k);
    const row = {
      ...p,
      clicks: s(L3, 'clicks'),
      clicksPrev: s(P3, 'clicks'),
      sessions: s(L3, 'sessions'),
      sessionsPrev: s(P3, 'sessions'),
      keyEvents: s(L3, 'keyEvents'),
      keyEventsPrev: s(P3, 'keyEvents'),
      demand: s(L3, 'demandImpressions'),
      demandLy: s(LY3, 'demandImpressions'),
    };
    row.qoq = okPage(P3, p) ? pct(row.clicks, row.clicksPrev) : null;
    row.sessionsQoq = okPage(P3, p) ? pct(row.sessions, row.sessionsPrev) : null;
    row.keyEventsQoq = okPage(P3, p) ? pct(row.keyEvents, row.keyEventsPrev) : null;
    row.yoy = okPage([yoyIdx], p) ? pct(m[last].clicks, m[yoyIdx].clicks) : null;
    row.demandYoy = okDemand(LY3) ? pct(row.demand, row.demandLy) : null;
    row.clickGain = row.clicks - row.clicksPrev;
    row.trend = m.slice(firstClean).map((r) => r.clicks);
    return row;
  });

  const tot = (k) => products.reduce((n2, p) => n2 + p[k], 0);
  const siteM = data.site.monthly;
  const portfolio = {
    clicks: tot('clicks'),
    clicksPrev: tot('clicksPrev'),
    sessions: tot('sessions'),
    sessionsPrev: tot('sessionsPrev'),
    keyEvents: tot('keyEvents'),
    keyEventsPrev: tot('keyEventsPrev'),
    demand: tot('demand'),
    demandLy: tot('demandLy'),
    clicksYoyCur: products.reduce((n2, p) => n2 + p.monthly[last].clicks, 0),
    clicksYoyPrev: yoyIdx >= 0 ? products.reduce((n2, p) => n2 + p.monthly[yoyIdx].clicks, 0) : 0,
    sessionsYoyCur: products.reduce((n2, p) => n2 + p.monthly[last].sessions, 0),
    sessionsYoyPrev: yoyIdx >= 0 ? products.reduce((n2, p) => n2 + p.monthly[yoyIdx].sessions, 0) : 0,
    siteClicks: sumAt(siteM, L3, 'clicks'),
    siteClicksPrev: sumAt(siteM, P3, 'clicks'),
  };
  const pageOk = P3[0] >= firstClean;
  const yoyOk = yoyIdx >= firstClean;
  portfolio.qoq = pageOk ? pct(portfolio.clicks, portfolio.clicksPrev) : null;
  portfolio.sessionsQoq = pageOk ? pct(portfolio.sessions, portfolio.sessionsPrev) : null;
  portfolio.keyEventsQoq = pageOk ? pct(portfolio.keyEvents, portfolio.keyEventsPrev) : null;
  portfolio.yoy = yoyOk ? pct(portfolio.clicksYoyCur, portfolio.clicksYoyPrev) : null;
  portfolio.sessionsYoy = yoyOk ? pct(portfolio.sessionsYoyCur, portfolio.sessionsYoyPrev) : null;
  portfolio.demandYoy = okDemand(LY3) ? pct(portfolio.demand, portfolio.demandLy) : null;
  portfolio.share = portfolio.siteClicks ? portfolio.clicks / portfolio.siteClicks : null;
  portfolio.sharePrev = portfolio.siteClicksPrev ? portfolio.clicksPrev / portfolio.siteClicksPrev : null;
  products.forEach((p) => (p.mix = portfolio.clicks ? p.clicks / portfolio.clicks : 0));

  return { months, firstClean, last, L3, P3, yoyIdx, products, portfolio };
}

// ---------- rendering ----------
function renderHeadline(a) {
  const { portfolio: pf, products, months, L3, last } = a;
  const period = periodLabel(months, L3);
  document.getElementById('pg-period').textContent = `Organic search · ${period} · GA4 + Google Search Console`;
  const grew = products.filter((p) => p.qoq !== null && p.qoq > 0).length;
  const rated = products.filter((p) => p.qoq !== null).length;
  const leaders = products
    .filter((p) => p.qoq !== null && p.clickGain > 0)
    .sort((x, y) => y.clickGain - x.clickGain)
    .slice(0, 3)
    .map((p) => `<strong>${esc(p.label)}</strong>`);
  const dir = (v) => (v >= 0 ? 'up' : 'down');
  let html = `Product pages earned <strong>${formatNumber(pf.clicks)}</strong> organic search clicks in ${period}`;
  if (pf.qoq !== null) html += `, ${dir(pf.qoq)} <strong>${Math.abs(pf.qoq).toFixed(1)}%</strong> on the previous three months`;
  if (pf.yoy !== null) html += ` and ${dir(pf.yoy)} ${Math.abs(pf.yoy).toFixed(1)}% year over year in ${monthName(months[last], { month: 'long' })}`;
  html += '.';
  if (rated) html += ` ${grew} of ${rated} products grew${leaders.length ? `, led by ${leaders.join(leaders.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ' and $1')}` : ''}.`;
  document.getElementById('pg-headline').innerHTML = html;
}

function kpi(label, value, deltaHtml, foot) {
  return `<div class="stat-tile pg-kpi">
    <div class="stat-tile__label">${label}</div>
    <div class="stat-tile__value">${value}</div>
    <div class="stat-tile__delta">${deltaHtml}</div>
    ${foot ? `<div class="pg-kpi__foot">${foot}</div>` : ''}
  </div>`;
}

function renderKpis(a) {
  const { portfolio: pf, months, last } = a;
  const mon = monthName(months[last], { month: 'short' });
  const qoq = (v) => (v === null ? '<span class="delta new">n/a</span>' : `${deltaChip(v)} <span class="pg-vs">vs prior 3 months</span>`);
  const yoyFoot = (v) => (v === null ? '' : `${mon} year over year: <strong class="${v >= 0 ? 'pg-up' : 'pg-down'}">${signedPct(v)}</strong>`);
  const sharePts = pf.share !== null && pf.sharePrev !== null ? (pf.share - pf.sharePrev) * 100 : null;
  const shareDelta =
    sharePts === null
      ? ''
      : `<span class="delta ${Math.abs(sharePts) < 0.05 ? 'flat' : sharePts > 0 ? 'up' : 'down'}">${sharePts >= 0 ? '▲' : '▼'} ${Math.abs(sharePts).toFixed(1)} pts</span> <span class="pg-vs">vs prior 3 months</span>`;

  document.getElementById('pg-kpis').innerHTML = [
    kpi('Organic clicks to product pages', compact(pf.clicks), qoq(pf.qoq), yoyFoot(pf.yoy)),
    kpi('Organic sessions (GA4)', compact(pf.sessions), qoq(pf.sessionsQoq), yoyFoot(pf.sessionsYoy)),
    kpi('Key events from organic', formatNumber(pf.keyEvents), qoq(pf.keyEventsQoq), 'Demo, trial and download actions'),
    kpi(
      'Product-name searches',
      compact(pf.demand),
      pf.demandYoy === null ? '<span class="delta new">n/a</span>' : `${deltaChip(pf.demandYoy)} <span class="pg-vs">year over year</span>`,
      'Impressions for queries naming a product'
    ),
    kpi('Share of site organic clicks', pf.share === null ? '—' : `${(pf.share * 100).toFixed(1)}%`, shareDelta, 'Product pages vs all netwrix.com'),
  ].join('');
}

function renderMetricToggle() {
  const el = document.getElementById('pg-metric');
  el.innerHTML = METRICS.map(
    (m) => `<button type="button" role="tab" data-metric="${m.key}" class="${m.key === state.metric ? 'active' : ''}" aria-selected="${m.key === state.metric}">${m.label}</button>`
  ).join('');
  el.onclick = (e) => {
    const b = e.target.closest('button[data-metric]');
    if (!b) return;
    state.metric = b.dataset.metric;
    renderMetricToggle();
    renderChart(state.analysis);
  };
}

function renderChart(a) {
  const metric = METRICS.find((m) => m.key === state.metric);
  // Page-based metrics start at the first full post-migration month; before it
  // most product pages lived at different URLs and would read as a collapse.
  const start = metric.pageBased ? a.firstClean : 0;
  const idxs = range(start, a.last);
  const labels = idxs.map((i) => monthName(a.months[i], { month: 'short', year: '2-digit' }));
  const val = (p, i) => p.monthly[i][metric.key] || 0;

  let datasets;
  const focus = state.focus && a.products.find((p) => p.key === state.focus);
  if (focus) {
    datasets = [
      {
        type: 'bar',
        label: `${focus.label} — ${metric.label}`,
        data: idxs.map((i) => val(focus, i)),
        backgroundColor: idxs.map((i) => (a.L3.includes(i) ? '#5851DB' : 'rgba(88,81,219,0.45)')),
        borderRadius: 4,
      },
    ];
    const ly = idxs.map((i) => (i - 12 >= (metric.pageBased && !focus.hasLegacyPaths ? a.firstClean : 0) ? val(focus, i - 12) : null));
    if (ly.some((v) => v !== null)) {
      datasets.push({ type: 'line', label: 'Same month last year', data: ly, borderColor: '#F4B400', borderDash: [5, 4], pointRadius: 0, borderWidth: 2, spanGaps: false });
    }
  } else {
    const ranked = [...a.products].sort((x, y) => sumAt(y.monthly, a.L3, metric.key) - sumAt(x.monthly, a.L3, metric.key));
    const top = ranked.slice(0, TOP_N);
    const rest = ranked.slice(TOP_N);
    datasets = top.map((p, k) => ({
      label: p.label,
      data: idxs.map((i) => val(p, i)),
      backgroundColor: COLORS[k],
      borderRadius: 2,
      stack: 's',
    }));
    if (rest.length) {
      datasets.push({
        label: `Other ${rest.length} products`,
        data: idxs.map((i) => rest.reduce((n, p) => n + val(p, i), 0)),
        backgroundColor: OTHER_COLOR,
        borderRadius: 2,
        stack: 's',
      });
    }
  }

  document.getElementById('pg-chart-title').textContent = focus
    ? `${focus.label}: monthly ${metric.long}`
    : `Monthly ${metric.long} by product`;
  document.getElementById('pg-chart-sub').innerHTML =
    `${metric.source}${metric.pageBased ? ' · from the first full month after the site migration' : ''}` +
    (focus ? ` · <button type="button" class="pg-link" id="pg-clear">← All products</button>` : ' · top 6 products, the rest grouped');
  const clear = document.getElementById('pg-clear');
  if (clear) clear.onclick = () => setFocus(null);

  if (state.chart) state.chart.destroy();
  state.chart = new Chart(document.getElementById('pg-trend'), {
    type: 'bar',
    data: { labels, datasets },
    options: {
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
            footer: (items) =>
              focus || items.length < 2 ? '' : `Total: ${formatNumber(items.reduce((n, it) => n + (it.parsed.y || 0), 0))}`,
          },
        },
      },
      scales: {
        x: { stacked: !focus, ticks: { color: 'rgba(252,250,245,0.55)', font: { size: 11 } }, grid: { display: false } },
        y: {
          stacked: !focus,
          beginAtZero: true,
          ticks: { color: 'rgba(252,250,245,0.55)', font: { size: 11 }, callback: (v) => compact(v) },
          grid: { color: 'rgba(252,250,245,0.07)' },
        },
      },
    },
  });
}

function leaderCard(title, p, big, sub, values) {
  if (!p) return `<div class="pg-leader pg-leader--empty"><div class="pg-leader__title">${title}</div><div class="pg-sub">Not enough data yet</div></div>`;
  return `<button type="button" class="pg-leader" data-key="${p.key}">
    <div class="pg-leader__title">${title}</div>
    <div class="pg-leader__name">${esc(p.label)}</div>
    <div class="pg-leader__big">${big}</div>
    <div class="pg-leader__sub">${sub}</div>
    ${sparkline(values, { width: 220, height: 40, stretch: true })}
  </button>`;
}

function renderLeaders(a) {
  const ps = a.products;
  const fastest = ps.filter((p) => p.qoq !== null && p.clicksPrev >= MIN_LEADER_CLICKS && p.qoq > 0).sort((x, y) => y.qoq - x.qoq)[0];
  const biggest = ps.filter((p) => p.clickGain > 0 && p.qoq !== null).sort((x, y) => y.clickGain - x.clickGain)[0];
  const demand = ps.filter((p) => p.demandYoy !== null && p.demandLy >= MIN_LEADER_DEMAND && p.demandYoy > 0).sort((x, y) => y.demandYoy - x.demandYoy)[0];
  const el = document.getElementById('pg-leaders');
  el.innerHTML = [
    leaderCard('Fastest-growing product', fastest, fastest ? signedPct(fastest.qoq) : '', fastest ? `${formatNumber(fastest.clicks)} organic clicks, last 3 months vs prior 3` : '', fastest?.trend || []),
    leaderCard('Biggest gain in clicks', biggest, biggest ? `+${formatNumber(biggest.clickGain)}` : '', biggest ? `more organic clicks than the prior 3 months (${signedPct(biggest.qoq)})` : '', biggest?.trend || []),
    leaderCard(
      'Fastest-rising search demand',
      demand,
      demand ? signedPct(demand.demandYoy) : '',
      demand ? `searches naming ${esc(demand.label)}, year over year` : '',
      demand ? demand.monthly.map((r) => r.demandImpressions) : []
    ),
  ].join('');
  el.onclick = (e) => {
    const card = e.target.closest('[data-key]');
    if (card) setFocus(card.dataset.key);
  };
}

const COLUMNS = [
  { key: 'label', label: 'Product', sort: (p) => p.label.toLowerCase() },
  { key: 'clicks', label: 'Organic clicks<br><span>last 3 mo</span>', num: true },
  { key: 'qoq', label: 'vs prior<br><span>3 months</span>', num: true },
  { key: 'yoy', label: 'YoY<br><span id="pg-yoy-mon">latest month</span>', num: true },
  { key: 'sessions', label: 'Organic sessions<br><span>GA4</span>', num: true },
  { key: 'keyEvents', label: 'Key events<br><span>GA4</span>', num: true },
  { key: 'demandYoy', label: 'Search demand<br><span>YoY</span>', num: true },
  { key: 'mix', label: 'Share of<br><span>product clicks</span>', num: true },
  { key: 'trend', label: 'Monthly clicks<br><span>since migration</span>', nosort: true },
];

function renderTable(a) {
  const { key, dir } = state.sort;
  const col = COLUMNS.find((c) => c.key === key);
  const get = col.sort || ((p) => p[key]);
  const rows = [...a.products].sort((x, y) => {
    const vx = get(x);
    const vy = get(y);
    if (vx === null) return 1;
    if (vy === null) return -1;
    return (vx > vy ? 1 : vx < vy ? -1 : 0) * dir;
  });
  const pf = a.portfolio;
  const maxMix = Math.max(...a.products.map((p) => p.mix), 0.0001);
  const yoyMon = monthName(a.months[a.last], { month: 'short' });

  const head = COLUMNS.map(
    (c) =>
      `<th data-key="${c.key}" class="${c.num ? 'num' : ''} ${c.key === key ? 'sorted' : ''}" ${c.key === key ? `data-dir="${dir > 0 ? '▲' : '▼'}"` : ''}>${c.label.replace('latest month', yoyMon)}</th>`
  ).join('');
  const body = rows
    .map(
      (p) => `<tr class="data-row ${state.focus === p.key ? 'expanded' : ''}" data-key="${p.key}">
      <td><div class="pg-prod">${esc(p.label)}</div><div class="pg-fam">${esc(p.family || '')}</div></td>
      <td class="num"><strong>${formatNumber(p.clicks)}</strong></td>
      <td class="num">${p.qoq === null ? '<span class="delta new">New</span>' : deltaChip(p.qoq)}</td>
      <td class="num">${p.yoy === null ? '<span class="pg-muted">—</span>' : deltaChip(p.yoy)}</td>
      <td class="num">${formatNumber(p.sessions)} ${p.sessionsQoq === null ? '' : `<small class="${p.sessionsQoq >= 0 ? 'pg-up' : 'pg-down'}">${signedPct(p.sessionsQoq)}</small>`}</td>
      <td class="num">${formatNumber(p.keyEvents)}</td>
      <td class="num">${p.demandYoy === null ? '<span class="pg-muted">—</span>' : deltaChip(p.demandYoy)}</td>
      <td class="num"><div class="pg-bar"><span style="width:${((p.mix / maxMix) * 100).toFixed(1)}%"></span></div>${(p.mix * 100).toFixed(1)}%</td>
      <td>${sparkline(p.trend)}</td>
    </tr>`
    )
    .join('');
  const foot = `<tr class="pg-total">
    <td><div class="pg-prod">All products</div></td>
    <td class="num"><strong>${formatNumber(pf.clicks)}</strong></td>
    <td class="num">${pf.qoq === null ? '—' : deltaChip(pf.qoq)}</td>
    <td class="num">${pf.yoy === null ? '—' : deltaChip(pf.yoy)}</td>
    <td class="num">${formatNumber(pf.sessions)}</td>
    <td class="num">${formatNumber(pf.keyEvents)}</td>
    <td class="num">${pf.demandYoy === null ? '—' : deltaChip(pf.demandYoy)}</td>
    <td class="num">100%</td><td></td></tr>`;

  const wrap = document.getElementById('pg-table');
  wrap.innerHTML = `<table class="report-table pg-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`;
  wrap.querySelector('thead').onclick = (e) => {
    const th = e.target.closest('th[data-key]');
    const c = th && COLUMNS.find((x) => x.key === th.dataset.key);
    if (!c || c.nosort) return;
    state.sort = { key: c.key, dir: state.sort.key === c.key ? -state.sort.dir : c.key === 'label' ? 1 : -1 };
    renderTable(a);
  };
  wrap.querySelector('tbody').onclick = (e) => {
    const tr = e.target.closest('tr[data-key]');
    if (tr) setFocus(state.focus === tr.dataset.key ? null : tr.dataset.key);
  };
}

function setFocus(key) {
  state.focus = key;
  renderChart(state.analysis);
  renderTable(state.analysis);
  if (key) document.querySelector('.pg-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderMethod(a, data) {
  const L3 = periodLabel(a.months, a.L3);
  const P3 = periodLabel(a.months, a.P3);
  const items = [
    `<strong>Periods.</strong> Headline figures cover the last three complete months (${L3}) against the three before (${P3}). Year over year compares ${monthName(a.months[a.last])} with ${a.yoyIdx >= 0 ? monthName(a.months[a.yoyIdx]) : 'the same month last year'}.`,
    `<strong>Product pages.</strong> A product's pages are everything under <code>/products/&lt;product&gt;/</code> in every language (product overview, feature and sub-pages). The mapping lives in <code>config/products.json</code>.`,
    `<strong>Clicks and impressions</strong> come from Google Search Console. <strong>Sessions and key events</strong> come from GA4, counting Organic Search sessions whose landing page was a product page; key events are the GA4 ${data.keyEventMetric === 'conversions' ? 'conversions' : 'key events'} (demo, trial and download actions) in those sessions.`,
    `<strong>Search demand</strong> counts Search Console impressions for queries that name the product (e.g. "netwrix auditor", "pingcastle"), wherever on the site they land. It measures brand interest and is unaffected by URL changes, so it can be compared year over year across the migration.`,
    `<strong>Site migration (${data.migrationDate || 'n/a'}).</strong> Product pages moved to new URLs, so page-based numbers start from the first full month after it and earlier months are not compared. Search Console withholds rare queries for privacy, so demand figures are a floor, not a total.`,
  ];
  if (data.errors?.length) items.push(`<strong>Data gaps.</strong> ${data.errors.length} API call(s) failed in the last refresh; affected figures read as zero.`);
  document.getElementById('pg-method-list').innerHTML = items.map((i) => `<li>${i}</li>`).join('');
}

export async function bootProductsPage() {
  renderHeader();
  renderFooter();
  try {
    const res = await fetch(`data/products.json?v=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    setUpdatedBadge(data.generatedAt, data.sample);
    const a = analyse(data);
    state.analysis = a;
    renderHeadline(a);
    renderKpis(a);
    renderMetricToggle();
    renderChart(a);
    renderLeaders(a);
    renderTable(a);
    renderMethod(a, data);
  } catch (err) {
    document.getElementById('pg-headline').textContent = '';
    document.getElementById('pg-table').innerHTML = `<div class="error-state">Could not load product data (${esc(err.message)}). Run the "Update product data" workflow to generate it.</div>`;
  }
}
