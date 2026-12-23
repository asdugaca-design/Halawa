import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import { buildShortLocalTableUrl, buildWifiQrPayload } from '../services/localLanBridge';

const require = createRequire(import.meta.url);
const keygenCore = require(path.resolve(process.cwd(), 'tools/license-keygen/keygen-core.cjs'));
const licenseEngine = require(path.resolve(process.cwd(), 'desktop/core/licenseEngine.cjs'));
const { createLocalLanServer, formatHttpBaseUrl } = require(
  path.resolve(process.cwd(), 'desktop/core/localServer.cjs')
);

const tempDirs: string[] = [];
function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

describe('Offline Desktop Licensing, Anti-Tamper, Encrypted Bundle & Local LAN Server Suite', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const testPubPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const testPrivPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const testUid = 'NZM-A1B2-C3D4-E5F6';

  it('signs and verifies Ed25519 licenses by year or custom days and rejects forgery/mismatch/expiry', () => {
    const baseNow = 1_800_000_000;
    const yearly = keygenCore.signLicense(
      { uid: testUid, days: 365, plan: 'pro', org: 'مقهى الأصالة', issuedAtSec: baseNow },
      testPrivPem
    );
    expect(yearly.activationKey.startsWith('NZM1-')).toBe(true);

    const validCheck = licenseEngine.verifyActivationKey(yearly.activationKey, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 100,
    });
    expect(validCheck.ok).toBe(true);
    expect(validCheck.plan).toBe('pro');
    expect(validCheck.daysRemaining).toBe(365);
    expect(validCheck.org).toBe('مقهى الأصالة');

    // Custom 15-day trial key
    const trial = keygenCore.signLicense(
      { uid: testUid, days: 15, plan: 'basic', issuedAtSec: baseNow },
      testPrivPem
    );
    const trialCheck = licenseEngine.verifyActivationKey(trial.activationKey, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 5 * 86400,
    });
    expect(trialCheck.ok).toBe(true);
    expect(trialCheck.daysRemaining).toBe(10);

    // Wrong device UID rejected
    const wrongUid = licenseEngine.verifyActivationKey(yearly.activationKey, 'NZM-9999-8888-7777', {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 100,
    });
    expect(wrongUid.ok).toBe(false);
    expect(wrongUid.reason).toBe('UID_MISMATCH');

    // Tampering 1 character in payload or signature rejected
    const tampered =
      yearly.activationKey.slice(0, -1) + (yearly.activationKey.endsWith('A') ? 'B' : 'A');
    const tamperedRes = licenseEngine.verifyActivationKey(tampered, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 100,
    });
    expect(tamperedRes.ok).toBe(false);
    expect(tamperedRes.reason).toBe('INVALID_SIGNATURE');

    // Attacker's own Ed25519 key pair rejected
    const rogue = crypto.generateKeyPairSync('ed25519');
    const rogueSigned = keygenCore.signLicense(
      { uid: testUid, days: 365, plan: 'enterprise', issuedAtSec: baseNow },
      rogue.privateKey.export({ type: 'pkcs8', format: 'pem' })
    );
    const rogueRes = licenseEngine.verifyActivationKey(rogueSigned.activationKey, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 100,
    });
    expect(rogueRes.ok).toBe(false);
    expect(rogueRes.reason).toBe('INVALID_SIGNATURE');

    // Expired key rejected
    const expiredRes = licenseEngine.verifyActivationKey(trial.activationKey, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow + 16 * 86400,
    });
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.reason).toBe('EXPIRED');

    // Clock rolled back before issue date rejected
    const backClockRes = licenseEngine.verifyActivationKey(yearly.activationKey, testUid, {
      publicKeyPem: testPubPem,
      nowSec: baseNow - 3 * 86400,
    });
    expect(backClockRes.ok).toBe(false);
    expect(backClockRes.reason).toBe('CLOCK_BEFORE_ISSUE');
  });

  it('encrypts stored license on disk, detects clock rollback, heals deleted anchor, and rejects file edits', () => {
    const userDataDir = mkTempDir('nuzum-lic-primary-');
    const secondaryDir = mkTempDir('nuzum-lic-secondary-');
    const baseNow = 1_800_000_000;

    const store = licenseEngine.createLicenseStore({
      userDataDir,
      secondaryDir,
      deviceUid: testUid,
      publicKeyPem: testPubPem,
    });

    expect(store.checkStatus(baseNow).reason).toBe('NOT_ACTIVATED');

    const signed = keygenCore.signLicense(
      { uid: testUid, days: 30, plan: 'enterprise', org: 'مطعم النخبة', issuedAtSec: baseNow },
      testPrivPem
    );
    const actRes = store.activate(signed.activationKey, baseNow + 60);
    expect(actRes.ok).toBe(true);

    // Stored files must NEVER contain plaintext key or JSON
    const rawLicBuf = fs.readFileSync(store.licenseFile);
    expect(rawLicBuf.toString('utf8')).not.toContain('NZM1-');
    expect(rawLicBuf.toString('utf8')).not.toContain(testUid);
    expect(fs.existsSync(store.primaryAnchorFile)).toBe(true);
    expect(fs.existsSync(store.secondaryAnchorFile)).toBe(true);

    // Advance clock by 10 days -> still valid, anchors advance
    const day10 = store.checkStatus(baseNow + 10 * 86400);
    expect(day10.ok).toBe(true);
    expect(day10.daysRemaining).toBe(20);

    // Roll clock backwards by 2 days -> caught immediately!
    const rolledBack = store.checkStatus(baseNow + 8 * 86400);
    expect(rolledBack.ok).toBe(false);
    expect(rolledBack.reason).toBe('CLOCK_TAMPERED');

    // Deleting primary anchor while secondary exists -> STILL catches rollback & heals primary
    fs.unlinkSync(store.primaryAnchorFile);
    const stillCaught = store.checkStatus(baseNow + 8 * 86400);
    expect(stillCaught.ok).toBe(false);
    expect(stillCaught.reason).toBe('CLOCK_TAMPERED');

    // Restoring real clock heals primary anchor automatically
    const restored = store.checkStatus(baseNow + 11 * 86400);
    expect(restored.ok).toBe(true);
    expect(fs.existsSync(store.primaryAnchorFile)).toBe(true);

    // Flipping 1 byte in stored license file triggers tamper rejection
    const corruptedLic = Buffer.from(fs.readFileSync(store.licenseFile));
    corruptedLic[corruptedLic.length - 1] ^= 0xff;
    fs.writeFileSync(store.licenseFile, corruptedLic);
    const corruptCheck = store.checkStatus(baseNow + 11 * 86400);
    expect(corruptCheck.ok).toBe(false);
    expect(corruptCheck.reason).toBe('CORRUPT_OR_TAMPERED');
  });

  it('verifies Ed25519 signature and AES-256-GCM decrypts offline bundle in RAM, rejecting any 1-byte tamper', () => {
    const aesKey = crypto.randomBytes(32);
    const rawPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        files: {
          'index.html': {
            b64: Buffer.from('<html><head></head><body>NUZUM</body></html>', 'utf8').toString('base64'),
            ct: 'text/html; charset=utf-8',
          },
        },
      }),
      'utf8'
    );
    const compressed = zlib.brotliCompressSync(rawPayload);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const enc = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const tag = cipher.getAuthTag();
    const bundleBuf = Buffer.concat([licenseEngine.BUNDLE_MAGIC, iv, tag, enc]);
    const sigText = keygenCore.signBundleBuffer(bundleBuf, testPrivPem);

    const decrypted = licenseEngine.verifyAndDecryptOfflineBundle(bundleBuf, sigText, aesKey, testPubPem);
    expect(decrypted.files.get('index.html')?.buf.toString('utf8')).toContain('NUZUM');

    // Tamper 1 byte of encrypted bundle -> rejected
    const badBundle = Buffer.from(bundleBuf);
    badBundle[badBundle.length - 1] ^= 0x01;
    expect(() =>
      licenseEngine.verifyAndDecryptOfflineBundle(badBundle, sigText, aesKey, testPubPem)
    ).toThrow(/BUNDLE_HASH_MISMATCH/);

    // Tamper 1 char of signature -> rejected
    const badSig = sigText.slice(0, -1) + (sigText.endsWith('A') ? 'B' : 'A');
    expect(() =>
      licenseEngine.verifyAndDecryptOfflineBundle(bundleBuf, badSig, aesKey, testPubPem)
    ).toThrow(/BUNDLE_SIG_TAMPERED/);
  });

  it('serves LAN QR Menu, computes authoritative totals, pushes live SSE orders to POS, and enforces license & host token', async () => {
    const stateFile = path.join(mkTempDir('nuzum-lan-state-'), 'state.json');
    let licenseOk = true;
    const memFiles = new Map([
      [
        'index.html',
        {
          buf: Buffer.from('<!doctype html><html><head><title>Nuzum</title></head><body>APP</body></html>'),
          contentType: 'text/html; charset=utf-8',
        },
      ],
    ]);

    const srv = createLocalLanServer({
      port: 18787 + Math.floor(Math.random() * 500),
      stateFilePath: stateFile,
      memoryFiles: memFiles,
      getLicenseStatus: () =>
        licenseOk
          ? { ok: true, plan: 'pro', daysRemaining: 365, expiresAtIso: '2027-12-15T00:00:00.000Z', uid: testUid }
          : { ok: false, reason: 'EXPIRED', message: 'Expired' },
    });

    const info = await srv.start();
    const base = `http://127.0.0.1:${info.port}`;

    try {
      // 1. Injected index.html activates window.__NUZUM_OFFLINE_LAN__ without exposing hostToken!
      const htmlRes = await fetch(`${base}/pos`);
      const htmlText = await htmlRes.text();
      expect(htmlRes.status).toBe(200);
      expect(htmlText).toContain('window.__NUZUM_OFFLINE_LAN__');
      expect(htmlText).not.toContain(srv.hostToken);

      // 2. Host endpoint rejects missing/wrong token
      const unauthHost = await fetch(`${base}/api/local/host/publish-menu`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bundle: {} }),
      });
      expect(unauthHost.status).toBe(403);

      // 3. Cashier host publishes menu (including wholesale cost that MUST be stripped)
      const pubRes = await fetch(`${base}/api/local/host/publish-menu`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nuzum-Host-Token': srv.hostToken,
        },
        body: JSON.stringify({
          bundle: {
            tenant: {
              id: 't-local-1',
              slug: 'alasalah',
              name_ar: 'مقهى الأصالة',
              subscription_status: 'active',
              vat_mode: 'exclusive',
              vat_rate: 15,
              active_branch_id: 'b-main',
              menu_design: { allowOrdering: true },
            },
            branches: [{ id: 'b-main', name: 'الفرع الرئيسي', active: true }],
            categories: [{ id: 'c1', name_ar: 'قهوة', active: true, sort_order: 1 }],
            products: [
              {
                id: 'p1',
                category_id: 'c1',
                name_ar: 'لاتيه بارد',
                name_en: 'Iced Latte',
                emoji: '☕',
                price: 20,
                cost: 7.5,
                available: true,
                modifiers: [{ id: 'm1', name_ar: 'حليب شوفان', name_en: 'Oat Milk', price: 4, cost: 1.5 }],
              },
            ],
            coupons: [],
          },
        }),
      });
      expect(pubRes.status).toBe(200);

      // 4. Customer phone reads public menu over LAN -> wholesale costs stripped to 0
      const menuRes = await fetch(`${base}/api/local/public/menu/alasalah`);
      expect(menuRes.status).toBe(200);
      const menuJson = (await menuRes.json()) as {
        products: Array<{ cost: number; modifiers: Array<{ cost: number }> }>;
      };
      expect(menuJson.products[0].cost).toBe(0);
      expect(menuJson.products[0].modifiers[0].cost).toBe(0);

      // 4B. Ultra-short table QR routes (/t/5 and /t/takeaway) redirect directly to the published menu + table + branch
      const shortTableRes = await fetch(`${base}/t/5`, { redirect: 'manual' });
      expect(shortTableRes.status).toBe(302);
      expect(shortTableRes.headers.get('location')).toBe('/m/alasalah?table=5&branch=b-main');

      const shortTakeawayRes = await fetch(`${base}/t/takeaway`, { redirect: 'manual' });
      expect(shortTakeawayRes.status).toBe(302);
      expect(shortTakeawayRes.headers.get('location')).toBe(
        `/m/alasalah?table=${encodeURIComponent('سفري')}&branch=b-main`
      );

      // 5. Subscribe to SSE stream as Cashier POS & submit customer QR order with forged price (0.01)
      const ssePromise = new Promise<{ table: string; eventType: string; row: { total: number; pager_number: string } }>(
        (resolve, reject) => {
          const req = http.get(`${base}/api/local/events?tenantId=t-local-1`, (res) => {
            let buf = '';
            res.on('data', (chunk) => {
              buf += chunk.toString('utf8');
              const match = buf.match(/event: ops\ndata: (.+)\n\n/);
              if (match) {
                req.destroy();
                resolve(JSON.parse(match[1]));
              }
            });
          });
          req.on('error', reject);
          setTimeout(() => {
            req.destroy();
            reject(new Error('SSE_TIMEOUT'));
          }, 5000);
        }
      );

      // Give SSE a brief moment to connect before customer submits order
      await new Promise((r) => setTimeout(r, 80));

      const orderRes = await fetch(`${base}/api/local/public/qr-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_slug: 'alasalah',
          branch_id: 'b-main',
          table_number: '5',
          customer_name: 'أحمد',
          items: [
            {
              product_id: 'p1',
              qty: 2,
              unit_price: 0.01, // Forged price MUST be ignored!
              modifiers: [{ id: 'm1', name_ar: 'حليب شوفان', price: 0 }],
              removals: [],
              item_note: 'بدون سكر',
            },
          ],
        }),
      });
      expect(orderRes.status).toBe(200);
      const orderJson = (await orderRes.json()) as {
        qr_order_id: string;
        status_id: string;
        pager_number: string;
        subtotal: number;
        vat_amount: number;
        total: number;
      };
      // Authoritative calculation: (20 + 4) * 2 = 48 subtotal + 15% VAT (7.20) = 55.20
      expect(orderJson.subtotal).toBe(48);
      expect(orderJson.vat_amount).toBe(7.2);
      expect(orderJson.total).toBe(55.2);

      // POS received the exact order instantly via SSE!
      const sseEv = await ssePromise;
      expect(sseEv.table).toBe('qr_pending_orders');
      expect(sseEv.eventType).toBe('INSERT');
      expect(sseEv.row.total).toBe(55.2);
      expect(sseEv.row.pager_number).toBe(orderJson.pager_number);

      // 6. Host syncs KDS ticket -> LAN kitchen tablet marks ready -> customer phone tracker sees ready
      const kdsId = 'kds-lan-1';
      await fetch(`${base}/api/local/host/sync-ops`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nuzum-Host-Token': srv.hostToken,
        },
        body: JSON.stringify({
          tenantId: 't-local-1',
          kdsTickets: [
            {
              id: kdsId,
              tenant_id: 't-local-1',
              branch_id: 'b-main',
              pager_number: orderJson.pager_number,
              table_number: '5',
              order_type: 'dine_in',
              status: 'preparing',
              items: [],
            },
          ],
        }),
      });

      const bumpRes = await fetch(`${base}/api/local/public/kds-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket_id: kdsId, action: 'ready' }),
      });
      expect(bumpRes.status).toBe(200);

      const statusRes = await fetch(`${base}/api/local/public/order-status/${orderJson.status_id}`);
      const statusJson = (await statusRes.json()) as { status: string };
      expect(statusJson.status).toBe('ready');

      // 7. License expiry locks local server & short table routes immediately
      licenseOk = false;
      const blockedRes = await fetch(`${base}/api/local/public/menu/alasalah`);
      expect(blockedRes.status).toBe(403);
      const blockedShort = await fetch(`${base}/t/5`, { redirect: 'manual' });
      expect(blockedShort.status).toBe(403);
    } finally {
      await srv.stop();
    }
  });

  it('omits :80 from URLs, formats ultra-short /t/:table QR links, and falls back smoothly if primary port is occupied', async () => {
    expect(formatHttpBaseUrl('192.168.1.50', 80)).toBe('http://192.168.1.50');
    expect(formatHttpBaseUrl('192.168.1.50', 8787)).toBe('http://192.168.1.50:8787');
    expect(buildShortLocalTableUrl('http://192.168.1.50/', '5')).toBe('http://192.168.1.50/t/5');
    expect(buildShortLocalTableUrl('http://192.168.1.50', 'سفري')).toBe(
      'http://192.168.1.50/t/takeaway'
    );

    // Occupy a primary port and verify createLocalLanServer falls back seamlessly to the next port
    const blocker = http.createServer((_req, res) => res.end('busy'));
    await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', () => resolve()));
    const occupiedPort = (blocker.address() as { port: number }).port;
    const fallbackPort = occupiedPort + 100 > 60000 ? occupiedPort - 50 : occupiedPort + 100;

    const srv = createLocalLanServer({
      preferredPorts: [occupiedPort, fallbackPort],
      memoryFiles: new Map(),
      getLicenseStatus: () => ({ ok: true, plan: 'pro', daysRemaining: 365 }),
    });
    try {
      const started = await srv.start();
      expect(started.port).not.toBe(occupiedPort);
      expect(started.port).toBeGreaterThanOrEqual(fallbackPort);
    } finally {
      await srv.stop();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('formats Wi-Fi QR payloads properly including special character escaping and open networks', () => {
    expect(
      buildWifiQrPayload({ ssid: 'Cafe;Al:Asalah', password: 'p@ss,word\\1', security: 'WPA' })
    ).toBe('WIFI:T:WPA;S:Cafe\\;Al\\:Asalah;P:p@ss\\,word\\\\1;;');
    expect(buildWifiQrPayload({ ssid: 'GuestFree', security: 'nopass' })).toBe(
      'WIFI:T:nopass;S:GuestFree;;'
    );
  });
});
