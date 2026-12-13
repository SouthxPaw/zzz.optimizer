/**
 * Cloudflare Worker: Enka API Proxy for ZZZ Optimizer
 *
 * This worker proxies requests to the Enka Network API to avoid CORS issues
 * when making requests from the browser.
 *
 * Deployment Instructions:
 * 1. Go to https://dash.cloudflare.com/
 * 2. Sign up or log in (free account is fine)
 * 3. Go to "Workers & Pages" in the sidebar
 * 4. Click "Create Application" → "Create Worker"
 * 5. Name it something like "enka-zzz-proxy"
 * 6. Click "Deploy", then "Edit Code"
 * 7. Replace the default code with this file's contents
 * 8. Click "Save and Deploy"
 * 9. Copy your worker URL (e.g., https://enka-zzz-proxy.your-username.workers.dev)
 * 10. Put your worker URL in enkaProxyUrl in src/environments/environment.ts
 *     and environment.prod.ts. That URL ships in the built app, so treat it
 *     as public: this worker only ever forwards to Enka's ZZZ profile
 *     endpoint for a numeric UID.
 *
 * Rate limiting needs a binding that the dashboard cannot add, so deploy with
 * Wrangler instead (wrangler.toml in the repo root sets it up):
 *   npx wrangler login     (once)
 *   npx wrangler deploy
 * Without the binding the worker still runs, just without the limit.
 */

/**
 * Sites allowed to call this worker from a browser. Requests from any other
 * site are refused. Requests with no Origin header (scripts, curl) are not
 * blocked here - the per-IP rate limit is what covers those.
 */
const ALLOWED_ORIGINS = ['https://southxpaw.github.io'];

/** Local builds: npm start (4200) and npm run start:local (8080), any port. */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function isAllowedOrigin(origin) {
  return ALLOWED_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin);
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin');

    // A browser always sends Origin on a cross-site request, so this stops
    // other websites from using the worker. It cannot stop scripts, which
    // can leave Origin out; the rate limit below is for those.
    if (origin !== null && !isAllowedOrigin(origin)) {
      return new Response(
        JSON.stringify({ error: 'origin_not_allowed' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Handle CORS preflight requests
    if (request.method === 'OPTIONS') {
      return handleOptions(request);
    }

    // Per-IP limit (set in wrangler.toml). Approximate and counted per
    // Cloudflare location. Skipped if the binding is not configured, so a
    // dashboard deploy without it keeps working.
    if (env && env.ENKA_LIMITER) {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.ENKA_LIMITER.limit({ key: ip });
      if (!success) {
        return new Response(
          JSON.stringify({ error: 'proxy_rate_limited' }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '60',
              'Cache-Control': 'no-store, max-age=0',
              ...corsHeaders(origin)
            }
          }
        );
      }
    }

    // Parse the request URL
    const url = new URL(request.url);
    const uid = url.searchParams.get('uid');

    // Callers can opt out of caching with ?fresh=1. A user who just changed
    // gear in game and imports immediately would otherwise get a cached
    // pre-change response and be told their builds are already up to date.
    const wantsFresh = url.searchParams.get('fresh') === '1';

    // Validate UID parameter
    if (!uid) {
      return new Response(
        JSON.stringify({ error: 'Missing required parameter: uid' }),
        {
          status: 400,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    }

    // Validate UID format (should be numeric)
    if (!/^\d+$/.test(uid)) {
      return new Response(
        JSON.stringify({ error: 'Invalid UID format. UID must be numeric.' }),
        {
          status: 400,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    }

    try {
      // Construct Enka API URL
      const enkaUrl = `https://enka.network/api/zzz/uid/${uid}`;

      console.log(`Proxying request to: ${enkaUrl}`);

      // Fetch from Enka API. On a fresh request also bypass Cloudflare's own
      // edge cache, otherwise the worker can still be served a stored copy.
      const enkaResponse = await fetch(enkaUrl, {
        headers: {
          'User-Agent': 'ZZZ-Optimizer-Cloudflare-Worker/1.0'
        },
        ...(wantsFresh ? { cf: { cacheTtl: 0, cacheEverything: false } } : {})
      });

      // Get the response data
      const data = await enkaResponse.text();

      // Enka sometimes answers 200 with an HTML page instead of JSON - a
      // maintenance notice, a Cloudflare challenge, or an edge error page.
      // Passing that through means the client tries to parse HTML as a profile
      // and fails deep inside the transform with an unreadable error, so
      // translate it into a status the client already explains properly.
      //
      // Only 2xx is rewritten: an error status that happens to carry an HTML
      // body still has a meaningful code (404, 424, ...) that must survive.
      if (enkaResponse.ok && !looksLikeJson(enkaResponse, data)) {
        console.error('Enka returned a non-JSON 200 response; treating as unavailable.');

        return new Response(
          JSON.stringify({
            error: 'upstream_not_json',
            details: 'Enka Network returned a non-JSON response.'
          }),
          {
            status: 503,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store, max-age=0',
              ...corsHeaders(origin)
            }
          }
        );
      }

      // Return response with CORS headers
      return new Response(data, {
        status: enkaResponse.status,
        headers: {
          'Content-Type': 'application/json',
          ...corsHeaders(origin),
          // Cache for 5 minutes (300 seconds) to reduce API calls.
          // ?fresh=1 skips the cache so a manual import always sees current
          // data. Enka applies its own TTL on top of this either way.
          'Cache-Control': wantsFresh
            ? 'no-store, max-age=0'
            : 'public, max-age=300, s-maxage=300'
        }
      });

    } catch (error) {
      console.error('Error fetching from Enka API:', error);

      // A throw here means we never got an HTTP response from Enka at all
      // (DNS, TLS, connection refused, timeout). That is distinct from Enka
      // answering with an error status, which is passed through untouched
      // above so the client can tell 404 from 424 from 500.
      return new Response(
        JSON.stringify({
          error: 'upstream_unreachable'
          // error.message stays in the worker log only
        }),
        {
          status: 502,
          headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin)
          }
        }
      );
    }
  }
};

/**
 * Decide whether an upstream response is really JSON.
 *
 * The body is checked as well as the header because an edge error page can be
 * served with a JSON content type, and Enka's own 200s are always objects.
 */
function looksLikeJson(response, body) {
  const contentType = response.headers.get('Content-Type') || '';

  if (!contentType.toLowerCase().includes('json')) {
    return false;
  }

  // A ZZZ profile is always a JSON object. Anything else at the top level
  // (most obviously a leading "<" from HTML) is not a profile.
  return body.trimStart().startsWith('{');
}

/**
 * Handle CORS preflight OPTIONS requests
 */
function handleOptions(request) {
  const headers = request.headers;
  const origin = headers.get('Origin');

  if (
    headers.get('Origin') !== null &&
    headers.get('Access-Control-Request-Method') !== null &&
    headers.get('Access-Control-Request-Headers') !== null
  ) {
    // Handle CORS preflight requests
    return new Response(null, {
      headers: {
        ...corsHeaders(origin),
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Max-Age': '86400', // 24 hours
      }
    });
  } else {
    // Handle standard OPTIONS request
    return new Response(null, {
      headers: {
        Allow: 'GET, OPTIONS',
      }
    });
  }
}

/**
 * CORS headers. Only reached for an allowed origin or no origin at all, so
 * the allowed origin is echoed back; with no origin there is nothing to allow.
 */
function corsHeaders(origin) {
  return {
    ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}
