// Reads product-tagged content from Sanity and turns it into a path -> product
// map, so Search Console and GA4 rows for blogs, guides, webinars and other
// associated pages can be bucketed by product.
//
// The production dataset is public, so this needs no token.

const EXCLUDED_TAX_SLUGS = ['all', 'other'];

// Sanity document type -> label shown in the report.
export const CONTENT_TYPES = {
  blogs: 'Blog posts',
  guides: 'Guides',
  freeware: 'Free tools',
  webinars: 'Webinars',
  solutions: 'Solution pages',
  news: 'News',
  events: 'Events',
  podcasts: 'Podcasts',
  research: 'Research',
  publications: 'Research',
  customer_stories: 'Customer stories',
  integrations: 'Integrations',
};
export const contentTypeLabel = (type) => CONTENT_TYPES[type] || 'Other pages';

/**
 * Normalises a full URL (GSC) or path (GA4) to the Sanity slug form:
 * "https://netwrix.com/en/resources/blog/x/?a=1" -> "resources/blog/x".
 * The language prefix is dropped because every translation shares one slug.
 */
export function pathKey(urlOrPath) {
  let p = String(urlOrPath || '');
  p = p.replace(/^https?:\/\/[^/]+/i, '');
  p = p.split(/[?#]/)[0];
  p = p.toLowerCase().replace(/^\/+|\/+$/g, '');
  p = p.replace(/^([a-z]{2}(-[a-z]{2})?)(\/|$)/, '');
  return p;
}

/** Product pages are anything under products/ - those are counted by path, not by tag. */
export const isProductPath = (key) => key === 'products' || key.startsWith('products/');

async function groq(cfg, query, params = {}) {
  const url = new URL(`https://${cfg.projectId}.apicdn.sanity.io/v${cfg.apiVersion}/data/query/${cfg.dataset}`);
  url.searchParams.set('query', query);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(`$${k}`, JSON.stringify(v));
  url.searchParams.set('perspective', 'published');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sanity query failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).result;
}

/** Every published document with a slug and at least one product tag. Paged by _id. */
export async function fetchTaggedContent(cfg) {
  const out = [];
  let after = '';
  for (;;) {
    const batch = await groq(
      cfg,
      `*[defined(attributes.slug) && count(attributes.products) > 0 && _id > $after
         && !(_id in path("drafts.**"))] | order(_id asc)[0...500]{
         _id, _type, "slug": attributes.slug,
         "tax": attributes.products[].reference._ref
       }`,
      { after }
    );
    out.push(...batch);
    if (batch.length < 500) break;
    after = batch[batch.length - 1]._id;
  }
  const excluded = await groq(cfg, `*[_type == "products_tax" && slug in $s]._id`, { s: EXCLUDED_TAX_SLUGS });
  return { docs: out, excludedTaxIds: new Set(excluded) };
}

/**
 * Builds path -> { type, products: { key: weight } }. A page tagged with several
 * products has its traffic split equally between them, so product totals still
 * add up to the real total.
 */
export function buildContentMap(docs, products, excludedTaxIds = new Set()) {
  const taxToKey = new Map();
  for (const p of products) for (const id of p.sanityTaxIds || []) taxToKey.set(id, p.key);

  const map = new Map();
  const unmappedTax = new Map();
  for (const d of docs) {
    const key = pathKey(d.slug);
    if (!key || isProductPath(key)) continue;
    const keys = new Set();
    for (const id of d.tax || []) {
      if (!id || excludedTaxIds.has(id)) continue;
      const k = taxToKey.get(id);
      if (k) keys.add(k);
      else unmappedTax.set(id, (unmappedTax.get(id) || 0) + 1);
    }
    if (!keys.size) continue;
    const w = 1 / keys.size;
    map.set(key, { type: d._type, products: Object.fromEntries([...keys].map((k) => [k, w])) });
  }
  return { map, unmappedTax: Object.fromEntries(unmappedTax) };
}
