'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function isVirtualAdapterName(name) {
  return /(vethernet|wsl|docker|vmware|virtualbox|hyper-v|loopback|tailscale|zerotier|hamachi|bluetooth)/i.test(
    String(name || '')
  );
}

function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal || info.family !== 'IPv4') continue;
      const ip = info.address;
      if (!ip || ip.startsWith('169.254.')) continue; // Skip link-local APIPA
      let score = 0;
      if (ip.startsWith('192.168.')) score += 100;
      else if (ip.startsWith('10.')) score += 80;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) score += 70;
      else score += 20;
      if (isVirtualAdapterName(name)) score -= 60;
      if (/(wi-?fi|wlan|ethernet|local area)/i.test(name)) score += 25;
      candidates.push({ name, ip, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const unique = [];
  for (const c of candidates) {
    if (seen.has(c.ip)) continue;
    seen.add(c.ip);
    unique.push({ name: c.name, ip: c.ip });
  }
  return unique;
}

function isLoopbackRemote(req) {
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function createEmptyState() {
  return {
    version: 1,
    defaultSlug: '',
    pagerSeq: 100,
    menusBySlug: {},
    tenantIdToSlug: {},
    qrPendingOrders: [],
    waiterCalls: [],
    feedbacks: [],
    publicOrderStatuses: {},
    kdsTickets: [],
    loyaltyByTenant: {},
  };
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function formatHttpBaseUrl(host, port) {
  const num = Number(port);
  return num === 80 ? `http://${host}` : `http://${host}:${num}`;
}

function createLocalLanServer(options) {
  const preferredPorts =
    Array.isArray(options.preferredPorts) && options.preferredPorts.length > 0
      ? options.preferredPorts.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p > 0)
      : [Number(options.port || 8787)];
  const fallbackBasePort = preferredPorts[preferredPorts.length - 1] || 8787;
  const stateFilePath = options.stateFilePath;
  const hostToken = options.hostToken || crypto.randomBytes(32).toString('hex');
  const getLicenseStatus =
    typeof options.getLicenseStatus === 'function'
      ? options.getLicenseStatus
      : () => ({ ok: true, plan: 'pro', daysRemaining: 365, expiresAtIso: '', org: '', uid: '' });

  // Asset source: either decrypted in-memory Map<relPath, { buf, contentType }> OR dev dist directory
  const memoryFiles = options.memoryFiles instanceof Map ? options.memoryFiles : null;
  const staticDir = options.staticDir || null;

  let state = createEmptyState();
  if (stateFilePath && fs.existsSync(stateFilePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = { ...createEmptyState(), ...parsed };
      }
    } catch {
      state = createEmptyState();
    }
  }

  let persistTimer = null;
  function schedulePersist() {
    if (!stateFilePath) return;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
        const tmp = `${stateFilePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
        fs.renameSync(tmp, stateFilePath);
      } catch {
        // Non-fatal persistence error
      }
    }, 150);
  }

  function flushPersistSync() {
    if (!stateFilePath) return;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
      const tmp = `${stateFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, stateFilePath);
    } catch {
      // Ignore
    }
  }

  // Connected SSE clients: Set<{ res, tenantId }>
  const sseClients = new Set();

  function broadcastSse(tenantId, table, eventType, row) {
    const payload = JSON.stringify({
      tenantId,
      table,
      eventType,
      branchId: row && typeof row.branch_id === 'string' ? row.branch_id : null,
      recordId: row && typeof row.id === 'string' ? row.id : null,
      row: row || null,
      ts: Date.now(),
    });
    const frame = `event: ops\ndata: ${payload}\n\n`;
    for (const client of sseClients) {
      if (client.tenantId && tenantId && client.tenantId !== tenantId) continue;
      try {
        client.res.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  let boundPort = preferredPorts[0] || 8787;
  let server = null;
  let heartbeatTimer = null;

  function getNetworkInfo() {
    const adapters = getLanAddresses();
    const lanIps = adapters.map((a) => a.ip);
    const primaryIp = lanIps[0] || '127.0.0.1';
    const lic = getLicenseStatus();
    return {
      ok: true,
      port: boundPort,
      adapters,
      lanIps,
      primaryIp,
      primaryLanUrl: formatHttpBaseUrl(primaryIp, boundPort),
      localUrl: formatHttpBaseUrl('127.0.0.1', boundPort),
      defaultSlug: state.defaultSlug || '',
      license: lic.ok
        ? {
            ok: true,
            plan: lic.plan,
            org: lic.org || '',
            daysRemaining: lic.daysRemaining,
            expiresAtIso: lic.expiresAtIso,
            jti: lic.jti || '',
            uid: lic.uid || '',
          }
        : { ok: false, reason: lic.reason || 'NOT_ACTIVATED' },
    };
  }

  function loadAsset(relPath) {
    const cleanRel = relPath.replace(/^\/+/, '').replace(/\\/g, '/');
    if (cleanRel.includes('..')) return null;

    if (memoryFiles) {
      return memoryFiles.get(cleanRel) || null;
    }
    if (staticDir) {
      const abs = path.resolve(staticDir, cleanRel);
      if (!abs.startsWith(path.resolve(staticDir))) return null;
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return null;
      return {
        buf: fs.readFileSync(abs),
        contentType: getMimeType(abs),
      };
    }
    return null;
  }

  function renderInjectedIndexHtml() {
    const entry = loadAsset('index.html');
    if (!entry) return null;
    const netInfo = getNetworkInfo();
    const bootstrapObj = {
      enabled: true,
      port: boundPort,
      lanIps: netInfo.lanIps,
      primaryIp: netInfo.primaryIp,
      primaryLanUrl: netInfo.primaryLanUrl,
      license: netInfo.license,
    };
    const injectScript = `<script>window.__NUZUM_OFFLINE_LAN__=Object.freeze(${JSON.stringify(
      bootstrapObj
    ).replace(/<\//g, '<\\/')});</script>`;
    const html = entry.buf.toString('utf8');
    const injected = html.includes('</head>')
      ? html.replace('</head>', `${injectScript}</head>`)
      : `${injectScript}${html}`;
    return Buffer.from(injected, 'utf8');
  }

  function sendJson(res, statusCode, obj) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(obj));
  }

  function verifyHostAuth(req) {
    if (!isLoopbackRemote(req)) return false;
    const token = String(req.headers['x-nuzum-host-token'] || '');
    if (!token || token.length !== hostToken.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(token, 'utf8'), Buffer.from(hostToken, 'utf8'));
    } catch {
      return false;
    }
  }

  function findMenuBySlugOrId(slugOrId) {
    const norm = String(slugOrId || '').trim().toLowerCase();
    if (!norm) return null;
    if (state.menusBySlug[norm]) return state.menusBySlug[norm];
    const mappedSlug = state.tenantIdToSlug[slugOrId] || state.tenantIdToSlug[norm];
    if (mappedSlug && state.menusBySlug[mappedSlug]) return state.menusBySlug[mappedSlug];
    return null;
  }

  function computeAuthoritativeQrOrder(menuBundle, body) {
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      throw new Error('EMPTY_ORDER_ITEMS');
    }

    const productsById = new Map((menuBundle.products || []).map((p) => [p.id, p]));
    const normalizedItems = [];
    let rawSubtotal = 0;

    for (const item of rawItems) {
      const prod = productsById.get(item.product_id);
      if (!prod || prod.available === false) {
        throw new Error('PRODUCT_UNAVAILABLE');
      }
      const qty = Math.max(1, Math.min(50, Math.floor(Number(item.qty) || 1)));
      const modMap = new Map((prod.modifiers || []).map((m) => [m.id, m]));
      const chosenMods = [];
      let modsExtra = 0;
      const reqMods = Array.isArray(item.modifiers) ? item.modifiers : [];
      for (const m of reqMods) {
        const official = modMap.get(typeof m === 'string' ? m : m?.id);
        if (official) {
          chosenMods.push({
            id: official.id,
            name_ar: official.name_ar,
            name_en: official.name_en || '',
            price: Number(official.price) || 0,
            cost: 0,
          });
          modsExtra += Number(official.price) || 0;
        }
      }
      const chosenRemovals = Array.isArray(item.removals)
        ? item.removals
            .filter((r) => r && typeof r.id === 'string')
            .map((r) => ({
              id: r.id,
              name_ar: String(r.name_ar || '').slice(0, 60),
              name_en: String(r.name_en || '').slice(0, 60),
            }))
        : [];
      const unitPrice = round2((Number(prod.price) || 0) + modsExtra);
      rawSubtotal = round2(rawSubtotal + unitPrice * qty);

      normalizedItems.push({
        cart_key: String(item.cart_key || `${prod.id}_${normalizedItems.length}`),
        product_id: prod.id,
        name_ar: prod.name_ar,
        name_en: prod.name_en || '',
        emoji: prod.emoji || '🍽️',
        qty,
        unit_price: unitPrice,
        unit_cost: 0,
        modifiers: chosenMods,
        removals: chosenRemovals,
        item_note: String(item.item_note || '').trim().slice(0, 180),
      });
    }

    let discountAmount = 0;
    let appliedCouponCode = null;
    const rawCoupon = String(body.coupon_code || '').trim().toUpperCase();
    if (rawCoupon) {
      const todayIso = new Date().toISOString().slice(0, 10);
      const coupon = (menuBundle.coupons || []).find(
        (c) =>
          c.active &&
          String(c.code || '').toUpperCase() === rawCoupon &&
          (!c.expires_at || c.expires_at >= todayIso) &&
          rawSubtotal >= (Number(c.min_order) || 0)
      );
      if (!coupon) {
        throw new Error('COUPON_INVALID_OR_EXPIRED');
      }
      appliedCouponCode = coupon.code;
      if (coupon.type === 'percent') {
        discountAmount = round2(rawSubtotal * (Math.min(100, Math.max(0, Number(coupon.value) || 0)) / 100));
      } else {
        discountAmount = round2(Math.min(rawSubtotal, Math.max(0, Number(coupon.value) || 0)));
      }
    }

    const netBeforeTax = round2(Math.max(0, rawSubtotal - discountAmount));
    const vatRate = Math.max(0, Number(menuBundle.tenant?.vat_rate) || 0);
    const vatMode = menuBundle.tenant?.vat_mode || 'inclusive';
    let vatAmount = 0;
    let total = netBeforeTax;
    if (vatRate > 0) {
      if (vatMode === 'exclusive') {
        vatAmount = round2(netBeforeTax * (vatRate / 100));
        total = round2(netBeforeTax + vatAmount);
      } else {
        vatAmount = round2(netBeforeTax - netBeforeTax / (1 + vatRate / 100));
        total = netBeforeTax;
      }
    }

    return {
      items: normalizedItems,
      subtotal: rawSubtotal,
      discountAmount,
      appliedCouponCode,
      vatAmount,
      total,
    };
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', formatHttpBaseUrl('127.0.0.1', boundPort));
    const pathname = url.pathname;

    // Read-only health & network info (allowed even for diagnostics)
    if (req.method === 'GET' && pathname === '/api/local/network-info') {
      sendJson(res, 200, getNetworkInfo());
      return;
    }

    // Enforce valid offline license for all operational endpoints & pages
    const licStatus = getLicenseStatus();
    if (!licStatus.ok) {
      if (pathname.startsWith('/api/')) {
        sendJson(res, 403, {
          ok: false,
          error: licStatus.reason || 'LICENSE_INVALID',
          message: licStatus.message || 'الترخيص الأوفلاين غير مفعّل أو منتهي',
        });
      } else {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(
          `<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="UTF-8"><body style="font-family:Segoe UI,sans-serif;text-align:center;padding:48px;background:#0f291f;color:#fff"><h2>🔒 الوضع المحلي متوقف</h2><p>${String(
            licStatus.message || 'يرجى تفعيل الترخيص على جهاز الكاشير.'
          ).replace(/</g, '&lt;')}</p></body></html>`
        );
      }
      return;
    }

    // Ultra-short table QR routes: /t/1, /t/5, /t/takeaway, /menu, /captive-menu
    if (
      req.method === 'GET' &&
      (pathname === '/captive-menu' || pathname === '/menu' || pathname === '/t' || pathname.startsWith('/t/'))
    ) {
      const requestedSlug = String(url.searchParams.get('s') || '').trim().toLowerCase();
      const targetSlug =
        (requestedSlug && state.menusBySlug[requestedSlug] ? requestedSlug : state.defaultSlug) ||
        Object.keys(state.menusBySlug)[0] ||
        '';
      if (!targetSlug) {
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const bundle = state.menusBySlug[targetSlug];
      const requestedBranch = String(url.searchParams.get('b') || url.searchParams.get('branch') || '').trim();
      const branchId = requestedBranch || bundle?.tenant?.active_branch_id || bundle?.branches?.[0]?.id || '';
      const branchQuery = branchId ? `&branch=${encodeURIComponent(branchId)}` : '';

      let target = `/m/${encodeURIComponent(targetSlug)}${branchId ? `?branch=${encodeURIComponent(branchId)}` : ''}`;
      if (pathname.startsWith('/t/')) {
        const rawSeg = decodeURIComponent(pathname.slice(3)).trim();
        if (rawSeg) {
          const tableParam = /^(takeaway|pickup|delivery|سفري)$/i.test(rawSeg) ? 'سفري' : rawSeg;
          target = `/m/${encodeURIComponent(targetSlug)}?table=${encodeURIComponent(tableParam)}${branchQuery}`;
        }
      }
      res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    // ─── SSE Real-time Event Stream (Cashier POS + LAN KDS/TV) ───
    if (req.method === 'GET' && pathname === '/api/local/events') {
      const tenantId = String(url.searchParams.get('tenantId') || '').trim();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
      const clientObj = { res, tenantId };
      sseClients.add(clientObj);
      req.on('close', () => {
        sseClients.delete(clientObj);
      });
      return;
    }

    // ─── HOST-ONLY APIs (Loopback + Host Token required!) ───
    if (pathname.startsWith('/api/local/host/')) {
      if (!verifyHostAuth(req)) {
        sendJson(res, 403, { ok: false, error: 'FORBIDDEN_HOST_ONLY' });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/local/host/publish-menu') {
        try {
          const body = await readJsonBody(req, 6 * 1024 * 1024);
          const bundle = body.bundle;
          if (!bundle || !bundle.tenant || !bundle.tenant.slug || !bundle.tenant.id) {
            sendJson(res, 400, { ok: false, error: 'INVALID_MENU_BUNDLE' });
            return;
          }
          const slug = String(bundle.tenant.slug).trim().toLowerCase();
          // Ensure wholesale costs are never retained in published LAN menu
          const sanitized = {
            ...bundle,
            products: (bundle.products || []).map((p) => ({
              ...p,
              cost: 0,
              modifiers: (p.modifiers || []).map((m) => ({ ...m, cost: 0 })),
            })),
          };
          state.menusBySlug[slug] = sanitized;
          state.tenantIdToSlug[bundle.tenant.id] = slug;
          state.defaultSlug = slug;
          if (body.loyalty && typeof body.loyalty === 'object') {
            state.loyaltyByTenant[bundle.tenant.id] = body.loyalty;
          }
          schedulePersist();
          sendJson(res, 200, { ok: true, slug, primaryLanUrl: getNetworkInfo().primaryLanUrl });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'BAD_REQUEST' });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/local/host/sync-ops') {
        try {
          const body = await readJsonBody(req, 4 * 1024 * 1024);
          const tenantId = String(body.tenantId || '').trim();
          if (!tenantId) {
            sendJson(res, 400, { ok: false, error: 'MISSING_TENANT_ID' });
            return;
          }

          // Merge cashier updates for QR order statuses (accepted/rejected)
          if (Array.isArray(body.qrOrderUpdates)) {
            for (const upd of body.qrOrderUpdates) {
              const row = state.qrPendingOrders.find((q) => q.id === upd.id && q.tenant_id === tenantId);
              if (row && upd.status) {
                row.status = upd.status;
                // Reflect into customer publicOrderStatus
                for (const st of Object.values(state.publicOrderStatuses)) {
                  if (st.qr_order_id === row.id) {
                    if (upd.status === 'rejected') {
                      st.status = 'rejected';
                      st.updated_at = new Date().toISOString();
                    } else if (upd.status === 'accepted' && st.status === 'pending') {
                      st.status = 'preparing';
                      st.updated_at = new Date().toISOString();
                    }
                  }
                }
              }
            }
          }

          // Merge waiter call resolutions
          if (Array.isArray(body.waiterCallUpdates)) {
            for (const upd of body.waiterCallUpdates) {
              const row = state.waiterCalls.find((w) => w.id === upd.id && w.tenant_id === tenantId);
              if (row && upd.status) {
                row.status = upd.status;
              }
            }
          }

          // Sync KDS tickets from cashier POS -> LAN KDS & TV screens + customer order status
          if (Array.isArray(body.kdsTickets)) {
            const otherTenants = state.kdsTickets.filter((k) => k.tenant_id !== tenantId);
            const incoming = body.kdsTickets
              .filter((k) => k && k.tenant_id === tenantId && k.id)
              .slice(0, 150);
            state.kdsTickets = [...incoming, ...otherTenants].slice(0, 300);

            for (const ticket of incoming) {
              for (const st of Object.values(state.publicOrderStatuses)) {
                if (
                  st.tenant_id === tenantId &&
                  st.pager_number &&
                  st.pager_number === ticket.pager_number &&
                  st.status !== 'rejected'
                ) {
                  st.status = ticket.status;
                  st.last_ring_at = ticket.last_ring_at || st.last_ring_at;
                  st.updated_at = ticket.updated_at || new Date().toISOString();
                }
              }
            }
            broadcastSse(tenantId, 'kds_tickets', 'REFRESH', null);
          }

          schedulePersist();
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'BAD_REQUEST' });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/local/host/pending-ops') {
        const tenantId = String(url.searchParams.get('tenantId') || '').trim();
        const matchTenant = (r) => !tenantId || r.tenant_id === tenantId;
        sendJson(res, 200, {
          ok: true,
          qr_pending_orders: state.qrPendingOrders.filter(matchTenant),
          waiter_calls: state.waiterCalls.filter(matchTenant),
          feedbacks: state.feedbacks.filter(matchTenant),
          kds_tickets: state.kdsTickets.filter(matchTenant),
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'UNKNOWN_HOST_ENDPOINT' });
      return;
    }

    // ─── PUBLIC LAN APIs (Customer Phones, Kitchen Tablets, TV Boards) ───
    if (req.method === 'GET' && pathname.startsWith('/api/local/public/menu/')) {
      const slug = decodeURIComponent(pathname.slice('/api/local/public/menu/'.length)).trim();
      const bundle = findMenuBySlugOrId(slug);
      if (!bundle) {
        sendJson(res, 404, { ok: false, error: 'TENANT_NOT_FOUND' });
        return;
      }
      sendJson(res, 200, bundle);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/local/public/qr-order') {
      try {
        const body = await readJsonBody(req);
        const bundle = findMenuBySlugOrId(body.tenant_slug || body.tenant_id);
        if (!bundle) {
          sendJson(res, 404, { message: 'TENANT_NOT_FOUND' });
          return;
        }
        if (bundle.tenant.subscription_status !== 'active') {
          sendJson(res, 403, { message: 'TENANT_SUBSCRIPTION_INACTIVE' });
          return;
        }
        if (bundle.tenant.menu_design?.allowOrdering === false) {
          sendJson(res, 403, { message: 'MENU_ORDERING_DISABLED' });
          return;
        }

        const clientEventId = String(body.client_event_id || crypto.randomUUID());
        const existing = state.qrPendingOrders.find(
          (q) => q.tenant_id === bundle.tenant.id && q.client_event_id === clientEventId
        );
        if (existing) {
          const existingStatus = Object.values(state.publicOrderStatuses).find(
            (s) => s.qr_order_id === existing.id
          );
          sendJson(res, 200, {
            qr_order_id: existing.id,
            status_id: existingStatus?.id || null,
            pager_number: existing.pager_number,
            subtotal: existing.subtotal,
            discount_amount: existing.discount_amount,
            vat_amount: existing.vat_amount,
            total: existing.total,
          });
          return;
        }

        const computed = computeAuthoritativeQrOrder(bundle, body);
        const validBranch =
          (bundle.branches || []).find((b) => b.id === body.branch_id)?.id ||
          bundle.tenant.active_branch_id ||
          bundle.branches?.[0]?.id ||
          '';

        state.pagerSeq = state.pagerSeq >= 999 ? 101 : state.pagerSeq + 1;
        const pagerNumber = String(state.pagerSeq);
        const nowIso = new Date().toISOString();
        const qrOrderId = crypto.randomUUID();
        const statusId = crypto.randomUUID();
        const tableNumber = String(body.table_number || '1').trim().slice(0, 32) || '1';

        const qrRecord = {
          id: qrOrderId,
          client_event_id: clientEventId,
          tenant_id: bundle.tenant.id,
          branch_id: validBranch,
          table_number: tableNumber,
          customer_name: String(body.customer_name || '').trim().slice(0, 80),
          customer_phone: String(body.customer_phone || '').trim().slice(0, 32),
          notes: String(body.notes || '').trim().slice(0, 240),
          coupon_code: computed.appliedCouponCode,
          items: computed.items,
          subtotal: computed.subtotal,
          discount_amount: computed.discountAmount,
          vat_amount: computed.vatAmount,
          total: computed.total,
          status: 'pending',
          pager_number: pagerNumber,
          created_at: nowIso,
        };

        const statusRow = {
          id: statusId,
          tenant_id: bundle.tenant.id,
          qr_order_id: qrOrderId,
          pager_number: pagerNumber,
          table_number: tableNumber,
          status: 'pending',
          last_ring_at: null,
          updated_at: nowIso,
        };

        state.qrPendingOrders = [qrRecord, ...state.qrPendingOrders].slice(0, 300);
        state.publicOrderStatuses[statusId] = statusRow;
        schedulePersist();

        // Push IMMEDIATELY to cashier POS over SSE!
        broadcastSse(bundle.tenant.id, 'qr_pending_orders', 'INSERT', qrRecord);

        sendJson(res, 200, {
          qr_order_id: qrOrderId,
          status_id: statusId,
          pager_number: pagerNumber,
          subtotal: computed.subtotal,
          discount_amount: computed.discountAmount,
          vat_amount: computed.vatAmount,
          total: computed.total,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'ORDER_FAILED';
        sendJson(res, 400, { message: msg });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/local/public/waiter-call') {
      try {
        const body = await readJsonBody(req);
        const bundle = findMenuBySlugOrId(body.tenant_slug || body.tenant_id);
        if (!bundle) {
          sendJson(res, 404, { message: 'TENANT_NOT_FOUND' });
          return;
        }
        const validBranch =
          (bundle.branches || []).find((b) => b.id === body.branch_id)?.id ||
          bundle.tenant.active_branch_id ||
          bundle.branches?.[0]?.id ||
          '';
        const callRecord = {
          id: crypto.randomUUID(),
          tenant_id: bundle.tenant.id,
          branch_id: validBranch,
          table_number: String(body.table_number || '1').trim().slice(0, 32) || '1',
          call_type: String(body.call_type || 'waiter').trim().slice(0, 32),
          status: 'open',
          created_at: new Date().toISOString(),
        };
        state.waiterCalls = [callRecord, ...state.waiterCalls].slice(0, 200);
        schedulePersist();
        broadcastSse(bundle.tenant.id, 'waiter_calls', 'INSERT', callRecord);
        sendJson(res, 200, { ok: true, id: callRecord.id });
      } catch (err) {
        sendJson(res, 400, { message: err instanceof Error ? err.message : 'WAITER_CALL_FAILED' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/local/public/feedback') {
      try {
        const body = await readJsonBody(req);
        const rating = Math.floor(Number(body.rating));
        if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
          sendJson(res, 400, { message: 'INVALID_RATING' });
          return;
        }
        const fbRecord = {
          id: crypto.randomUUID(),
          tenant_id: String(body.tenant_id || ''),
          qr_order_id: String(body.qr_order_id || ''),
          pager_number: String(body.pager_number || ''),
          rating,
          comment: String(body.comment || '').trim().slice(0, 400),
          created_at: new Date().toISOString(),
        };
        state.feedbacks = [fbRecord, ...state.feedbacks].slice(0, 200);
        schedulePersist();
        broadcastSse(fbRecord.tenant_id, 'feedbacks', 'INSERT', fbRecord);
        sendJson(res, 200, { ok: true, id: fbRecord.id });
      } catch (err) {
        sendJson(res, 400, { message: err instanceof Error ? err.message : 'FEEDBACK_FAILED' });
      }
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/local/public/order-status/')) {
      const statusId = decodeURIComponent(pathname.slice('/api/local/public/order-status/'.length)).trim();
      const row = state.publicOrderStatuses[statusId] || null;
      sendJson(res, 200, row);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/local/public/customer-loyalty') {
      try {
        const body = await readJsonBody(req);
        const tenantMap = state.loyaltyByTenant[String(body.tenant_id || '')] || {};
        const normPhone = String(body.phone || '').replace(/\D+/g, '');
        const entry = tenantMap[normPhone] || { points: 0, visits: 0 };
        sendJson(res, 200, entry);
      } catch {
        sendJson(res, 200, { points: 0, visits: 0 });
      }
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/local/public/tv-board/')) {
      const slug = decodeURIComponent(pathname.slice('/api/local/public/tv-board/'.length)).trim();
      const branchId = String(url.searchParams.get('branch') || '').trim() || null;
      const bundle = findMenuBySlugOrId(slug);
      if (!bundle) {
        sendJson(res, 404, { ok: false, error: 'TENANT_NOT_FOUND' });
        return;
      }
      const tickets = state.kdsTickets
        .filter(
          (k) =>
            k.tenant_id === bundle.tenant.id &&
            (!branchId || k.branch_id === branchId) &&
            (k.status === 'pending' || k.status === 'preparing' || k.status === 'ready')
        )
        .map((k) => ({
          id: k.id,
          pager_number: k.pager_number,
          table_number: k.table_number || '',
          order_type: k.order_type || 'takeaway',
          status: k.status,
          last_ring_at: k.last_ring_at || null,
          ready_at: k.ready_at || null,
          updated_at: k.updated_at || k.created_at || null,
        }));
      sendJson(res, 200, {
        tenant: {
          id: bundle.tenant.id,
          name_ar: bundle.tenant.name_ar,
          sound_enabled: true,
        },
        branch_id: branchId || bundle.tenant.active_branch_id || null,
        tickets,
      });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/local/public/kds-board/')) {
      const slug = decodeURIComponent(pathname.slice('/api/local/public/kds-board/'.length)).trim();
      const branchId = String(url.searchParams.get('branch') || '').trim() || null;
      const bundle = findMenuBySlugOrId(slug);
      if (!bundle) {
        sendJson(res, 404, { ok: false, error: 'TENANT_NOT_FOUND' });
        return;
      }
      const tickets = state.kdsTickets.filter(
        (k) => k.tenant_id === bundle.tenant.id && (!branchId || k.branch_id === branchId)
      );
      sendJson(res, 200, {
        tenant: {
          id: bundle.tenant.id,
          name_ar: bundle.tenant.name_ar,
          slug: bundle.tenant.slug,
          sound_enabled: true,
        },
        branch_id: branchId || bundle.tenant.active_branch_id || null,
        tickets,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/local/public/kds-action') {
      try {
        const body = await readJsonBody(req);
        const ticketId = String(body.ticket_id || '').trim();
        const action = String(body.action || '').trim();
        const ticket = state.kdsTickets.find((k) => k.id === ticketId);
        if (!ticket) {
          sendJson(res, 404, { ok: false, error: 'TICKET_NOT_FOUND' });
          return;
        }
        const nowIso = new Date().toISOString();
        if (action === 'ring') {
          ticket.last_ring_at = nowIso;
          ticket.updated_at = nowIso;
        } else if (['pending', 'preparing', 'ready', 'completed'].includes(action)) {
          ticket.status = action;
          if (action === 'ready') {
            ticket.ready_at = nowIso;
            ticket.last_ring_at = nowIso;
          }
          ticket.updated_at = nowIso;
        } else {
          sendJson(res, 400, { ok: false, error: 'INVALID_ACTION' });
          return;
        }

        for (const st of Object.values(state.publicOrderStatuses)) {
          if (
            st.tenant_id === ticket.tenant_id &&
            st.pager_number === ticket.pager_number &&
            st.status !== 'rejected'
          ) {
            st.status = ticket.status;
            st.last_ring_at = ticket.last_ring_at || st.last_ring_at;
            st.updated_at = nowIso;
          }
        }
        schedulePersist();
        broadcastSse(ticket.tenant_id, 'kds_tickets', 'UPDATE', ticket);
        sendJson(res, 200, { ok: true, ticket });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'KDS_ACTION_FAILED' });
      }
      return;
    }

    // ─── Static SPA Assets (Served from decrypted RAM bundle!) ───
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }

    // Skip Service Worker registration inside Local LAN HTTP server so live updates & dynamic HTML injection never get stale-cached
    if (pathname === '/sw.js' || pathname === '/registerSW.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('/* Offline LAN server serves fresh local assets directly */\n');
      return;
    }

    const reqAssetPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (reqAssetPath === 'index.html') {
      const htmlBuf = renderInjectedIndexHtml();
      if (!htmlBuf) {
        res.writeHead(500);
        res.end('Missing offline bundle index.html');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : htmlBuf);
      return;
    }

    const directAsset = loadAsset(reqAssetPath);
    if (directAsset) {
      const immutable = reqAssetPath.startsWith('assets/') || reqAssetPath.startsWith('fonts/');
      res.writeHead(200, {
        'Content-Type': directAsset.contentType,
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : directAsset.buf);
      return;
    }

    // SPA client-side route fallback (e.g. /pos, /kds, /m/alasalah, /tv-pager/alasalah)
    if (!path.extname(reqAssetPath)) {
      const htmlBuf = renderInjectedIndexHtml();
      if (htmlBuf) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : htmlBuf);
        return;
      }
    }

    res.writeHead(404);
    res.end('Not found');
  }

  function start() {
    if (server) return Promise.resolve({ port: boundPort, hostToken, ...getNetworkInfo() });
    const portQueue = [...preferredPorts];
    for (let p = fallbackBasePort + 1; p <= fallbackBasePort + 15; p += 1) {
      if (!portQueue.includes(p)) portQueue.push(p);
    }
    return new Promise((resolve, reject) => {
      let idx = 0;
      const attempt = () => {
        const tryPort = portQueue[idx];
        const srv = http.createServer((req, res) => {
          void handleRequest(req, res).catch(() => {
            if (!res.headersSent) {
              res.writeHead(500);
              res.end('Internal server error');
            }
          });
        });
        srv.once('error', (err) => {
          const retryable = err && (err.code === 'EADDRINUSE' || err.code === 'EACCES');
          if (retryable && idx + 1 < portQueue.length) {
            idx += 1;
            attempt();
            return;
          }
          reject(err);
        });
        srv.listen(tryPort, '0.0.0.0', () => {
          server = srv;
          boundPort = tryPort;
          heartbeatTimer = setInterval(() => {
            for (const c of sseClients) {
              try {
                c.res.write(': ping\n\n');
              } catch {
                sseClients.delete(c);
              }
            }
          }, 20_000);
          resolve({ port: boundPort, hostToken, ...getNetworkInfo() });
        });
      };
      attempt();
    });
  }

  function stop() {
    flushPersistSync();
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const c of sseClients) {
      try {
        c.res.end();
      } catch {
        // Ignore
      }
    }
    sseClients.clear();
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    return new Promise((resolve) => s.close(() => resolve()));
  }

  return {
    hostToken,
    start,
    stop,
    getPort: () => boundPort,
    getNetworkInfo,
  };
}

module.exports = {
  formatHttpBaseUrl,
  getLanAddresses,
  createLocalLanServer,
};
