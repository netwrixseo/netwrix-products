# Netwrix Organic Growth by Product

A one-page, board-ready report on how organic search is growing for each Netwrix product. It is a static
site on GitHub + Netlify: a GitHub Action pulls GA4 and Google Search Console data every day, commits it as
JSON, and Netlify redeploys.

**➡️ Setting it up? Start with [SETUP.md](./SETUP.md).**

## What it shows

- **Headline:** an auto-written summary, e.g. "Product pages earned 137,824 organic clicks in Aug–Oct 2026,
  up 11.5% on the previous three months. 16 of 17 products grew, led by…"
- **Five KPIs:** organic clicks to product pages (Search Console), organic sessions and key events (GA4),
  product-name search demand, and product pages' share of all site organic clicks. Each compares the last
  three complete months with the three before, plus year over year for the latest month.
- **Monthly chart** stacked by product, switchable between clicks, sessions, key events and search demand.
- **Growth leaders:** fastest-growing product, biggest gain in clicks, fastest-rising search demand.
- **Product table:** sortable, with share of clicks and a trend line per product. Click a product to chart it
  alone against the same month last year.

## How products are measured

| Measure | Source | Definition |
|---|---|---|
| Organic clicks, impressions | Search Console | Pages under `/<lang>/products/<product>/`, every language |
| Organic sessions, key events | GA4 | Organic Search sessions whose landing page is one of those pages |
| Search demand | Search Console | Impressions for queries naming the product, wherever they land |

Products, URL slugs and demand patterns live in [`config/products.json`](./config/products.json); edit it and
the next run picks the change up.

**The October 2025 site migration.** Product pages changed URL then, so page-based numbers start at the
first full month after it (November 2025) and earlier months are not compared. Search demand is query-based,
so it is unaffected and covers the full ~15 months Search Console keeps. To extend a product's page numbers
back, add its old paths as `legacyPaths` (e.g. `["auditor.html"]`) - only once the list is complete, or the
earlier months undercount.

## Layout

```
config/products.json             Product -> URL slugs + demand regex
config/site.json                 Migration date
scripts/fetch-products.mjs       Daily pipeline -> public/data/products.json
scripts/generate-sample-products.mjs  Placeholder data for preview
scripts/test-products.mjs        Regex + reporting-window tests
public/index.html                The report (plain HTML/CSS/JS, Chart.js vendored)
netlify/edge-functions/auth.js   Password gate
.github/workflows/update-data.yml  Daily cron + manual trigger
```

## Local preview

```bash
npm install
npm run sample-data
npx serve public
```
