# Netwrix Organic Growth by Product

A one-page, board-ready report on how organic search is growing for each Netwrix product. It is a static
site on GitHub + Netlify: a GitHub Action pulls GA4 and Google Search Console data every day, commits it as
JSON, and Netlify redeploys.

**➡️ Setting it up? Start with [SETUP.md](./SETUP.md).**

## What it shows

- **Period presets** (last 30 / 90 days, last 6 / 12 months), compared **vs the previous period** or **vs last
  year**, and a **Counting** switch: product pages + associated content, product pages only, or content only.
  The choice is kept in the address (`?period=d30&compare=yoy&scope=all`), so a view can be bookmarked.
- **Auto-written headline** and six KPIs: organic clicks, organic sessions, key events, AI-referred sessions,
  product-name search demand, and share of all netwrix.com organic clicks.
- **Chart** stacked by product (daily, weekly or monthly bars depending on the period), switchable between
  clicks, sessions, key events, AI sessions and search demand. Click a product to see its traffic by source
  (product pages, blog posts, guides, webinars…) and its top pages.
- **Where the clicks come from:** clicks by page type across all products.
- **Growth leaders** and a sortable **product table**.
- **AI assistant traffic:** sessions referred by ChatGPT, Perplexity, Gemini, Copilot, Claude and others, per
  product, with a chart that follows the selected product.

## How products are measured

| Bucket | Definition |
|---|---|
| Product pages | Everything under `/<lang>/products/<product>/`, every language |
| Associated content | Every other page tagged with the product in Sanity (`products_tax`): blog posts, guides, webinars, free tools, news… Read live from Sanity each run, so newly tagged posts count automatically. A page tagged with several products is split equally |
| Search demand | Search Console impressions for queries naming the product, wherever they land |

Clicks come from Search Console; organic sessions and key events from GA4 (Organic Search channel, by landing
page); AI sessions from GA4 sessions whose source is an AI assistant (list in `scripts/lib/ai.mjs`).

Products, URL slugs, Sanity taxonomy ids and demand patterns live in [`config/products.json`](./config/products.json).

**The October 2025 site migration.** Pages changed URL then, so page-based comparisons are only shown when the
comparison period starts after it. Search demand is query-based and unaffected.

## Layout

```
config/products.json             Product -> URL slugs + demand regex
config/site.json                 Migration date
scripts/fetch-products.mjs       Daily pipeline: Sanity + GSC + GA4 -> public/data/products.json
scripts/lib/sanity.mjs           Sanity product tags -> page map
scripts/lib/ai.mjs               AI assistant referral sources
scripts/generate-sample-products.mjs  Placeholder data for preview
scripts/test-products.mjs        Regex + reporting-window tests
public/index.html                The report (plain HTML/CSS/JS, Chart.js vendored)
.github/workflows/update-data.yml  Daily cron + manual trigger
```

## Local preview

```bash
npm install
npm run sample-data
npx serve public
```
