# Setup

This reuses the Google service account the SEO reporting dashboard already uses, so there is no new Google
setup. Four steps.

## 1. Make the repository private

Everything in `public/data/` (organic traffic by product) is readable by anyone who can see the repository,
whatever the site password. Settings → General → Danger Zone → Change visibility → Private. This is free and
does not affect Actions or Netlify.

## 2. Add the GitHub Actions secrets

Settings → Secrets and variables → Actions → New repository secret. Use the same values as in
`netwrixseo/seo-reporting`:

| Name | Value |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_KEY` | The service account JSON key, as-is |
| `GA4_PROPERTY_ID` | Numeric GA4 property ID |
| `GSC_SITE_URL` | Search Console property, e.g. `sc-domain:netwrix.com` |

GitHub secrets cannot be copied between repositories, so they have to be pasted again here. The service
account already has Viewer access to GA4 and Search Console; no change is needed there.

## 3. Run the workflow

Actions → "Update product data" → Run workflow. A successful run commits `public/data/products.json` and the
yellow "sample data" banner disappears. It then runs daily at 12:30 UTC. If a secret is missing the run logs
a warning and leaves the data untouched.

## 4. Connect Netlify

1. Netlify → Add new site → Import an existing project → this repository and its default branch.
   `netlify.toml` already sets the publish directory (`public`) and no build command.
2. Site configuration → Environment variables → add `DASHBOARD_PASSWORD` (the shared password).
3. Deploys → Trigger deploy. Edge functions read the variable at deploy time.

The site fails closed: without `DASHBOARD_PASSWORD` it returns 503 instead of the report.

## Changing products

Edit `config/products.json`:

- `paths`: URL slugs under `/products/`; several are allowed (`["1secure", "1secure-msps"]`).
- `demand`: a lowercase RE2 regex matched against search queries. Avoid bare generic words ("auditor",
  "access analyzer" also matches AWS) - pair them with "netwrix" or use the product's distinctive name.
- `family`: the group shown under the product name.
- `legacyPaths` (optional): pre-migration paths, so months before November 2025 count too.

Run `npm test` after editing to check every pattern is a valid regex.
