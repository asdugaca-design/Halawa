'use strict';

const http = require('node:http');
const { execFile } = require('node:child_process');
const {
  ensureKeyPair,
  normalizeDeviceUid,
  signLicense,
  verifyLicenseKey,
  readLedger,
  appendLedgerEntry,
  PRIVATE_KEY_PATH,
} = require('./keygen-core.cjs');

const PORT = Number(process.env.NUZUM_KEYGEN_PORT || 4988);
const HOST = '127.0.0.1';

ensureKeyPair();

const PLAN_LABELS = {
  basic: 'الأساسية (Basic)',
  pro: 'الاحترافية (Pro)',
  enterprise: 'الشاملة (Enterprise)',
};

const HTML_UI = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>حلويات POS — أداة توليد أكواد التفعيل الأوفلاين (خاصة بالمالك)</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: linear-gradient(155deg, #0b2219 0%, #15392b 55%, #0b1c15 100%);
      color: #f8fafc;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      padding: 24px 16px 48px;
    }
    .wrap { max-width: 980px; margin: 0 auto; display: grid; gap: 18px; }
    .hdr {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
      background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14);
      border-radius: 20px; padding: 18px 22px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 48px; height: 48px; border-radius: 14px; background: #d97706;
      display: flex; align-items: center; justify-content: center; font-size: 24px; font-weight: 800;
    }
    h1 { margin: 0; font-size: 20px; }
    .sub { margin: 3px 0 0; font-size: 12px; color: #cbd5e1; }
    .pill {
      padding: 6px 12px; border-radius: 999px; background: rgba(16,185,129,0.18);
      border: 1px solid rgba(16,185,129,0.4); color: #a7f3d0; font-size: 12px; font-weight: 700;
    }
    .grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 18px; }
    @media (max-width: 820px) { .grid { grid-template-columns: 1fr; } }
    .card {
      background: #ffffff; color: #111827; border-radius: 20px; padding: 22px;
      box-shadow: 0 20px 45px rgba(0,0,0,0.28);
    }
    .card h2 { margin: 0 0 14px; font-size: 16px; color: #1e4d3b; }
    label { display: block; font-size: 12px; font-weight: 700; color: #374151; margin: 12px 0 6px; }
    input, select, textarea {
      width: 100%; border: 1.5px solid #d1d5db; border-radius: 12px; padding: 10px 12px;
      font-size: 14px; font-family: inherit; background: #f9fafb; color: #111827;
    }
    input:focus, select:focus, textarea:focus {
      outline: none; border-color: #1e4d3b; background: #fff;
    }
    .mono { font-family: Consolas, 'Courier New', monospace; direction: ltr; text-align: left; }
    .presets { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .preset-btn {
      border: 1px solid #cbd5e1; background: #f1f5f9; color: #1f2937;
      border-radius: 10px; padding: 6px 10px; font-size: 12px; font-weight: 700; cursor: pointer;
    }
    .preset-btn.active { background: #1e4d3b; color: #fff; border-color: #1e4d3b; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      border: 0; border-radius: 12px; padding: 11px 16px; font-size: 14px; font-weight: 800;
      cursor: pointer; font-family: inherit;
    }
    .btn-primary { background: #1e4d3b; color: #fff; width: 100%; margin-top: 14px; }
    .btn-primary:hover { background: #26604a; }
    .btn-amber { background: #d97706; color: #fff; }
    .btn-soft { background: #e5e7eb; color: #111827; }
    .out-box {
      margin-top: 14px; background: #f0fdf4; border: 1.5px solid #86efac;
      border-radius: 14px; padding: 14px; display: none;
    }
    .out-box.show { display: block; }
    .err-box {
      margin-top: 12px; background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b;
      border-radius: 12px; padding: 10px 12px; font-size: 13px; font-weight: 700; display: none;
    }
    .err-box.show { display: block; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #e5e7eb; text-align: right; }
    th { background: #f3f4f6; color: #374151; font-weight: 800; }
    .warn {
      background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.45);
      color: #fde68a; border-radius: 14px; padding: 10px 14px; font-size: 12px;
    }
    .toast {
      position: fixed; bottom: 20px; left: 20px; background: #111827; color: #fff;
      padding: 10px 16px; border-radius: 12px; font-size: 13px; font-weight: 700;
      opacity: 0; pointer-events: none; transition: opacity .2s;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <div class="brand">
        <div class="logo">🔐</div>
        <div>
          <h1>أداة توليد أكواد تفعيل حلويات POS (الأوفلاين)</h1>
          <p class="sub">توقيع رقمي Ed25519 — خاصة بصاحب النظام فقط ولا تُرسل للعميل إطلاقاً</p>
        </div>
      </div>
      <span class="pill">🔒 محلي فقط 127.0.0.1</span>
    </div>

    <div class="warn">
      ⚠️ <strong>تذكير أمان:</strong> احتفظ بنسخة احتياطية آمنة من ملف المفتاح الخاص
      <code class="mono" style="color:#fff">tools/license-keygen/keys/private.pem</code>
      ولا تشاركه مع أي شخص؛ بدونه لا يمكن توليد أكواد تفعيل لنسخ العميل الحالية.
    </div>

    <div class="grid">
      <section class="card">
        <h2>⚡ إصدار كود تفعيل جديد</h2>
        <form id="gen-form">
          <label for="uid">كود الجهاز (Device UID من شاشة العميل) *</label>
          <input id="uid" class="mono" required placeholder="NZM-A4F9-82C1-E7B3" autocomplete="off" />

          <label>اختر المدة بسرعة أو أدخل عدد الأيام:</label>
          <div class="presets" id="presets">
            <button type="button" class="preset-btn" data-days="7">تجربة 7 أيام</button>
            <button type="button" class="preset-btn" data-days="30">شهر (30 يوم)</button>
            <button type="button" class="preset-btn" data-days="90">3 شهور (90 يوم)</button>
            <button type="button" class="preset-btn" data-days="180">6 شهور (180 يوم)</button>
            <button type="button" class="preset-btn active" data-days="365">سنة (365 يوم)</button>
            <button type="button" class="preset-btn" data-days="730">سنتان (730 يوم)</button>
          </div>

          <div class="row">
            <div>
              <label for="days">المدة بالأيام *</label>
              <input id="days" type="number" min="1" max="3650" value="365" required />
            </div>
            <div>
              <label for="plan">الباقة المفعّلة</label>
              <select id="plan">
                <option value="pro" selected>الاحترافية (Pro)</option>
                <option value="enterprise">الشاملة (Enterprise)</option>
                <option value="basic">الأساسية (Basic)</option>
              </select>
            </div>
          </div>

          <label for="org">اسم المطعم / العميل (اختياري للمتابعة)</label>
          <input id="org" placeholder="مثال: مقهى الأصالة - فرع الرياض" />

          <button type="submit" class="btn btn-primary">⚡ توليد كود التفعيل الموقّع</button>
        </form>

        <div id="gen-err" class="err-box"></div>
        <div id="gen-out" class="out-box">
          <div style="font-size:12px;font-weight:800;color:#166534;margin-bottom:6px">
            ✅ تم توليد كود التفعيل بنجاح — صالح حتى: <span id="out-exp" class="mono"></span>
          </div>
          <textarea id="out-key" rows="3" readonly class="mono" style="font-size:12px;background:#fff"></textarea>
          <div class="actions">
            <button type="button" class="btn btn-primary" style="width:auto;margin:0" id="copy-key-btn">📋 نسخ الكود فقط</button>
            <button type="button" class="btn btn-amber" id="copy-wa-btn">💬 نسخ رسالة واتساب للعميل</button>
          </div>
        </div>
      </section>

      <section class="card">
        <h2>🔍 فحص وتحقق من كود تفعيل</h2>
        <label for="verify-key">الصق كود التفعيل (NZM1-...)</label>
        <textarea id="verify-key" rows="3" class="mono" placeholder="NZM1-..."></textarea>
        <label for="verify-uid">كود الجهاز للمطابقة (اختياري)</label>
        <input id="verify-uid" class="mono" placeholder="NZM-XXXX-XXXX-XXXX" />
        <button type="button" id="verify-btn" class="btn btn-soft" style="width:100%;margin-top:12px">
          🔍 فحص صلاحية الكود وتوقيعه
        </button>
        <pre id="verify-res" style="margin-top:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px;font-size:12px;white-space:pre-wrap;display:none"></pre>
      </section>
    </div>

    <section class="card">
      <h2>📜 سجل الأكواد الصادرة (<span id="ledger-count">0</span>)</h2>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>المسلسل</th>
              <th>العميل / المطعم</th>
              <th>كود الجهاز</th>
              <th>المدة</th>
              <th>الباقة</th>
              <th>ينتهي في</th>
              <th>إجراء</th>
            </tr>
          </thead>
          <tbody id="ledger-body"></tbody>
        </table>
      </div>
    </section>
  </div>
  <div id="toast" class="toast"></div>
  <script>
    const toastEl = document.getElementById('toast');
    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      setTimeout(() => toastEl.classList.remove('show'), 2200);
    }

    const daysInput = document.getElementById('days');
    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        daysInput.value = btn.dataset.days;
      });
    });

    let lastGenerated = null;

    async function loadLedger() {
      const res = await fetch('/api/ledger');
      const data = await res.json();
      const rows = data.entries || [];
      document.getElementById('ledger-count').textContent = rows.length;
      const tb = document.getElementById('ledger-body');
      if (!rows.length) {
        tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#6b7280;padding:16px">لم يتم إصدار أي أكواد بعد</td></tr>';
        return;
      }
      tb.innerHTML = rows.map((r, idx) => \`
        <tr>
          <td class="mono">\${r.jti || '-'}</td>
          <td><strong>\${(r.org || '—').replace(/</g, '&lt;')}</strong></td>
          <td class="mono">\${r.uid}</td>
          <td>\${r.days} يوم</td>
          <td>\${r.plan}</td>
          <td class="mono">\${(r.expiresAtIso || '').slice(0, 10)}</td>
          <td><button type="button" class="preset-btn" data-copy-idx="\${idx}">📋 نسخ</button></td>
        </tr>
      \`).join('');
      tb.querySelectorAll('[data-copy-idx]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const item = rows[Number(btn.dataset.copyIdx)];
          if (!item) return;
          await navigator.clipboard.writeText(item.activationKey);
          showToast('📋 تم نسخ كود التفعيل ' + item.jti);
        });
      });
    }

    document.getElementById('gen-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('gen-err');
      const outBox = document.getElementById('gen-out');
      errBox.classList.remove('show');
      const body = {
        uid: document.getElementById('uid').value.trim(),
        days: Number(daysInput.value),
        plan: document.getElementById('plan').value,
        org: document.getElementById('org').value.trim(),
      };
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        errBox.textContent = '❌ ' + (data.error || 'تعذر توليد الكود');
        errBox.classList.add('show');
        return;
      }
      lastGenerated = data;
      document.getElementById('out-exp').textContent = data.expiresAtIso.slice(0, 10) + ' (' + data.payload.days + ' يوم)';
      document.getElementById('out-key').value = data.activationKey;
      outBox.classList.add('show');
      showToast('✅ تم توليد الكود وحفظه في السجل');
      loadLedger();
    });

    document.getElementById('copy-key-btn').addEventListener('click', async () => {
      const k = document.getElementById('out-key').value;
      if (!k) return;
      await navigator.clipboard.writeText(k);
      showToast('📋 تم نسخ كود التفعيل');
    });

    document.getElementById('copy-wa-btn').addEventListener('click', async () => {
      if (!lastGenerated) return;
      const p = lastGenerated.payload;
      const msg = [
        '✅ تم تفعيل نسخة حلويات POS (الوضع الأوفلاين)',
        p.org ? ('• المنشأة: ' + p.org) : null,
        '• كود الجهاز: ' + p.uid,
        '• المدة: ' + p.days + ' يوم (حتى ' + lastGenerated.expiresAtIso.slice(0, 10) + ')',
        '• رقم الترخيص: ' + p.jti,
        '',
        '🔑 كود التفعيل (انسخه بالكامل والصقه في البرنامج):',
        lastGenerated.activationKey,
      ].filter(Boolean).join('\\n');
      await navigator.clipboard.writeText(msg);
      showToast('💬 تم نسخ رسالة واتساب جاهزة للعميل');
    });

    document.getElementById('verify-btn').addEventListener('click', async () => {
      const resBox = document.getElementById('verify-res');
      const res = await fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activationKey: document.getElementById('verify-key').value.trim(),
          uid: document.getElementById('verify-uid').value.trim(),
        }),
      });
      const data = await res.json();
      resBox.style.display = 'block';
      resBox.textContent = JSON.stringify(data, null, 2);
    });

    loadLedger();
  </script>
</body>
</html>`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 65536) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(HTML_UI);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/ledger') {
    sendJson(res, 200, { ok: true, entries: readLedger() });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/generate') {
    try {
      const body = await readBody(req);
      const normUid = normalizeDeviceUid(body.uid);
      if (!normUid) {
        sendJson(res, 400, { ok: false, error: 'كود الجهاز غير صحيح — يجب أن يكون بصيغة NZM-XXXX-XXXX-XXXX' });
        return;
      }
      const signed = signLicense({
        uid: normUid,
        days: body.days,
        plan: body.plan,
        org: body.org,
      });
      appendLedgerEntry({
        jti: signed.payload.jti,
        uid: signed.payload.uid,
        days: signed.payload.days,
        plan: signed.payload.plan,
        planLabel: PLAN_LABELS[signed.payload.plan] || signed.payload.plan,
        org: signed.payload.org,
        issuedAtIso: signed.issuedAtIso,
        expiresAtIso: signed.expiresAtIso,
        activationKey: signed.activationKey,
      });
      sendJson(res, 200, { ok: true, ...signed });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'فشل توليد الكود' });
    }
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/verify') {
    try {
      const body = await readBody(req);
      const check = verifyLicenseKey(body.activationKey, body.uid || undefined);
      sendJson(res, 200, check);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'فشل التحقق' });
    }
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`\n🔐 Halawa POS Private License Keygen running at: ${url}`);
  console.log(`🔑 Private signing key: ${PRIVATE_KEY_PATH}\n`);
  if (!process.env.NUZUM_NO_OPEN && process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  }
});
