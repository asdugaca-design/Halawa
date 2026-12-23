'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEYGEN_DIR = __dirname;
const KEYS_DIR = path.join(KEYGEN_DIR, 'keys');
const PRIVATE_KEY_PATH = path.join(KEYS_DIR, 'private.pem');
const PUBLIC_KEY_PATH = path.join(KEYS_DIR, 'public.pem');
const LEDGER_PATH = path.join(KEYGEN_DIR, 'issued-licenses.json');
const DESKTOP_PUBLIC_KEY_MODULE = path.resolve(KEYGEN_DIR, '..', '..', 'desktop', 'core', 'publicKey.cjs');

const ALLOWED_PLANS = new Set(['basic', 'pro', 'enterprise']);
const LICENSE_PREFIX = 'NZM1-';

function normalizeDeviceUid(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  let hex = cleaned;
  if (hex.startsWith('NZM')) {
    hex = hex.slice(3);
  }
  if (!/^[0-9A-F]{12}$/.test(hex)) {
    return null;
  }
  return `NZM-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, 'base64');
}

function writeDesktopPublicKeyModule(publicKeyPem) {
  fs.mkdirSync(path.dirname(DESKTOP_PUBLIC_KEY_MODULE), { recursive: true });
  const content =
    `'use strict';\n\n` +
    `// AUTO-GENERATED PUBLIC VERIFICATION KEY ONLY (Ed25519 SPKI).\n` +
    `// Safe to embed in desktop builds — NEVER contains private signing material.\n` +
    `const LICENSE_PUBLIC_KEY_PEM = ${JSON.stringify(publicKeyPem)};\n\n` +
    `module.exports = { LICENSE_PUBLIC_KEY_PEM };\n`;
  fs.writeFileSync(DESKTOP_PUBLIC_KEY_MODULE, content, 'utf8');
}

