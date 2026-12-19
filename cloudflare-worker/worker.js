const DEFAULT_BACKEND_ORIGIN = 'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api';

function jsonError(status, code, message, extra = {}) {
  return new Response(
    JSON.stringify({
      success: false,
      code,
      message,
      data: { code, ...extra },
      meta: { timestamp: new Date().toISOString() },
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
      },
    }
  );
}

function normalizeOrigin(raw) {
  return String(raw || DEFAULT_BACKEND_ORIGIN)
    .trim()
    .replace(/\/+$/, '');
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);
    const pathname = incomingUrl.pathname || '/';

    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return jsonError(404, 'NOT_FOUND', 'Proxy only handles /api and /api/* routes.');
    }

    const proxySecret = String(env?.CF_PROXY_SHARED_SECRET || '').trim();
    if (!proxySecret) {
      return jsonError(
        500,
        'PROXY_CONFIG_MISSING',
        'Cloudflare API proxy shared secret is not configured.'
      );
    }

    // Block self-loops if upstream routes back through the same worker
    const hopCount = Number(request.headers.get('x-cf-proxy-hop') || '0');
    if (hopCount >= 1) {
      return jsonError(
        508,
        'PROXY_LOOP_DETECTED',
        'Blocked recursive proxy loop on /api request.'
      );
    }

    const originBase = normalizeOrigin(env?.BACKEND_API_ORIGIN);
    let originUrl;
    try {
      originUrl = new URL(originBase);
    } catch {
      return jsonError(
        500,
        'PROXY_ORIGIN_INVALID',
        'BACKEND_API_ORIGIN is not a valid URL.'
      );
    }

    if (
      originUrl.hostname.toLowerCase() === incomingUrl.hostname.toLowerCase() &&
      originUrl.pathname.replace(/\/+$/, '') === '/api'
    ) {
      return jsonError(
        508,
        'PROXY_SELF_LOOP_BLOCKED',
        'BACKEND_API_ORIGIN cannot point to the same public hostname.'
      );
    }

    // Enforce parity when an inbound caller asserts X-CF-Proxy-Secret
    const inboundSecret = request.headers.get('x-cf-proxy-secret');
    if (inboundSecret !== null && !timingSafeEqualString(inboundSecret.trim(), proxySecret)) {
      return jsonError(403, 'PROXY_SECRET_MISMATCH', 'Invalid proxy authentication header.');
    }

    const apiSuffix = pathname === '/api' ? '' : pathname.slice(4);
    const upstreamTarget = `${originBase}${apiSuffix}${incomingUrl.search}`;

    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.set('X-CF-Proxy-Secret', proxySecret);
    forwardHeaders.set('X-CF-Proxy-Hop', String(hopCount + 1));
    forwardHeaders.set('X-Forwarded-Host', incomingUrl.hostname);
    forwardHeaders.set('X-Forwarded-Proto', incomingUrl.protocol.replace(':', ''));
    const cfIp = request.headers.get('cf-connecting-ip');
    if (cfIp) {
      forwardHeaders.set('X-Real-IP', cfIp);
    }
    forwardHeaders.delete('host');

    const method = (request.method || 'GET').toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';

    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamTarget, {
        method,
        headers: forwardHeaders,
        body: hasBody ? request.body : undefined,
        redirect: 'manual',
      });
    } catch (err) {
      return jsonError(
        502,
        'UPSTREAM_UNREACHABLE',
        'Unable to reach backend API service.',
        { detail: err instanceof Error ? err.message : String(err) }
      );
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (upstreamRes.status === 402) {
      let bodyText = '';
      try {
        bodyText = await upstreamRes.text();
      } catch {
        // ignore read error
      }
      if (/DEPLOYMENT_DISABLED/i.test(bodyText) || contentType.includes('text/html') || !bodyText.trim().startsWith('{')) {
        return jsonError(
          402,
          'DEPLOYMENT_DISABLED',
          'Upstream backend deployment is currently disabled or unavailable.'
        );
      }
      return new Response(bodyText, {
        status: 402,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // Convert accidental HTML fallback pages into structured JSON errors
    if (contentType.includes('text/html')) {
      let htmlSnippet = '';
      try {
        htmlSnippet = (await upstreamRes.text()).replace(/\s+/g, ' ').slice(0, 140);
      } catch {
        // ignore read error
      }
      const isDisabled = /DEPLOYMENT_DISABLED/i.test(htmlSnippet);
      return jsonError(
        isDisabled ? 402 : upstreamRes.status >= 400 ? upstreamRes.status : 502,
        isDisabled ? 'DEPLOYMENT_DISABLED' : 'UPSTREAM_HTML_FALLBACK',
        isDisabled
          ? 'Upstream backend deployment is disabled.'
          : 'Upstream API returned HTML instead of JSON.'
      );
    }

    const responseHeaders = new Headers(upstreamRes.headers);
    responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    responseHeaders.set('Pragma', 'no-cache');
    responseHeaders.set('X-Content-Type-Options', 'nosniff');
    responseHeaders.set('X-Frame-Options', 'SAMEORIGIN');

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders,
    });
  },
};
