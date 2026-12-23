/**
 * Cloudflare Pages Function: /api/whatsapp
 * Secure same-origin proxy for self-hosted WhatsApp gateways:
 *   - Evolution API (`POST {baseUrl}/message/sendText/{instance}`)
 *   - WAHA (`POST {baseUrl}/api/sendText`)
 * Eliminates browser CORS issues and keeps API keys out of cross-origin preflight headers.
 */

interface PagesContext {
  request: Request;
}

interface WhatsAppRequestPayload {
  provider?: 'evolution_api' | 'waha';
  baseUrl?: string;
  instanceName?: string;
  apiKey?: string;
  phone?: string;
  text?: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isAllowedOrigin(request: Request): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return false;
  const secFetchSite = request.headers.get('Sec-Fetch-Site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return false;
  return true;
}

function isBlockedSsrfHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // Block RFC1918, loopback, link-local / cloud metadata (169.254.169.254)
  if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host)) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function parseGatewayBaseUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isBlockedSsrfHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  if (!isAllowedOrigin(context.request)) {
    return jsonResponse({ ok: false, error: 'Forbidden origin' }, 403);
  }
  return jsonResponse({
    ok: true,
    supportedProviders: ['evolution_api', 'waha'],
    mode: 'cloudflare-pages-proxy',
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request } = context;
  if (!isAllowedOrigin(request)) {
    return jsonResponse({ ok: false, error: 'غير مصرح بالوصول من هذا النطاق.' }, 403);
  }

  let body: WhatsAppRequestPayload;
  try {
    body = (await request.json()) as WhatsAppRequestPayload;
  } catch {
    return jsonResponse({ ok: false, error: 'بيانات الطلب غير صالحة (JSON).' }, 400);
  }

  const provider = body.provider;
  if (provider !== 'evolution_api' && provider !== 'waha') {
    return jsonResponse({ ok: false, error: 'المزود غير مدعوم (اختر evolution_api أو waha).' }, 400);
  }

  const parsedBase = parseGatewayBaseUrl(String(body.baseUrl || ''));
  if (!parsedBase) {
    return jsonResponse(
      { ok: false, error: 'رابط خادم واتساب يجب أن يكون عنواناً عاماً صالحاً (HTTPS) ولا يشير لعناوين داخلية.' },
      400
    );
  }

  const phone = String(body.phone || '').replace(/\D/g, '');
  if (phone.length < 8 || phone.length > 16) {
    return jsonResponse({ ok: false, error: 'رقم الجوال غير صالح (يجب أن يشمل رمز الدولة مثل 9665...).' }, 400);
  }

  const text = String(body.text || '').trim().slice(0, 3500);
  if (!text) {
    return jsonResponse({ ok: false, error: 'نص الرسالة فارغ.' }, 400);
  }

  const instanceName = String(body.instanceName || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '') || 'default';
  const apiKey = String(body.apiKey || '').trim();
  const baseOriginPath = `${parsedBase.origin}${parsedBase.pathname.replace(/\/+$/, '')}`;

  const targetUrl =
    provider === 'evolution_api'
      ? `${baseOriginPath}/message/sendText/${encodeURIComponent(instanceName)}`
      : `${baseOriginPath}/api/sendText`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) {
    if (provider === 'evolution_api') {
      headers.apikey = apiKey;
    } else {
      headers['X-Api-Key'] = apiKey;
    }
  }

  const upstreamPayload =
    provider === 'evolution_api'
      ? { number: phone, text }
      : { session: instanceName, chatId: `${phone}@c.us`, text };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let upstream: Response;
    try {
      upstream = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(upstreamPayload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!upstream.ok) {
      const errTxt = (await upstream.text().catch(() => '')).slice(0, 220);
      return jsonResponse(
        {
          ok: false,
          error: `رفض خادم ${provider === 'evolution_api' ? 'Evolution API' : 'WAHA'} الطلب (HTTP ${upstream.status})${errTxt ? `: ${errTxt}` : ''}`,
        },
        502
      );
    }

    return jsonResponse({ ok: true, provider, phone });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error:
          err instanceof Error && err.name === 'AbortError'
            ? 'انتهت مهلة الاتصال بخادم واتساب.'
            : 'تعذر الوصول إلى خادم واتساب الخارجي — تحقق من الرابط والشهادة.',
      },
      502
    );
  }
}
