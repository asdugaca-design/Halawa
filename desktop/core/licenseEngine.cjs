'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { LICENSE_PUBLIC_KEY_PEM } = require('./publicKey.cjs');

const LICENSE_PREFIX = 'NZM1-';
const ALLOWED_PLANS = new Set(['basic', 'pro', 'enterprise']);
const CLOCK_ROLLBACK_TOLERANCE_SEC = 3600; // Tolerate <= 1h DST/NTP drift, block day/month rollback cheats
const BUNDLE_MAGIC = Buffer.from('NZMB01', 'ascii');

let cachedHardwareUid = null;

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

function cleanHardwareToken(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (
    /^(default string|to be filled by o\.e\.m\.|none|n\/a|unknown|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(
      val
    )
  ) {
    return '';
  }
  return val.toUpperCase();
}

function readWindowsMachineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', timeout: 3500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const m = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{8,64})/);
    return m ? cleanHardwareToken(m[1]) : '';
  } catch {
    return '';
  }
}

function readWindowsHardwareSignals() {
  if (process.platform !== 'win32') return { csUuid: '', boardSerial: '' };
  try {
    const psScript =
      "$u=(Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction SilentlyContinue).UUID;" +
      "$b=(Get-CimInstance -ClassName Win32_BaseBoard -ErrorAction SilentlyContinue).SerialNumber;" +
      "Write-Output ($u + '|' + $b)";
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { encoding: 'utf8', timeout: 4500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    const [u = '', b = ''] = out.split('|');
    return {
      csUuid: cleanHardwareToken(u),
      boardSerial: cleanHardwareToken(b),
    };
  } catch {
    return { csUuid: '', boardSerial: '' };
  }
}

function deriveUidFromSignals(signals) {
  const canonical = signals.filter(Boolean).join('||');
  const digest = crypto
    .createHmac('sha256', 'NUZUM_POS_HWID_V1_2026')
    .update(canonical, 'utf8')
    .digest('hex')
    .toUpperCase();
  return `NZM-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
}

function getHardwareUid(options = {}) {
  if (!options.forceRefresh && cachedHardwareUid) {
    return cachedHardwareUid;
  }

  const machineGuid = readWindowsMachineGuid();
  const hw = readWindowsHardwareSignals();
  const signals = [machineGuid, hw.csUuid, hw.boardSerial].filter(Boolean);

  if (signals.length === 0) {
    // Non-Windows or restricted sandbox deterministic fallback
    const cpus = os.cpus();
    signals.push(
      process.platform,
      os.arch(),
      os.hostname(),
      cpus[0]?.model || 'CPU'
    );
  }

  const uid = deriveUidFromSignals(signals);
  cachedHardwareUid = uid;
  return uid;
}

function verifyActivationKey(rawKey, expectedUid, options = {}) {
  const publicKeyPem = options.publicKeyPem || LICENSE_PUBLIC_KEY_PEM;
  const key = String(rawKey || '').trim().replace(/\s+/g, '');
  if (!key.startsWith(LICENSE_PREFIX)) {
    return {
      ok: false,
      reason: 'INVALID_FORMAT',
      message: 'صيغة كود التفعيل غير صحيحة — يجب أن يبدأ بـ NZM1-',
    };
  }

  const body = key.slice(LICENSE_PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      ok: false,
      reason: 'INVALID_FORMAT',
      message: 'كود التفعيل ناقص أو تالف — تأكد من نسخه بالكامل',
    };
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
      message: 'كود التفعيل غير معتمد أو تم التلاعب به — التوقيع الرقمي غير صحيح',
    };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(payloadB64).toString('utf8'));
  } catch {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'تعذر قراءة محتوى كود التفعيل' };
  }

  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.uid !== 'string' ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    payload.exp <= payload.iat
  ) {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'بنية كود التفعيل غير صالحة' };
  }

  const normPayloadUid = normalizeDeviceUid(payload.uid);
  const normExpectedUid = expectedUid ? normalizeDeviceUid(expectedUid) : null;
  if (!normPayloadUid) {
    return { ok: false, reason: 'CORRUPT_PAYLOAD', message: 'كود الجهاز داخل الترخيص غير صالح' };
  }
  if (expectedUid && (!normExpectedUid || normPayloadUid !== normExpectedUid)) {
    return {
      ok: false,
      reason: 'UID_MISMATCH',
      message: 'هذا الكود مخصص لجهاز آخر ولا يطابق كود جهازك الحالي',
      payload,
    };
  }

  const nowSec =
    typeof options.nowSec === 'number' && Number.isFinite(options.nowSec)
      ? Math.floor(options.nowSec)
      : Math.floor(Date.now() / 1000);

  if (nowSec < payload.iat - 86400) {
    return {
      ok: false,
      reason: 'CLOCK_BEFORE_ISSUE',
      message: 'تاريخ جهازك أقدم من تاريخ إصدار الترخيص — يرجى ضبط تاريخ ووقت Windows الصحيح',
      payload,
    };
  }

  if (nowSec > payload.exp) {
    return {
      ok: false,
      reason: 'EXPIRED',
      message: 'انتهت مدة ترخيص الوضع الأوفلاين — يرجى إدخال كود تجديد جديد',
      payload,
      uid: normPayloadUid,
      plan: ALLOWED_PLANS.has(payload.plan) ? payload.plan : 'pro',
      org: String(payload.org || ''),
      jti: String(payload.jti || ''),
      issuedAtIso: new Date(payload.iat * 1000).toISOString(),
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

function deriveLocalStorageKey(deviceUid, purpose) {
  return crypto
    .createHmac('sha256', `NUZUM_LOCAL_SEAL_${purpose}_V1`)
    .update(String(deviceUid || ''), 'utf8')
    .digest();
}

function sealLocalJson(obj, deviceUid, purpose, safeStorage) {
  const key = deriveLocalStorageKey(deviceUid, purpose);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from('NZS1', 'ascii'), iv, tag, encrypted]);

  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
    try {
      const dpapi = safeStorage.encryptString(payload.toString('base64'));
      return Buffer.concat([Buffer.from('DPAPI:', 'ascii'), dpapi]);
    } catch {
      // Fall back to AES-256-GCM hardware-bound seal
    }
  }
  return payload;
}

function unsealLocalJson(rawBuf, deviceUid, purpose, safeStorage) {
  if (!rawBuf || rawBuf.length < 32) return null;
  let sealed = rawBuf;
  const dpapiPrefix = Buffer.from('DPAPI:', 'ascii');
  if (rawBuf.subarray(0, dpapiPrefix.length).equals(dpapiPrefix)) {
    if (!safeStorage || typeof safeStorage.decryptString !== 'function') {
      return null;
    }
    try {
      const b64 = safeStorage.decryptString(rawBuf.subarray(dpapiPrefix.length));
      sealed = Buffer.from(b64, 'base64');
    } catch {
      return null;
    }
  }

  if (sealed.length < 32 || !sealed.subarray(0, 4).equals(Buffer.from('NZS1', 'ascii'))) {
    return null;
  }

  try {
    const iv = sealed.subarray(4, 16);
    const tag = sealed.subarray(16, 32);
    const ciphertext = sealed.subarray(32);
    const key = deriveLocalStorageKey(deviceUid, purpose);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    return null;
  }
}

function createLicenseStore(config) {
  const userDataDir = config.userDataDir;
  const secondaryDir =
    config.secondaryDir ||
    path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'NuzumPOS-SysGuard');
  const deviceUid = config.deviceUid || getHardwareUid();
  const publicKeyPem = config.publicKeyPem || LICENSE_PUBLIC_KEY_PEM;
  const safeStorage = config.safeStorage || null;

  const licenseFile = path.join(userDataDir, 'license.nzm');
  const primaryAnchorFile = path.join(userDataDir, '.clock-anchor.nzm');
  const secondaryAnchorFile = path.join(secondaryDir, '.sys-anchor.nzm');

  function readAnchorFile(filePath) {
    if (!fs.existsSync(filePath)) return { state: 'missing', data: null };
    try {
      const buf = fs.readFileSync(filePath);
      const data = unsealLocalJson(buf, deviceUid, 'CLOCK_ANCHOR', safeStorage);
      if (
        !data ||
        data.uid !== deviceUid ||
        typeof data.maxSeenSec !== 'number' ||
        !Number.isFinite(data.maxSeenSec)
      ) {
        return { state: 'tampered', data: null };
      }
      return { state: 'ok', data };
    } catch {
      return { state: 'tampered', data: null };
    }
  }

  function writeAnchors(anchorData) {
    const sealed = sealLocalJson(anchorData, deviceUid, 'CLOCK_ANCHOR', safeStorage);
    for (const target of [primaryAnchorFile, secondaryAnchorFile]) {
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, sealed);
      } catch {
        // Best-effort secondary mirror; primary must survive
      }
    }
  }

  function inspectAnchors() {
    const a1 = readAnchorFile(primaryAnchorFile);
    const a2 = readAnchorFile(secondaryAnchorFile);

    if (a1.state === 'tampered' || a2.state === 'tampered') {
      return { tampered: true, maxSeenSec: 0, healNeeded: false };
    }
    const maxSeenSec = Math.max(a1.data?.maxSeenSec || 0, a2.data?.maxSeenSec || 0);
    const healNeeded = (a1.state === 'ok' && a2.state === 'missing') || (a1.state === 'missing' && a2.state === 'ok');
    return { tampered: false, maxSeenSec, healNeeded };
  }

  function checkStatus(nowSecOverride) {
    const nowSec =
      typeof nowSecOverride === 'number' && Number.isFinite(nowSecOverride)
        ? Math.floor(nowSecOverride)
        : Math.floor(Date.now() / 1000);

    const anchorInfo = inspectAnchors();
    if (anchorInfo.tampered) {
      return {
        ok: false,
        reason: 'CLOCK_ANCHOR_TAMPERED',
        uid: deviceUid,
        message: 'تم اكتشاف تعديل غير مصرح به في ملفات حماية الترخيص — يرجى إعادة التفعيل بكود صالح',
      };
    }

    if (!fs.existsSync(licenseFile)) {
      return {
        ok: false,
        reason: 'NOT_ACTIVATED',
        uid: deviceUid,
        message: 'الوضع الأوفلاين غير مفعّل بعد — أرسل كود الجهاز للحصول على كود التفعيل',
      };
    }

    let stored = null;
    try {
      const raw = fs.readFileSync(licenseFile);
      stored = unsealLocalJson(raw, deviceUid, 'LICENSE_FILE', safeStorage);
    } catch {
      stored = null;
    }

    if (!stored || typeof stored.activationKey !== 'string') {
      return {
        ok: false,
        reason: 'CORRUPT_OR_TAMPERED',
        uid: deviceUid,
        message: 'ملف الترخيص تالف أو تم التلاعب به — يرجى إعادة إدخال كود التفعيل',
      };
    }

    if (anchorInfo.maxSeenSec > 0 && nowSec < anchorInfo.maxSeenSec - CLOCK_ROLLBACK_TOLERANCE_SEC) {
      return {
        ok: false,
        reason: 'CLOCK_TAMPERED',
        uid: deviceUid,
        maxSeenSec: anchorInfo.maxSeenSec,
        nowSec,
        message:
          'تم اكتشاف إرجاع تاريخ/ساعة Windows للخلف — يرجى ضبط الوقت الصحيح لاستئناف عمل النظام الأوفلاين',
      };
    }

    const effectiveNowSec = Math.max(nowSec, anchorInfo.maxSeenSec);
    const verified = verifyActivationKey(stored.activationKey, deviceUid, {
      publicKeyPem,
      nowSec: effectiveNowSec,
    });
    if (!verified.ok) {
      return { ...verified, uid: deviceUid };
    }

    // Advance & heal dual clock anchors
    if (anchorInfo.healNeeded || effectiveNowSec > anchorInfo.maxSeenSec + 120) {
      writeAnchors({
        uid: deviceUid,
        maxSeenSec: effectiveNowSec,
        jti: verified.jti,
        updatedAt: new Date(effectiveNowSec * 1000).toISOString(),
      });
    }

    return verified;
  }

  function activate(activationKey, nowSecOverride) {
    const nowSec =
      typeof nowSecOverride === 'number' && Number.isFinite(nowSecOverride)
        ? Math.floor(nowSecOverride)
        : Math.floor(Date.now() / 1000);

    const anchorInfo = inspectAnchors();
    if (!anchorInfo.tampered && anchorInfo.maxSeenSec > 0 && nowSec < anchorInfo.maxSeenSec - CLOCK_ROLLBACK_TOLERANCE_SEC) {
      return {
        ok: false,
        reason: 'CLOCK_TAMPERED',
        uid: deviceUid,
        message:
          'لا يمكن تفعيل الكود أثناء إرجاع ساعة الجهاز للخلف — اضبط تاريخ Windows الصحيح أولاً',
      };
    }

    const effectiveNowSec = anchorInfo.tampered ? nowSec : Math.max(nowSec, anchorInfo.maxSeenSec);
    const verified = verifyActivationKey(activationKey, deviceUid, {
      publicKeyPem,
      nowSec: effectiveNowSec,
    });
    if (!verified.ok) {
      return { ...verified, uid: deviceUid };
    }

    const cleanKey = String(activationKey).trim().replace(/\s+/g, '');
    fs.mkdirSync(userDataDir, { recursive: true });
    const sealedLicense = sealLocalJson(
      {
        uid: deviceUid,
        activationKey: cleanKey,
        activatedAt: new Date(effectiveNowSec * 1000).toISOString(),
      },
      deviceUid,
      'LICENSE_FILE',
      safeStorage
    );
    fs.writeFileSync(licenseFile, sealedLicense);

    writeAnchors({
      uid: deviceUid,
      maxSeenSec: Math.max(effectiveNowSec, verified.payload.iat),
      jti: verified.jti,
      updatedAt: new Date(effectiveNowSec * 1000).toISOString(),
    });

    return verified;
  }

  return {
    deviceUid,
    licenseFile,
    primaryAnchorFile,
    secondaryAnchorFile,
    checkStatus,
    activate,
  };
}

function verifyAndDecryptOfflineBundle(bundleBuf, sigText, aesKeyBuf, publicKeyPemOverride) {
  const publicKeyPem = publicKeyPemOverride || LICENSE_PUBLIC_KEY_PEM;
  if (!Buffer.isBuffer(bundleBuf) || bundleBuf.length < BUNDLE_MAGIC.length + 28) {
    throw new Error('BUNDLE_MISSING_OR_TRUNCATED');
  }
  const parts = String(sigText || '').trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('BUNDLE_SIG_INVALID');
  }
  const [envB64, sigB64] = parts;
  const sigBuf = fromBase64Url(sigB64);
  const sigOk =
    sigBuf.length === 64 &&
    toBase64Url(sigBuf) === sigB64 &&
    crypto.verify(null, Buffer.from(envB64, 'utf8'), publicKeyPem, sigBuf);
  if (!sigOk) {
    throw new Error('BUNDLE_SIG_TAMPERED');
  }
  const envelope = JSON.parse(fromBase64Url(envB64).toString('utf8'));
  const actualSha = crypto.createHash('sha256').update(bundleBuf).digest('hex');
  if (envelope.sha256 !== actualSha || envelope.bytes !== bundleBuf.length) {
    throw new Error('BUNDLE_HASH_MISMATCH');
  }

  if (!bundleBuf.subarray(0, BUNDLE_MAGIC.length).equals(BUNDLE_MAGIC)) {
    throw new Error('BUNDLE_MAGIC_INVALID');
  }
  const offset = BUNDLE_MAGIC.length;
  const iv = bundleBuf.subarray(offset, offset + 12);
  const tag = bundleBuf.subarray(offset + 12, offset + 28);
  const ciphertext = bundleBuf.subarray(offset + 28);

  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKeyBuf, iv);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const jsonBuf = zlib.brotliDecompressSync(compressed);
  const parsed = JSON.parse(jsonBuf.toString('utf8'));
  if (!parsed || typeof parsed.files !== 'object') {
    throw new Error('BUNDLE_CONTENT_INVALID');
  }

  const fileMap = new Map();
  for (const [relPath, entry] of Object.entries(parsed.files)) {
    if (!entry || typeof entry.b64 !== 'string') continue;
    fileMap.set(relPath, {
      buf: Buffer.from(entry.b64, 'base64'),
      contentType: String(entry.ct || 'application/octet-stream'),
    });
  }
  return {
    builtAt: envelope.builtAt || '',
    sha256: actualSha,
    files: fileMap,
  };
}

module.exports = {
  LICENSE_PREFIX,
  BUNDLE_MAGIC,
  CLOCK_ROLLBACK_TOLERANCE_SEC,
  normalizeDeviceUid,
  deriveUidFromSignals,
  getHardwareUid,
  verifyActivationKey,
  createLicenseStore,
  verifyAndDecryptOfflineBundle,
};