function ensureKeyPair() {
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  if (fs.existsSync(PRIVATE_KEY_PATH) && fs.existsSync(PUBLIC_KEY_PATH)) {
    const privateKeyPem = fs.readFileSync(PRIVATE_KEY_PATH, 'utf8');
    const publicKeyPem = fs.readFileSync(PUBLIC_KEY_PATH, 'utf8');
    if (!fs.existsSync(DESKTOP_PUBLIC_KEY_MODULE)) {
      writeDesktopPublicKeyModule(publicKeyPem);
    }
    return { privateKeyPem, publicKeyPem, created: false };
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

  fs.writeFileSync(PRIVATE_KEY_PATH, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(PUBLIC_KEY_PATH, publicKeyPem, 'utf8');
  writeDesktopPublicKeyModule(publicKeyPem);
  return { privateKeyPem, publicKeyPem, created: true };
}

function signLicense(options, privateKeyPemOverride) {
  const { privateKeyPem } = privateKeyPemOverride
    ? { privateKeyPem: privateKeyPemOverride }
    : ensureKeyPair();

  const uid = normalizeDeviceUid(options.uid);
  if (!uid) {
    throw new Error('كود الجهاز غير صالح — يجب أن يكون بصيغة NZM-XXXX-XXXX-XXXX');
  }

  const days = Math.floor(Number(options.days));
  if (!Number.isFinite(days) || days < 1 || days > 3650) {
    throw new Error('المدة بالأيام يجب أن تكون رقماً صحيحاً بين 1 و 3650 يوماً');
  }

  const plan = ALLOWED_PLANS.has(String(options.plan || '').toLowerCase())
    ? String(options.plan).toLowerCase()
    : 'pro';
  const org = String(options.org || '').trim().slice(0, 80);
  const nowSec =
    typeof options.issuedAtSec === 'number' && Number.isFinite(options.issuedAtSec)
      ? Math.floor(options.issuedAtSec)
      : Math.floor(Date.now() / 1000);
  const expSec = nowSec + days * 86400;
  const year = new Date(nowSec * 1000).getUTCFullYear();
  const serialRand = crypto.randomBytes(3).toString('hex').toUpperCase();
  const jti = `LIC-${year}-${serialRand}`;

  const payload = {
    v: 1,
    uid,
    iat: nowSec,
    exp: expSec,
    days,
    plan,
    org,
    jti,
  };

  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const signature = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem);
  const sigB64 = toBase64Url(signature);
  const activationKey = `${LICENSE_PREFIX}${payloadB64}.${sigB64}`;

  return {
    activationKey,
    payload,
    issuedAtIso: new Date(nowSec * 1000).toISOString(),
    expiresAtIso: new Date(expSec * 1000).toISOString(),
  };
}

function verifyLicenseKey(rawKey, expectedUid, publicKeyPemOverride, nowSecOverride) {
  const publicKeyPem = publicKeyPemOverride || ensureKeyPair().publicKeyPem;
  const key = String(rawKey || '').trim().replace(/\s+/g, '');
  if (!key.startsWith(LICENSE_PREFIX)) {
    return { ok: false, reason: 'INVALID_FORMAT', message: 'صيغة كود التفعيل غير صحيحة (يجب أن يبدأ بـ NZM1-)' };
  }

  const body = key.slice(LICENSE_PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'INVALID_FORMAT', message: 'كود التفعيل ناقص أو تالف' };
  }

  const [payloadB64, sigB64] = parts;
  let sigValid = false;
  try {
    const sigBuf = fromBase64Url(sigB64);
    sigValid =
      sigBuf.length === 64 &&
      toBase64Url(sigBuf) === sigB64 &&
      crypto.verify(null, Buffer.from(payloadB64, 'utf8'), publicKeyPem, sigBuf);
  } catch {
    sigValid = false;
  }
  if (!sigValid) {
    return {
      ok: false,
      reason: 'INVALID_SIGNATURE',
      message: 'توقيع كود التفعيل غير صحيح — الكود مزوّر أو معدّل',
    };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(payloadB64).toString('utf8'));
  } catch {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'تعذر قراءة بيانات كود التفعيل' };
  }

  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.uid !== 'string' ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    payload.exp <= payload.iat
  ) {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'بيانات كود التفعيل غير مكتملة' };
  }

  const normPayloadUid = normalizeDeviceUid(payload.uid);
  if (!normPayloadUid) {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'معرّف الجهاز داخل الكود غير صالح' };
  }

  if (expectedUid) {
    const normExpected = normalizeDeviceUid(expectedUid);
    if (!normExpected || normPayloadUid !== normExpected) {
      return {
        ok: false,
        reason: 'UID_MISMATCH',
        message: 'كود التفعيل هذا مخصص لجهاز آخر ولا يطابق كود جهازك الحالي',
        payload,
      };
    }
  }

  const nowSec =
    typeof nowSecOverride === 'number' && Number.isFinite(nowSecOverride)
      ? Math.floor(nowSecOverride)
      : Math.floor(Date.now() / 1000);

  if (nowSec < payload.iat - 86400) {
    return {
      ok: false,
      reason: 'CLOCK_BEFORE_ISSUE',
      message: 'تاريخ ساعة الجهاز مضبوط قبل تاريخ إصدار الترخيص — يرجى تصحيح تاريخ ووقت Windows',
      payload,
    };
  }

  if (nowSec > payload.exp) {
    return {
      ok: false,
      reason: 'EXPIRED',
      message: 'انتهت صلاحية كود التفعيل — يرجى التواصل للتجديد',
      payload,
      expiresAtIso: new Date(payload.exp * 1000).toISOString(),
      daysRemaining: 0,
    };
  }

  const daysRemaining = Math.max(1, Math.ceil((payload.exp - nowSec) / 86400));
  return {
    ok: true,
    reason: 'VALID',
    payload,
    uid: normPayloadUid,
    plan: ALLOWED_PLANS.has(payload.plan) ? payload.plan : 'pro',
    org: String(payload.org || ''),
    jti: String(payload.jti || ''),
    issuedAtIso: new Date(payload.iat * 1000).toISOString(),
    expiresAtIso: new Date(payload.exp * 1000).toISOString(),
    daysRemaining,
  };
}

function signBundleBuffer(bundleBuffer, privateKeyPemOverride) {
  const { privateKeyPem } = privateKeyPemOverride
    ? { privateKeyPem: privateKeyPemOverride }
    : ensureKeyPair();
  const sha256 = crypto.createHash('sha256').update(bundleBuffer).digest('hex');
  const envelope = JSON.stringify({
    v: 1,
    sha256,
    bytes: bundleBuffer.length,
    builtAt: new Date().toISOString(),
  });
  const envB64 = toBase64Url(Buffer.from(envelope, 'utf8'));
  const sig = crypto.sign(null, Buffer.from(envB64, 'utf8'), privateKeyPem);
  return `${envB64}.${toBase64Url(sig)}`;
}

function readLedger() {
  try {
    if (!fs.existsSync(LEDGER_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLedgerEntry(entry) {
  const list = readLedger();
  const next = [entry, ...list].slice(0, 2000);
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

module.exports = {
  LICENSE_PREFIX,
  PRIVATE_KEY_PATH,
  PUBLIC_KEY_PATH,
  LEDGER_PATH,
  DESKTOP_PUBLIC_KEY_MODULE,
  normalizeDeviceUid,
  ensureKeyPair,
  signLicense,
  verifyLicenseKey,
  signBundleBuffer,
  readLedger,
  appendLedgerEntry,
};
