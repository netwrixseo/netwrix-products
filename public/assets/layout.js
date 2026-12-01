import { relativeTime } from './format.js';

export function renderHeader() {
  const header = document.getElementById('app-header');
  if (!header) return;
  header.innerHTML = `
    <div class="sample-banner" id="sample-banner">
      Showing sample data. Run the "Update product data" workflow to load live GA4 and Search Console numbers. See SETUP.md.
    </div>
    <div class="site-header">
      <div class="site-header__inner">
        <a class="site-header__logo" href="index.html" aria-label="Netwrix home"><img src="netwrix-logo.png" alt="Netwrix" width="130" height="26" /></a>
        <span class="site-header__title pg-title-always">Organic Growth by Product</span>
        <span class="updated-badge" id="updated-badge" style="margin-left:auto"></span>
      </div>
    </div>
  `;
}

export function setUpdatedBadge(generatedAt, sample) {
  const badge = document.getElementById('updated-badge');
  if (badge) badge.innerHTML = generatedAt ? `<strong>Data updated</strong> ${relativeTime(generatedAt)}` : '';
  if (sample) document.getElementById('sample-banner')?.classList.add('visible');
}

export function renderFooter() {
  const footer = document.getElementById('app-footer');
  if (!footer) return;
  footer.innerHTML = `
    <div class="site-footer">
      <div class="site-footer__credit">Created &amp; managed by Netwrix's SEO Team, with help from the amazing Mariel Grinstein</div>
      GA4 &amp; Search Console data refreshed daily via GitHub Actions
    </div>
  `;
}
