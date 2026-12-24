/**
 * Cloudflare Worker Cron — Supabase Free-Tier Keep-Alive
 * يمنع إيقاف مشروع Supabase المجاني بعد 7 أيام خمول عبر استعلام خفيف كل يوم.
 */
export default {
  async scheduled(_event, env, _ctx) {
    const apiKey = env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY;
    if (!env.SUPABASE_URL || !apiKey) {
      throw new Error('[KeepAlive] Missing SUPABASE_URL or SUPABASE_ANON_KEY/SUPABASE_PUBLISHABLE_KEY');
    }

    const baseUrl = env.SUPABASE_URL.replace(/\/$/, '');
    const headers = {
      'Content-Type': 'application/json',
      apikey: apiKey,
    };
    if (!apiKey.startsWith('sb_publishable_')) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    let res = await fetch(`${baseUrl}/rest/v1/rpc/ping_health`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      res = await fetch(`${baseUrl}/rest/v1/public_order_status?select=id&limit=1`, {
        method: 'GET',
        headers: { apikey: apiKey, ...(headers.Authorization ? { Authorization: headers.Authorization } : {}) },
        signal: AbortSignal.timeout(8000),
      });
    }
    await res.body?.cancel();

    if (!res.ok) {
      // Throwing marks the run as failed in Cloudflare → Cron Events
      throw new Error(`[KeepAlive] Supabase ping failed with HTTP ${res.status}`);
    }
    console.log(`[KeepAlive] Supabase ping OK (${res.status}) at ${new Date().toISOString()}`);
  },

  async fetch(_request, env) {
    return new Response(
      JSON.stringify({
        service: 'halawa-keepalive',
        configured: Boolean(env.SUPABASE_URL && (env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY)),
        schedule: '0 3 * * *',
      }),
      { headers: { 'content-type': 'application/json; charset=utf-8' } }
    );
  },
};
