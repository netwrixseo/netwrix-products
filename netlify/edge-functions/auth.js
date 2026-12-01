/**
 * Password gate in front of the whole dashboard.
 *
 * A single password, no username. HTTP Basic Auth was the obvious way to do
 * this, but the browser's own dialog always renders a username field that
 * can't be suppressed, so this serves its own login form instead and keeps a
 * signed session cookie.
 *
 * Netlify's built-in password protection is a paid feature; this does the same
 * on any plan. The password lives in a Netlify environment variable, never in
 * the repository.
 *
 * Set in Netlify under Site configuration -> Environment variables:
 *   DASHBOARD_PASSWORD  (required)
 */

const COOKIE = 'nwx_products_session';
const SESSION_DAYS = 30;
const LOGIN_PATH = '/__login';

/** Length-independent comparison, so a wrong guess reveals nothing by timing. */
function safeEqual(a, b) {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  let diff = bufA.length ^ bufB.length;
  const max = Math.max(bufA.length, bufB.length);
  for (let i = 0; i < max; i += 1) diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  return diff === 0;
}

/**
 * The session cookie is the expiry timestamp plus an HMAC of it, so it can't be
 * forged or its lifetime extended. Keying on the password means changing the
 * password invalidates every existing session.
 */
async function signExpiry(expiry, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(expiry)));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sessionIsValid(cookieHeader, secret) {
  const match = (cookieHeader || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return false;

  const [expiry, signature] = decodeURIComponent(match[1]).split('.');
  if (!expiry || !signature) return false;
  if (!/^\d+$/.test(expiry) || Number(expiry) < Date.now()) return false;

  return safeEqual(signature, await signExpiry(expiry, secret));
}

/** Only same-origin paths, so the login form can't be turned into an open redirect. */
function safeNext(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

function loginPage(next, error) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>Netwrix Organic Growth by Product</title>
<style>
  :root { --nightwatch:#1A1536; --access-white:#FCFAF5; --vigilant-blue:#5851DB; --flashpoint-orange:#F36A1D; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:linear-gradient(180deg,#232058 0%,var(--nightwatch) 100%); color:var(--access-white);
         font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; padding:24px; }
  .card { width:100%; max-width:380px; background:#26214e; border:1px solid rgba(252,250,245,.1);
          border-radius:12px; padding:32px; box-shadow:0 8px 32px rgba(0,0,0,.35); }
  .brand { font-weight:800; font-size:22px; letter-spacing:-.02em; margin-bottom:4px; }
  .sub { color:rgba(252,250,245,.62); font-size:13px; margin-bottom:24px; }
  label { display:block; font-size:12.5px; color:rgba(252,250,245,.62); margin-bottom:7px; }
  input { width:100%; padding:11px 14px; font-size:14px; border-radius:8px; color:var(--access-white);
          background:rgba(252,250,245,.06); border:1px solid rgba(252,250,245,.18); font-family:inherit; }
  input:focus { outline:none; border-color:var(--vigilant-blue); }
  button { width:100%; margin-top:16px; padding:11px 14px; font-size:14px; font-weight:650; cursor:pointer;
           border:none; border-radius:8px; background:var(--vigilant-blue); color:var(--access-white); font-family:inherit; }
  button:hover { background:#4641AF; }
  .error { margin-bottom:16px; padding:9px 12px; border-radius:8px; font-size:13px;
           background:rgba(243,106,29,.14); color:var(--flashpoint-orange); }
  .foot { margin-top:22px; text-align:center; font-size:11.5px; color:rgba(252,250,245,.4); }
</style>
</head>
<body>
  <form class="card" method="POST" action="${LOGIN_PATH}">
    <div class="brand">netwrix</div>
    <div class="sub">Organic Growth by Product</div>
    ${error ? `<div class="error">${error}</div>` : ''}
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autofocus autocomplete="current-password" />
    <input type="hidden" name="next" value="${next.replace(/"/g, '&quot;')}" />
    <button type="submit">View report</button>
    <div class="foot">Created &amp; managed by Netwrix's awesome SEO Team</div>
  </form>
</body>
</html>`;
}

function htmlResponse(body, status) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export default async (request, context) => {
  const expectedPassword = Deno.env.get('DASHBOARD_PASSWORD');

  // Fail closed. Without a password configured the site stays shut rather than
  // quietly serving the report to anyone who finds the URL - a broken access
  // control should be obvious, not silent.
  if (!expectedPassword) {
    return new Response(
      'This dashboard is not configured yet: DASHBOARD_PASSWORD is unset in the Netlify environment.',
      { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
    );
  }

  const url = new URL(request.url);

  if (request.method === 'POST' && url.pathname === LOGIN_PATH) {
    const form = await request.formData();
    const next = safeNext(form.get('next'));

    if (!safeEqual(String(form.get('password') ?? ''), expectedPassword)) {
      return htmlResponse(loginPage(next, 'Incorrect password.'), 401);
    }

    const expiry = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
    const cookie = `${expiry}.${await signExpiry(expiry, expectedPassword)}`;
    return new Response(null, {
      status: 303,
      headers: {
        Location: next,
        'Cache-Control': 'no-store',
        'Set-Cookie':
          `${COOKIE}=${encodeURIComponent(cookie)}; Path=/; Max-Age=${SESSION_DAYS * 24 * 60 * 60}` +
          '; HttpOnly; Secure; SameSite=Lax',
      },
    });
  }

  if (await sessionIsValid(request.headers.get('cookie'), expectedPassword)) {
    const response = await context.next();
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }

  // Anything else, including the data JSON, gets the login form.
  return htmlResponse(loginPage(safeNext(url.pathname + url.search)), 401);
};

export const config = { path: '/*' };
