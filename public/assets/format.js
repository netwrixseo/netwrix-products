// Shared formatting + metric metadata used across all pages.

export const CATEGORIES = [
  { key: 'pipeline-driving-urls', label: 'Pipeline-Driving URLs' },
  { key: 'platform-pages', label: 'Platform Pages' },
  { key: 'product-pages', label: 'Product Pages' },
  { key: 'use-case-pages', label: 'Use Case Pages' },
];

// Search clicks are the headline traffic number throughout the report, so the
// GA4 side deliberately leaves session counts out - two different measures of
// "visits" sitting side by side invited more questions than they answered.
// The pipeline still collects them; only the display drops them.
export const GA4_METRICS = [
  { key: 'totalUsers', label: 'Users', good: 'up', decimals: 0 },
  { key: 'conversions', label: 'Conversions', good: 'up', decimals: 0 },
];

export const GSC_METRICS = [
  { key: 'clicks', label: 'Clicks', good: 'up', decimals: 0 },
  { key: 'impressions', label: 'Impressions', good: 'up', decimals: 0 },
  { key: 'ctr', label: 'CTR', good: 'up', decimals: 1, percent: true },
  { key: 'position', label: 'Avg Position', good: 'down', decimals: 1 },
];

export function formatNumber(value, decimals = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatMetricValue(metric, value) {
  if (metric.percent) return `${formatNumber(value * 100, metric.decimals)}%`;
  return formatNumber(value, metric.decimals);
}

export function formatDate(isoDate) {
  if (!isoDate) return '—';
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function formatDateRange(range) {
  if (!range) return 'Not enough data yet';
  return `${formatDate(range.start)} – ${formatDate(range.end)}`;
}

/**
 * Renders a colored delta chip. `good` is 'up' or 'down' - which direction
 * counts as an improvement for this metric (e.g. lower Avg Position is good).
 */
export function deltaChip(changePct, good = 'up') {
  if (changePct === null || changePct === undefined) {
    return `<span class="delta new">New</span>`;
  }
  const rounded = Math.round(changePct * 10) / 10;
  if (Math.abs(rounded) < 0.05) {
    return `<span class="delta flat">0%</span>`;
  }
  const isIncrease = rounded > 0;
  const isGood = good === 'up' ? isIncrease : !isIncrease;
  const arrow = isIncrease ? '▲' : '▼';
  const cls = isGood ? 'up' : 'down';
  return `<span class="delta ${cls}">${arrow} ${Math.abs(rounded)}%</span>`;
}

export function relativeTime(isoTimestamp) {
  if (!isoTimestamp) return 'never';
  const then = new Date(isoTimestamp).getTime();
  const diffMs = Date.now() - then;
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

/** Percent change, null when there's no meaningful baseline. */
export function changePct(current, previous) {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

/**
 * A year-over-year change is only worth a percentage when last year had enough
 * clicks to compare against. Two clicks last year and 452 now is "+22,500%" -
 * arithmetically true and useless - so below this the answer is "New".
 */
export const MIN_YOY_BASELINE = 20;

export function yoyClicksChange(current, previous) {
  if (previous < MIN_YOY_BASELINE) return previous === 0 && current === 0 ? 0 : null;
  return changePct(current, previous);
}

/** YoY click change for one page, or null (rendered "New") on a thin baseline. */
export function entryYoyClicksChange(entry) {
  const { current, previous } = entry.gsc.yoy;
  return yoyClicksChange(current.clicks, previous.clicks);
}
