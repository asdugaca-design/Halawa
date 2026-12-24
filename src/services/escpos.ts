import { channelLabel, channelLabelEn } from './channels';
import { visibleModifiers } from './itemOptions';
import type { Order, Shift, ShiftSnapshot, TableTab, Tenant } from '../contracts/types';
import {
  encodeArabicEscPosLine,
  isIosOrIpadDevice,
  type EscPosArabicMode,
} from './arabicEscPos';
import { getTauriBridge, isTauriDesktop } from './tauriBridge';
import { getReceiptTitleAr, getReceiptTitleEn, getTaxQrVatNumber } from './saudiCompliance';
import {
  calculateTaxBreakdown,
  formatAmountNumber,
  generateZatcaTlvBase64,
  getCurrencyInfo,
  roundMoney,
} from './mathEngine';

export type EscPosDriver =
  | 'webusb'
  | 'webserial'
  | 'webbluetooth'
  | 'proxy'
  | 'ipad_airprint'
  | 'rawbt_url'
  | 'tauri_windows'
  | 'tauri_tcp';

export interface EscPosConfig {
  driver: EscPosDriver;
  paperWidth: 80 | 58;
  arabicMode?: EscPosArabicMode;
  codepageByte?: number;
  baudRate: number;
  proxyUrl: string;
  bridgeToken?: string;
  tauriPrinterName?: string;
  tauriPrinterIp?: string;
  tauriPrinterPort?: number;
  autoCut: boolean;
  drawerKick: boolean;
  autoPrint: boolean;
}

const ESCPOS_STORAGE_KEY = 'nuzum_escpos_config_v1';

const DEFAULT_ESCPOS_CONFIG: EscPosConfig = {
  driver: isTauriDesktop() ? 'tauri_windows' : isIosOrIpadDevice() ? 'ipad_airprint' : 'webusb',
  paperWidth: 80,
  arabicMode: 'raster',
  codepageByte: 22,
  baudRate: 9600,
  proxyUrl: 'http://127.0.0.1:9100/print',
  bridgeToken: '',
  tauriPrinterName: '',
  tauriPrinterIp: '192.168.1.100',
  tauriPrinterPort: 9100,
  autoCut: true,
  drawerKick: true,
  autoPrint: false,
};

interface UsbDeviceLike {
  opened: boolean;
  productName?: string;
  configuration: {
    interfaces: Array<{
      interfaceNumber: number;
      alternate: {
        endpoints: Array<{ direction: string; endpointNumber: number; type?: string }>;
      };
    }>;
  } | null;
  open(): Promise<void>;
  close?(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<unknown>;
}

interface SerialPortLike {
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close?(): Promise<void>;
}

interface BluetoothCharacteristicLike {
  properties?: { write?: boolean; writeWithoutResponse?: boolean };
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
}

interface BluetoothServiceLike {
  getCharacteristics(): Promise<BluetoothCharacteristicLike[]>;
}

interface BluetoothGattServerLike {
  connected: boolean;
  connect(): Promise<BluetoothGattServerLike>;
  disconnect?(): void;
  getPrimaryServices(): Promise<BluetoothServiceLike[]>;
}

interface BluetoothDeviceLike {
  name?: string;
  gatt?: BluetoothGattServerLike;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithPrinterApis {
  usb?: {
    requestDevice(options: { filters: unknown[] }): Promise<UsbDeviceLike>;
    addEventListener?: (type: string, listener: (e: { device?: UsbDeviceLike }) => void) => void;
  };
  serial?: {
    requestPort(): Promise<SerialPortLike>;
    addEventListener?: (type: string, listener: (e: { target?: SerialPortLike }) => void) => void;
  };
  bluetooth?: {
    requestDevice(options: {
      acceptAllDevices?: boolean;
      filters?: unknown[];
      optionalServices?: string[];
    }): Promise<BluetoothDeviceLike>;
  };
}

const THERMAL_BLE_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
];

const runtimeState: {
  usbDevice: UsbDeviceLike | null;
  usbEndpointOut: number;
  serialPort: SerialPortLike | null;
  serialBaudRate: number;
  bleDevice: BluetoothDeviceLike | null;
  bleCharacteristic: BluetoothCharacteristicLike | null;
  connectedLabel: string;
  disconnectBound: boolean;
} = {
  usbDevice: null,
  usbEndpointOut: 1,
  serialPort: null,
  serialBaudRate: 0,
  bleDevice: null,
  bleCharacteristic: null,
  connectedLabel: '',
  disconnectBound: false,
};

function formatLocalReceiptTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(0, 19).replace('T', ' ');
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

export const ESCPOS_NODE_BRIDGE_SCRIPT = `const http = require('http'), net = require('net');
const PRINTER_IP = process.env.PRINTER_IP || '192.168.1.100', PRINTER_PORT = Number(process.env.PRINTER_PORT || 9100);
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 9100);
// Set BRIDGE_HOST=0.0.0.0 when printing from an iPad over the same local Wi-Fi network
const BRIDGE_HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'https://halawa-51w.pages.dev';
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || '';
const MAX_BODY_BYTES = 262144;
http.createServer((req, res) => {
  const origin = req.headers.origin || '';
  const originAllowed = origin === ALLOWED_ORIGIN || /^https?:\\/\\/(localhost|127\\.0\\.0\\.1|192\\.168\\.\\d+\\.\\d+|10\\.\\d+\\.\\d+\\.\\d+)(:\\d+)?$/.test(origin);
  if (originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  // Reject disallowed origins, invalid bridge tokens, & non-JSON simple requests before opening a socket (blocks CSRF cash-drawer kicks)
  if (req.method !== 'POST' || !originAllowed || !String(req.headers['content-type'] || '').includes('application/json')) {
    res.statusCode = 403; return res.end('{"ok":false,"error":"Forbidden origin or content-type"}');
  }
  if (BRIDGE_TOKEN && String(req.headers['x-bridge-token'] || '') !== BRIDGE_TOKEN) {
    res.statusCode = 403; return res.end('{"ok":false,"error":"Invalid bridge token"}');
  }
  let body = '', bytesRead = 0;
  req.on('data', c => {
    bytesRead += c.length;
    if (bytesRead > MAX_BODY_BYTES) { res.statusCode = 413; res.end('{"ok":false,"error":"Payload too large"}'); req.destroy(); return; }
    body += c;
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    let buf;
    try {
      const parsed = JSON.parse(body || '{}');
      if (!parsed.rawBase64) throw new Error('Missing rawBase64');
      buf = Buffer.from(parsed.rawBase64, 'base64');
    } catch (err) {
      res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    const sock = net.connect(PRINTER_PORT, PRINTER_IP, () => { sock.write(buf); sock.end(); });
    sock.setTimeout(5000, () => sock.destroy(new Error('Printer timeout')));
    sock.on('error', e => { if (!res.writableEnded) { res.statusCode = 500; res.end(e.message); } });
    sock.on('close', () => { if (!res.writableEnded) res.end('{"ok":true}'); });
  });
}).listen(BRIDGE_PORT, BRIDGE_HOST, () => console.log('Halawa ESC/POS Bridge ready on ' + BRIDGE_HOST + ':' + BRIDGE_PORT));`;

export function getEscPosConfig(): EscPosConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_ESCPOS_CONFIG };
    const raw = localStorage.getItem(ESCPOS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ESCPOS_CONFIG };
    const parsed = JSON.parse(raw) as Partial<EscPosConfig>;
    const validDrivers: EscPosDriver[] = [
      'webusb',
      'webserial',
      'webbluetooth',
      'proxy',
      'ipad_airprint',
      'rawbt_url',
    ];
    const validArabicModes: EscPosArabicMode[] = ['raster', 'cp864', 'win1256', 'ascii'];
    return {
      driver: validDrivers.includes(parsed.driver as EscPosDriver)
        ? (parsed.driver as EscPosDriver)
        : DEFAULT_ESCPOS_CONFIG.driver,
      paperWidth: parsed.paperWidth === 58 ? 58 : 80,
      arabicMode: validArabicModes.includes(parsed.arabicMode as EscPosArabicMode)
        ? (parsed.arabicMode as EscPosArabicMode)
        : 'raster',
      codepageByte:
        typeof parsed.codepageByte === 'number' && parsed.codepageByte >= 0 && parsed.codepageByte <= 255
          ? parsed.codepageByte
          : 22,
      baudRate: Number(parsed.baudRate) || 9600,
      proxyUrl: typeof parsed.proxyUrl === 'string' && parsed.proxyUrl ? parsed.proxyUrl : DEFAULT_ESCPOS_CONFIG.proxyUrl,
      bridgeToken: typeof parsed.bridgeToken === 'string' ? parsed.bridgeToken : '',
      autoCut: parsed.autoCut ?? true,
      drawerKick: parsed.drawerKick ?? true,
      autoPrint: parsed.autoPrint ?? false,
    };
  } catch {
    return { ...DEFAULT_ESCPOS_CONFIG };
  }
}

export function saveEscPosConfig(cfg: EscPosConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ESCPOS_STORAGE_KEY, JSON.stringify(cfg));
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function getEscPosConnectedLabel(): string {
  return runtimeState.connectedLabel;
}

const utf8Encoder = new TextEncoder();

function encodeLine(text: string): number[] {
  return Array.from(utf8Encoder.encode(`${text}\n`));
}

function padPair(left: string, right: string, width: number): string {
  const gap = Math.max(1, width - left.length - right.length);
  return `${left}${' '.repeat(gap)}${right}`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function bytesToHexPreview(bytes: Uint8Array, maxBytes = 768): string {
  const slice = bytes.subarray(0, maxBytes);
  const parts: string[] = [];
  for (let i = 0; i < slice.length; i++) {
    parts.push(slice[i].toString(16).padStart(2, '0').toUpperCase());
  }
  const truncated = bytes.length > maxBytes ? `\n... (+${bytes.length - maxBytes} bytes)` : '';
  return `${parts.join(' ')}${truncated}`;
}

/**
 * Standard Epson GS ( k QR Code command builder (Model 2, ECC M).
 */
export function buildEscPosQrCommand(dataStr: string): Uint8Array {
  const dataBytes = Array.from(utf8Encoder.encode(dataStr));
  const storeLen = dataBytes.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;

  return new Uint8Array([
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00, // Select Model 2
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06, // Module size 6
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31, // Error correction M (49)
    0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, // Store QR data
    ...dataBytes,
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30, // Print QR
  ]);
}

export function buildEscPosDrawerKickBytes(): Uint8Array {
  // ESC p 0 25 250
  return new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa]);
}

/**
 * Standard Epson GS v 0 1-bit monochrome raster bitmap encoder (H-12).
 * Enables crisp native Arabic thermal printing on ANY ESC/POS printer regardless of firmware codepages.
 */
export function buildEscPosRasterBitmapBytes(imageData: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): Uint8Array {
  const width = Math.max(1, Math.floor(imageData.width));
  const height = Math.max(1, Math.floor(imageData.height));
  const bytesPerRow = Math.ceil(width / 8);
  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;
  const yL = height & 0xff;
  const yH = (height >> 8) & 0xff;
  const out = new Uint8Array(8 + bytesPerRow * height);
  // GS v 0 m=0 xL xH yL yH
  out[0] = 0x1d;
  out[1] = 0x76;
  out[2] = 0x30;
  out[3] = 0x00;
  out[4] = xL;
  out[5] = xH;
  out[6] = yL;
  out[7] = yH;

  let offset = 8;
  for (let y = 0; y < height; y += 1) {
    for (let xb = 0; xb < bytesPerRow; xb += 1) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const x = xb * 8 + bit;
        if (x >= width) continue;
        const idx = (y * width + x) * 4;
        const alpha = imageData.data[idx + 3] ?? 255;
        if (alpha < 64) continue;
        const luma =
          0.299 * (imageData.data[idx] ?? 255) +
          0.587 * (imageData.data[idx + 1] ?? 255) +
          0.114 * (imageData.data[idx + 2] ?? 255);
        if (luma < 160) {
          byteVal |= 1 << (7 - bit);
        }
      }
      out[offset++] = byteVal;
    }
  }
  return out;
}

/**
 * Renders an Arabic + English receipt onto an offscreen browser Canvas and encodes it as
 * ESC/POS `GS v 0` monochrome raster bytes (with native ZATCA QR + cut + drawer kick).
 * Falls back cleanly to `buildEscPosReceiptBytes` if Canvas 2D is unavailable.
 */
export function buildArabicReceiptRasterBytes(
  order: Order,
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  if (typeof document === 'undefined') {
    return buildEscPosReceiptBytes(order, tenant, cfg);
  }
  const canvasWidth = cfg.paperWidth === 58 ? 384 : 576;
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const lines: Array<{ text: string; bold?: boolean; size?: number; align?: 'center' | 'right' }> = [
    { text: tenant.name_ar || tenant.name_en, bold: true, size: 28, align: 'center' },
    ...(tenant.vat_number ? [{ text: `الرقم الضريبي: ${tenant.vat_number}`, size: 18, align: 'center' as const }] : []),
    { text: `فاتورة #${order.invoice_number}  •  ${formatLocalReceiptTimestamp(order.created_at)}`, size: 18, align: 'center' },
    { text: '────────────────────────────────', size: 16, align: 'center' },
    ...(order.items || []).map((item) => ({
      text: `${item.name_ar} ×${item.qty}  —  ${formatAmountNumber(item.unit_price * item.qty, tenant.currency_code)} ${tenant.currency_symbol}`,
      bold: true,
      size: 20,
      align: 'right' as const,
    })),
    { text: '────────────────────────────────', size: 16, align: 'center' },
    ...(order.discount_amount > 0
      ? [{ text: `الخصم: -${formatAmountNumber(order.discount_amount, tenant.currency_code)} ${tenant.currency_symbol}`, size: 19, align: 'right' as const }]
      : []),
    { text: `ضريبة القيمة المضافة: ${formatAmountNumber(order.vat_amount, tenant.currency_code)} ${tenant.currency_symbol}`, size: 19, align: 'right' },
    { text: `الإجمالي: ${formatAmountNumber(order.total, tenant.currency_code)} ${tenant.currency_symbol}`, bold: true, size: 24, align: 'right' },
    ...(tenant.footer_note ? [{ text: tenant.footer_note, size: 17, align: 'center' as const }] : []),
  ];

  const lineHeight = 34;
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = Math.max(120, lines.length * lineHeight + 28);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return buildEscPosReceiptBytes(order, tenant, cfg);
  }
  try {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.direction = 'rtl';
    let y = 30;
    for (const ln of lines) {
      ctx.font = `${ln.bold ? '800' : '600'} ${ln.size || 20}px Cairo, Tahoma, sans-serif`;
      if (ln.align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(ln.text, canvasWidth / 2, y, canvasWidth - 16);
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(ln.text, canvasWidth - 12, y, canvasWidth - 24);
      }
      y += lineHeight;
    }
    const raster = buildEscPosRasterBitmapBytes(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const qrVat = getTaxQrVatNumber(tenant);
    const qr = qrVat
      ? buildEscPosQrCommand(
          generateZatcaTlvBase64(
            tenant.name_ar,
            qrVat,
            order.created_at,
            order.total,
            order.vat_amount,
            dec
          )
        )
      : new Uint8Array(0);
    const tail: number[] = [0x0a, 0x0a, 0x0a];
    if (cfg.autoCut) tail.push(0x1d, 0x56, 0x42, 0x00);
    if (cfg.drawerKick && (order.payment_method === 'cash' || (order.payment_method === 'split' && order.cash_paid > 0))) {
      tail.push(...buildEscPosDrawerKickBytes());
    }
    const header = new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x01]);
    const out = new Uint8Array(header.length + raster.length + 1 + qr.length + tail.length);
    let pos = 0;
    out.set(header, pos); pos += header.length;
    out.set(raster, pos); pos += raster.length;
    out[pos++] = 0x0a;
    out.set(qr, pos); pos += qr.length;
    out.set(tail, pos);
    return out;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function buildEscPosReceiptBytes(
  order: Order,
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  const width = cfg.paperWidth === 58 ? 32 : 48;
  const divider = '-'.repeat(width);
  const bytes: number[] = [];

  // Initialize printer (ESC @) + Center align (ESC a 1)
  bytes.push(0x1b, 0x40, 0x1b, 0x61, 0x01);
  // Bold on + Double size
  bytes.push(0x1b, 0x45, 0x01, 0x1d, 0x21, 0x11);
  bytes.push(...encodeLine(tenant.name_en || tenant.name_ar));
  // Reset size + Bold off
  bytes.push(0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00);

  if (tenant.name_en && tenant.name_ar && tenant.name_ar !== tenant.name_en) {
    bytes.push(...encodeLine(tenant.name_ar));
  }
  if (tenant.vat_number) {
    bytes.push(...encodeLine(`VAT: ${tenant.vat_number}`));
  }
  if (tenant.phone) {
    bytes.push(...encodeLine(`Tel: ${tenant.phone}`));
  }
  bytes.push(...encodeLine(divider));

  // Left align (ESC a 0) for details
  bytes.push(0x1b, 0x61, 0x00);
  bytes.push(...encodeLine(padPair('Invoice:', order.invoice_number, width)));
  if (order.pager_number) {
    bytes.push(...encodeLine(padPair('Pager:', order.pager_number, width)));
  }
  bytes.push(
    ...encodeLine(
      padPair(
        'Type:',
        channelLabelEn(order) || (order.order_type === 'dine_in' ? `Table ${order.table_number || '1'}` : 'Takeaway'),
        width
      )
    )
  );
  bytes.push(...encodeLine(padPair('Date:', formatLocalReceiptTimestamp(order.created_at), width)));
  bytes.push(...encodeLine(divider));

  for (const item of order.items || []) {
    const label = `${item.qty}x ${item.name_en || item.name_ar}`;
    const lineAmt = formatAmountNumber(item.unit_price * item.qty, tenant.currency_code);
    bytes.push(
      ...encodeLine(padPair(label.slice(0, Math.max(8, width - lineAmt.length - 1)), lineAmt, width))
    );
    for (const mod of visibleModifiers(item.modifiers)) {
      bytes.push(...encodeLine(`  + ${mod.name_en || mod.name_ar}`));
    }
    for (const rem of item.removals || []) {
      const remLabel = (rem.name_en || rem.name_ar || '').trim();
      const hasPrefix = /^(no\s+|without\s+|بدون\s+)/i.test(remLabel);
      bytes.push(...encodeLine(hasPrefix ? `  - ${remLabel}` : `  - No ${remLabel}`));
    }
    if (item.item_note) {
      bytes.push(...encodeLine(`  * ${item.item_note}`));
    }
  }

  bytes.push(...encodeLine(divider));
  bytes.push(
    ...encodeLine(
      padPair('Subtotal:', formatAmountNumber(order.subtotal, tenant.currency_code), width)
    )
  );
  if (order.discount_amount > 0) {
    bytes.push(
      ...encodeLine(
        padPair('Discount:', `-${formatAmountNumber(order.discount_amount, tenant.currency_code)}`, width)
      )
    );
  }
  const effectiveVatRate =
    (order.vat_mode ?? tenant.vat_mode) === 'none' || (Number(order.vat_amount) || 0) <= 0
      ? 0
      : tenant.vat_rate;
  bytes.push(
    ...encodeLine(
      padPair(
        `VAT (${effectiveVatRate}%):`,
        formatAmountNumber(order.vat_amount, tenant.currency_code),
        width
      )
    )
  );
  bytes.push(0x1b, 0x45, 0x01); // Bold total
  bytes.push(
    ...encodeLine(
      padPair(
        `TOTAL (${tenant.currency_code}):`,
        formatAmountNumber(order.total, tenant.currency_code),
        width
      )
    )
  );
  bytes.push(0x1b, 0x45, 0x00);

  if (order.payment_method === 'credit') {
    const downPaid = roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), getCurrencyInfo(tenant.currency_code).decimals);
    const creditDue =
      typeof order.credit_amount === 'number'
        ? order.credit_amount
        : Math.max(0, roundMoney(order.total - downPaid, getCurrencyInfo(tenant.currency_code).decimals));
    if (downPaid > 0) {
      bytes.push(
        ...encodeLine(
          padPair('Down Payment:', formatAmountNumber(downPaid, tenant.currency_code), width)
        )
      );
    }
    bytes.push(
      ...encodeLine(
        padPair('Credit Due:', formatAmountNumber(creditDue, tenant.currency_code), width)
      )
    );
    if (order.due_date) {
      bytes.push(...encodeLine(padPair('Due Date:', order.due_date, width)));
    }
  } else if (order.payment_method === 'split') {
    bytes.push(
      ...encodeLine(
        padPair('Cash Part:', formatAmountNumber(order.cash_paid, tenant.currency_code), width)
      )
    );
    bytes.push(
      ...encodeLine(
        padPair('Card Part:', formatAmountNumber(order.card_paid, tenant.currency_code), width)
      )
    );
  } else if (order.payment_method === 'cash' && order.cash_received > 0) {
    bytes.push(
      ...encodeLine(
        padPair('Cash Paid:', formatAmountNumber(order.cash_received, tenant.currency_code), width)
      )
    );
    bytes.push(
      ...encodeLine(
        padPair('Change:', formatAmountNumber(order.cash_change, tenant.currency_code), width)
      )
    );
  }

  bytes.push(...encodeLine(divider));

  // Center align + ZATCA TLV QR (preserve currency decimal precision e.g. 3 decimals for KWD/BHD/OMR/JOD)
  bytes.push(0x1b, 0x61, 0x01);
  const tlvDecimals = Math.max(2, getCurrencyInfo(tenant.currency_code).decimals);
  const qrVat = getTaxQrVatNumber(tenant);
  if (qrVat) {
    const tlvBase64 = generateZatcaTlvBase64(
      tenant.name_ar || tenant.name_en || 'Halawa POS',
      qrVat,
      order.created_at,
      order.total,
      order.vat_amount,
      tlvDecimals
    );
    bytes.push(...Array.from(buildEscPosQrCommand(tlvBase64)));
  }
  bytes.push(...encodeLine(getReceiptTitleEn(tenant)));
  if (tenant.footer_note) {
    bytes.push(...encodeLine(tenant.footer_note));
  }
  bytes.push(...encodeLine('\n\n'));

  if (cfg.autoCut) {
    // GS V 66 0 (partial cut)
    bytes.push(0x1d, 0x56, 0x42, 0x00);
  }
  const shouldKickDrawer =
    cfg.drawerKick &&
    (order.payment_method === 'cash' ||
      ((order.payment_method === 'split' || order.payment_method === 'credit') &&
        (Number(order.cash_paid) || 0) > 0));
  if (shouldKickDrawer) {
    bytes.push(...Array.from(buildEscPosDrawerKickBytes()));
  }

  return new Uint8Array(bytes);
}

/**
 * Builds an ESC/POS thermal Provisional Check (Pre-Check) for an Open Table Tab.
 * Explicitly marks the slip as NOT A TAX INVOICE, omits ZATCA QR, and NEVER kicks the cash drawer.
 */
export function buildEscPosPreCheckBytes(
  tab: TableTab,
  tenant: Tenant,
  totals: {
    rawSubtotal: number;
    totalDiscount: number;
    vatAmount: number;
    grandTotal: number;
  },
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  const width = cfg.paperWidth === 58 ? 32 : 48;
  const divider = '-'.repeat(width);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const bytes: number[] = [];

  // ESC @ + Center align
  bytes.push(0x1b, 0x40, 0x1b, 0x61, 0x01);
  bytes.push(0x1b, 0x45, 0x01, 0x1d, 0x21, 0x11);
  bytes.push(...encodeLine(tenant.name_en || tenant.name_ar));
  bytes.push(0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00);

  bytes.push(...encodeLine(divider));
  bytes.push(0x1b, 0x45, 0x01);
  bytes.push(...encodeLine('PROVISIONAL CHECK'));
  bytes.push(...encodeLine('NOT A TAX INVOICE'));
  bytes.push(0x1b, 0x45, 0x00);
  bytes.push(...encodeLine(divider));

  // Left align details
  bytes.push(0x1b, 0x61, 0x00);
  bytes.push(...encodeLine(padPair('Table:', `#${tab.table_number || '1'}`, width)));
  if (tab.guests_count > 1) {
    bytes.push(...encodeLine(padPair('Guests:', String(tab.guests_count), width)));
  }
  if (tab.rounds_count > 0) {
    bytes.push(...encodeLine(padPair('Kitchen Rounds:', String(tab.rounds_count), width)));
  }
  bytes.push(...encodeLine(padPair('Opened:', formatLocalReceiptTimestamp(tab.opened_at), width)));
  bytes.push(...encodeLine(padPair('Printed:', formatLocalReceiptTimestamp(new Date().toISOString()), width)));
  bytes.push(...encodeLine(divider));

  for (const item of tab.items || []) {
    const label = `${item.qty}x ${item.name_en || item.name_ar}`;
    const lineAmt = formatAmountNumber(roundMoney(item.unit_price * item.qty, dec), tenant.currency_code);
    bytes.push(
      ...encodeLine(padPair(label.slice(0, Math.max(8, width - lineAmt.length - 1)), lineAmt, width))
    );
    for (const mod of visibleModifiers(item.modifiers)) {
      bytes.push(...encodeLine(`  + ${mod.name_en || mod.name_ar}`));
    }
    for (const rem of item.removals || []) {
      const remLabel = (rem.name_en || rem.name_ar || '').trim();
      const hasPrefix = /^(no\s+|without\s+|بدون\s+)/i.test(remLabel);
      bytes.push(...encodeLine(hasPrefix ? `  - ${remLabel}` : `  - No ${remLabel}`));
    }
    if (item.item_note) {
      bytes.push(...encodeLine(`  * ${item.item_note}`));
    }
  }

  bytes.push(...encodeLine(divider));
  bytes.push(
    ...encodeLine(padPair('Subtotal:', formatAmountNumber(totals.rawSubtotal, tenant.currency_code), width))
  );
  if (totals.totalDiscount > 0) {
    bytes.push(
      ...encodeLine(
        padPair('Discount:', `-${formatAmountNumber(totals.totalDiscount, tenant.currency_code)}`, width)
      )
    );
  }
  const effectiveVatRate =
    tenant.vat_mode === 'none' || (Number(totals.vatAmount) || 0) <= 0 ? 0 : tenant.vat_rate;
  bytes.push(
    ...encodeLine(
      padPair(`VAT (${effectiveVatRate}%):`, formatAmountNumber(totals.vatAmount, tenant.currency_code), width)
    )
  );
  bytes.push(0x1b, 0x45, 0x01);
  bytes.push(
    ...encodeLine(
      padPair(
        `AMOUNT DUE (${tenant.currency_code}):`,
        formatAmountNumber(totals.grandTotal, tenant.currency_code),
        width
      )
    )
  );
  bytes.push(0x1b, 0x45, 0x00);

  if (tab.guests_count > 1 && totals.grandTotal > 0) {
    const perGuest = roundMoney(totals.grandTotal / tab.guests_count, dec);
    bytes.push(
      ...encodeLine(
        padPair(
          `Est. / Guest (x${tab.guests_count}):`,
          formatAmountNumber(perGuest, tenant.currency_code),
          width
        )
      )
    );
  }

  bytes.push(...encodeLine(divider));
  bytes.push(0x1b, 0x61, 0x01);
  bytes.push(...encodeLine('Please pay at cashier for Tax Invoice'));
  bytes.push(...encodeLine('\n\n'));

  if (cfg.autoCut) {
    bytes.push(0x1d, 0x56, 0x42, 0x00);
  }

  return new Uint8Array(bytes);
}

/**
 * Renders an Arabic Provisional Check (Pre-Check) onto an offscreen browser Canvas and encodes
 * it as ESC/POS `GS v 0` monochrome raster bytes so Arabic item names print crisply on any
 * thermal printer (with NO ZATCA QR and NO cash drawer kick).
 * Falls back cleanly to `buildEscPosPreCheckBytes` if Canvas 2D is unavailable.
 */
export function buildArabicPreCheckRasterBytes(
  tab: TableTab,
  tenant: Tenant,
  totals: {
    rawSubtotal: number;
    totalDiscount: number;
    vatAmount: number;
    grandTotal: number;
  },
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  if (typeof document === 'undefined') {
    return buildEscPosPreCheckBytes(tab, tenant, totals, cfg);
  }
  const canvasWidth = cfg.paperWidth === 58 ? 384 : 576;
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const lines: Array<{ text: string; bold?: boolean; size?: number; align?: 'center' | 'right' }> = [
    { text: tenant.name_ar || tenant.name_en, bold: true, size: 28, align: 'center' },
    { text: 'كشف حساب مبدئي — ليست فاتورة ضريبية', bold: true, size: 19, align: 'center' },
    {
      text: `طاولة ${tab.table_number || '1'}${tab.rounds_count > 0 ? ` • جولة ${tab.rounds_count}` : ''}${tab.guests_count > 1 ? ` • ${tab.guests_count} ضيوف` : ''}`,
      bold: true,
      size: 20,
      align: 'center',
    },
    { text: formatLocalReceiptTimestamp(new Date().toISOString()), size: 16, align: 'center' },
    { text: '────────────────────────────────', size: 16, align: 'center' },
    ...(tab.items || []).map((item) => ({
      text: `${item.name_ar} ×${item.qty}  —  ${formatAmountNumber(roundMoney(item.unit_price * item.qty, dec), tenant.currency_code)} ${tenant.currency_symbol}`,
      bold: true,
      size: 20,
      align: 'right' as const,
    })),
    { text: '────────────────────────────────', size: 16, align: 'center' },
    {
      text: `المجموع الفرعي: ${formatAmountNumber(totals.rawSubtotal, tenant.currency_code)} ${tenant.currency_symbol}`,
      size: 19,
      align: 'right',
    },
    ...(totals.totalDiscount > 0
      ? [
          {
            text: `الخصم: -${formatAmountNumber(totals.totalDiscount, tenant.currency_code)} ${tenant.currency_symbol}`,
            size: 19,
            align: 'right' as const,
          },
        ]
      : []),
    {
      text: `الضريبة: ${formatAmountNumber(totals.vatAmount, tenant.currency_code)} ${tenant.currency_symbol}`,
      size: 19,
      align: 'right',
    },
    {
      text: `المستحق للدفع: ${formatAmountNumber(totals.grandTotal, tenant.currency_code)} ${tenant.currency_symbol}`,
      bold: true,
      size: 24,
      align: 'right',
    },
    ...(tab.guests_count > 1 && totals.grandTotal > 0
      ? [
          {
            text: `حصة الفرد (÷ ${tab.guests_count}): ${formatAmountNumber(roundMoney(totals.grandTotal / tab.guests_count, dec), tenant.currency_code)} ${tenant.currency_symbol}`,
            size: 18,
            align: 'right' as const,
          },
        ]
      : []),
    { text: 'يرجى السداد لدى الكاشير لإصدار الفاتورة الضريبية', size: 16, align: 'center' },
  ];

  const lineHeight = 34;
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = Math.max(120, lines.length * lineHeight + 28);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return buildEscPosPreCheckBytes(tab, tenant, totals, cfg);
  }
  try {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.direction = 'rtl';
    let y = 30;
    for (const ln of lines) {
      ctx.font = `${ln.bold ? '800' : '600'} ${ln.size || 20}px Cairo, Tahoma, sans-serif`;
      if (ln.align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(ln.text, canvasWidth / 2, y, canvasWidth - 16);
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(ln.text, canvasWidth - 12, y, canvasWidth - 24);
      }
      y += lineHeight;
    }
    const raster = buildEscPosRasterBitmapBytes(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const tail: number[] = [0x0a, 0x0a, 0x0a];
    if (cfg.autoCut) tail.push(0x1d, 0x56, 0x42, 0x00);
    const header = new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x01]);
    const out = new Uint8Array(header.length + raster.length + tail.length);
    out.set(header, 0);
    out.set(raster, header.length);
    out.set(tail, header.length + raster.length);
    return out;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Native Arabic ESC/POS receipt builder using contextual letter shaping + Bidi reordering
 * and thermal codepage selection (`ESC t <codepageByte>` for CP864 or Windows-1256).
 * Faster & much smaller payload than raster bitmaps (ideal for Bluetooth BLE thermal printers).
 */
export function buildArabicTextEscPosReceiptBytes(
  order: Order,
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  const mode: 'cp864' | 'win1256' = cfg.arabicMode === 'win1256' ? 'win1256' : 'cp864';
  const width = cfg.paperWidth === 58 ? 32 : 44;
  const divider = '-'.repeat(width);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const bytes: number[] = [];
  const pushAr = (line: string) => bytes.push(...encodeArabicEscPosLine(line, mode));

  // ESC @ (init) + ESC t <codepage> + Center align
  bytes.push(0x1b, 0x40, 0x1b, 0x74, (cfg.codepageByte ?? 22) & 0xff, 0x1b, 0x61, 0x01);
  // Bold + double-height title
  bytes.push(0x1b, 0x45, 0x01, 0x1d, 0x21, 0x01);
  pushAr(tenant.name_ar || tenant.name_en || 'حلويات POS');
  bytes.push(0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00);

  if (tenant.vat_number) pushAr(`الرقم الضريبي: ${tenant.vat_number}`);
  if (tenant.phone) pushAr(`هاتف: ${tenant.phone}`);
  pushAr(`${getReceiptTitleAr(tenant)} #${order.invoice_number}`);
  pushAr(divider);

  // Right align (ESC a 2) for Arabic line items
  bytes.push(0x1b, 0x61, 0x02);
  pushAr(`التاريخ: ${formatLocalReceiptTimestamp(order.created_at)}`);
  pushAr(
    channelLabel(order)
      ? `الطلب: ${channelLabel(order)}`
      : order.order_type === 'dine_in'
      ? `الطلب: محلي طاولة ${order.table_number || '1'}`
      : 'الطلب: استلام مباشر / سفري'
  );
  if (order.customer_name) pushAr(`العميل: ${order.customer_name}`);
  pushAr(divider);

  for (const item of order.items || []) {
    const qtyLabel = Number.isInteger(item.qty) ? `${item.qty}x` : `${Number(item.qty.toFixed(3))}kg`;
    const amt = formatAmountNumber(roundMoney(item.unit_price * item.qty, dec), tenant.currency_code);
    pushAr(`${item.name_ar} (${qtyLabel}) - ${amt}`);
    for (const mod of visibleModifiers(item.modifiers)) {
      pushAr(`+ ${mod.name_ar}`);
    }
    for (const rem of item.removals || []) {
      pushAr(`- ${rem.name_ar}`);
    }
  }

  pushAr(divider);
  pushAr(`المجموع الفرعي: ${formatAmountNumber(order.subtotal, tenant.currency_code)}`);
  if (order.discount_amount > 0) {
    pushAr(`الخصم: -${formatAmountNumber(order.discount_amount, tenant.currency_code)}`);
  }
  pushAr(`الضريبة: ${formatAmountNumber(order.vat_amount, tenant.currency_code)}`);
  bytes.push(0x1b, 0x45, 0x01);
  pushAr(`الإجمالي (${tenant.currency_code}): ${formatAmountNumber(order.total, tenant.currency_code)}`);
  bytes.push(0x1b, 0x45, 0x00);

  if (order.payment_method === 'credit') {
    const downPaid = roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), dec);
    const creditDue =
      typeof order.credit_amount === 'number'
        ? order.credit_amount
        : Math.max(0, roundMoney(order.total - downPaid, dec));
    if (downPaid > 0) {
      pushAr(`دفعة مقدمة: ${formatAmountNumber(downPaid, tenant.currency_code)}`);
    }
    pushAr(`المتبقي آجل: ${formatAmountNumber(creditDue, tenant.currency_code)}`);
    if (order.due_date) pushAr(`الاستحقاق: ${order.due_date}`);
  }

  pushAr(divider);
  // Center + ZATCA QR
  bytes.push(0x1b, 0x61, 0x01);
  const tlvDecimals = Math.max(2, dec);
  const qrVat = getTaxQrVatNumber(tenant);
  if (qrVat) {
    const tlvBase64 = generateZatcaTlvBase64(
      tenant.name_ar || tenant.name_en || 'Halawa POS',
      qrVat,
      order.created_at,
      order.total,
      order.vat_amount,
      tlvDecimals
    );
    bytes.push(...Array.from(buildEscPosQrCommand(tlvBase64)));
  }
  if (tenant.footer_note) pushAr(tenant.footer_note);
  bytes.push(0x0a, 0x0a, 0x0a);

  if (cfg.autoCut) {
    bytes.push(0x1d, 0x56, 0x42, 0x00);
  }
  const shouldKickDrawer =
    cfg.drawerKick &&
    (order.payment_method === 'cash' ||
      ((order.payment_method === 'split' || order.payment_method === 'credit') &&
        (Number(order.cash_paid) || 0) > 0));
  if (shouldKickDrawer) {
    bytes.push(...Array.from(buildEscPosDrawerKickBytes()));
  }

  return new Uint8Array(bytes);
}

/**
 * Unified smart receipt byte builder that honors the user's configured `arabicMode`:
 * - `'raster'` -> High-resolution Arabic Canvas monochrome raster (`GS v 0`)
 * - `'cp864'` / `'win1256'` -> Fast native shaped Arabic text (`ESC t` codepage)
 * - `'ascii'` -> Standard Latin/UTF-8 ESC/POS fallback
 */
export function buildSmartEscPosReceiptBytes(
  order: Order,
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  if (cfg.arabicMode === 'raster') {
    return buildArabicReceiptRasterBytes(order, tenant, cfg);
  }
  if (cfg.arabicMode === 'cp864' || cfg.arabicMode === 'win1256') {
    return buildArabicTextEscPosReceiptBytes(order, tenant, cfg);
  }
  return buildEscPosReceiptBytes(order, tenant, cfg);
}

export function buildEscPosTestSlipBytes(
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  const nowIso = new Date().toISOString();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const tax = calculateTaxBreakdown(15, tenant.vat_mode, tenant.vat_rate, dec);
  const sampleOrder: Order = {
    id: 'test-slip',
    client_event_id: 'test-slip',
    tenant_id: tenant.id,
    branch_id: 'main',
    shift_id: 'test-shift',
    invoice_number: 'TEST-1001',
    pager_number: '#01',
    source: 'POS',
    order_type: 'takeaway',
    table_number: '',
    customer_name: 'اختبار الطابعة',
    customer_phone: '',
    notes: 'ESC/POS Hardware Check',
    items: [
      {
        cart_key: 'test',
        product_id: 'test',
        name_ar: 'لاتيه اختبار',
        name_en: 'Test Espresso Latte',
        emoji: '☕',
        unit_price: 15,
        unit_cost: 5,
        qty: 1,
        modifiers: [],
        removals: [],
        item_note: '',
      },
    ],
    subtotal: tax.baseAmount,
    discount_amount: 0,
    coupon_code: null,
    loyalty_points_redeemed: 0,
    vat_amount: tax.vatAmount,
    total: tax.grandTotal,
    total_cost: 5,
    payment_method: 'card',
    cash_paid: 0,
    card_paid: tax.grandTotal,
    cash_received: 0,
    cash_change: 0,
    cashier_staff_id: 'system',
    cashier_name: 'System',
    vat_mode: tenant.vat_mode,
    zatca_icv: 1,
    zatca_uuid: '00000000-0000-4000-8000-000000000001',
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'reported',
    zatca_xml: null,
    created_at: nowIso,
  };
  return buildSmartEscPosReceiptBytes(sampleOrder, tenant, cfg);
}

export function buildEscPosZReportBytes(
  shift: Shift,
  metrics: ShiftSnapshot,
  tenant: Tenant,
  cfg: EscPosConfig = getEscPosConfig()
): Uint8Array {
  const width = cfg.paperWidth === 58 ? 32 : 48;
  const divider = '-'.repeat(width);
  const code = tenant.currency_code;
  const bytes: number[] = [];

  bytes.push(0x1b, 0x40, 0x1b, 0x61, 0x01);
  bytes.push(0x1b, 0x45, 0x01, 0x1d, 0x21, 0x11);
  bytes.push(...encodeLine(tenant.name_en || tenant.name_ar));
  bytes.push(0x1d, 0x21, 0x00);
  bytes.push(...encodeLine('Z-REPORT (SHIFT SUMMARY)'));
  bytes.push(0x1b, 0x45, 0x00);
  bytes.push(...encodeLine(divider));

  bytes.push(0x1b, 0x61, 0x00);
  bytes.push(...encodeLine(padPair('Shift:', shift.shift_number, width)));
  bytes.push(...encodeLine(padPair('Status:', shift.status.toUpperCase(), width)));
  bytes.push(...encodeLine(padPair('Opened:', formatLocalReceiptTimestamp(shift.opened_at), width)));
  if (shift.closed_at) {
    bytes.push(...encodeLine(padPair('Closed:', formatLocalReceiptTimestamp(shift.closed_at), width)));
  }
  bytes.push(...encodeLine(divider));
  bytes.push(...encodeLine(padPair('Orders Count:', String(metrics.orders_count), width)));
  bytes.push(...encodeLine(padPair('Opening Cash:', formatAmountNumber(metrics.opening_cash, code), width)));
  bytes.push(...encodeLine(padPair('Cash Sales:', formatAmountNumber(metrics.cash_sales, code), width)));
  bytes.push(...encodeLine(padPair('Card Sales:', formatAmountNumber(metrics.card_sales, code), width)));
  if ((metrics.app_sales || 0) > 0) {
    bytes.push(...encodeLine(padPair('  via Apps:', formatAmountNumber(metrics.app_sales || 0, code), width)));
  }
  if ((metrics.credit_sales || 0) > 0) {
    bytes.push(...encodeLine(padPair('Credit Sales:', formatAmountNumber(metrics.credit_sales || 0, code), width)));
  }
  if ((metrics.credit_cash_collections || 0) > 0) {
    bytes.push(...encodeLine(padPair('Credit Cash In:', formatAmountNumber(metrics.credit_cash_collections || 0, code), width)));
  }
  bytes.push(...encodeLine(padPair('Cash In/Out:', `+${formatAmountNumber(metrics.total_cash_in, code)}/-${formatAmountNumber(metrics.total_cash_out, code)}`, width)));
  bytes.push(...encodeLine(padPair('Refunds:', `-${formatAmountNumber(metrics.cash_refunds + metrics.card_refunds + (metrics.credit_refunds || 0), code)}`, width)));
  bytes.push(...encodeLine(padPair('VAT Collected:', formatAmountNumber(metrics.total_vat_collected, code), width)));
  bytes.push(0x1b, 0x45, 0x01);
  bytes.push(...encodeLine(padPair(`Expected Cash (${code}):`, formatAmountNumber(metrics.expected_cash, code), width)));
  if (shift.actual_cash !== null) {
    bytes.push(...encodeLine(padPair(`Actual Cash (${code}):`, formatAmountNumber(shift.actual_cash, code), width)));
    bytes.push(...encodeLine(padPair('Variance:', formatAmountNumber(shift.variance || 0, code), width)));
  }
  bytes.push(0x1b, 0x45, 0x00);
  bytes.push(...encodeLine(divider));
  bytes.push(...encodeLine('\n\n'));

  if (cfg.autoCut) {
    bytes.push(0x1d, 0x56, 0x42, 0x00);
  }
  return new Uint8Array(bytes);
}

export async function connectEscPosPrinter(
  cfg: EscPosConfig = getEscPosConfig()
): Promise<{ ok: boolean; label?: string; error?: string }> {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as NavigatorWithPrinterApis;

  if (!runtimeState.disconnectBound) {
    runtimeState.disconnectBound = true;
    nav.usb?.addEventListener?.('disconnect', (ev) => {
      if (runtimeState.usbDevice && ev.device === runtimeState.usbDevice) {
        runtimeState.usbDevice = null;
        runtimeState.connectedLabel = '';
      }
    });
    nav.serial?.addEventListener?.('disconnect', (ev) => {
      if (runtimeState.serialPort && ev.target === runtimeState.serialPort) {
        runtimeState.serialPort = null;
        runtimeState.connectedLabel = '';
      }
    });
  }

  if (cfg.driver === 'tauri_windows') {
    if (!isTauriDesktop()) {
      return {
        ok: false,
        error: 'قناة Windows WinSpool الصامتة تعمل داخل تطبيق سطح المكتب (Halawa POS Tauri).',
      };
    }
    const label = `Tauri USB (${cfg.tauriPrinterName || 'الافتراضية'})`;
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  }

  if (cfg.driver === 'tauri_tcp') {
    if (!isTauriDesktop()) {
      return {
        ok: false,
        error: 'قناة TCP 9100 الأصلية تعمل داخل تطبيق سطح المكتب (Halawa POS Tauri).',
      };
    }
    const label = `Tauri TCP (${cfg.tauriPrinterIp || '192.168.1.100'}:${cfg.tauriPrinterPort || 9100})`;
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  }

  if (cfg.driver === 'ipad_airprint') {
    const label = 'iPad / AirPrint جاهز';
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  }

  if (cfg.driver === 'rawbt_url') {
    const label = 'RawBT Bridge جاهز';
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  }

  if (cfg.driver === 'proxy') {
    const label = `TCP Proxy ${cfg.proxyUrl}`;
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  }

  if (cfg.driver === 'webbluetooth') {
    if (!nav.bluetooth) {
      return {
        ok: false,
        error: isIosOrIpadDevice()
          ? 'Safari على الآيباد لا يدعم Web Bluetooth مباشرة — استخدم «وضع iPad AirPrint» أو «وكيل الشبكة LAN».'
          : 'المتصفح لا يدعم Web Bluetooth (استخدم Chrome أو Edge عبر HTTPS).',
      };
    }
    try {
      const device = await nav.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: THERMAL_BLE_SERVICE_UUIDS,
      });
      if (!device.gatt) {
        return { ok: false, error: 'الجهاز المختار لا يدعم قناة GATT للطباعة الحرارية.' };
      }
      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();
      let writableChar: BluetoothCharacteristicLike | null = null;
      for (const svc of services) {
        const chars = await svc.getCharacteristics();
        for (const ch of chars) {
          if (ch.properties?.writeWithoutResponse || ch.properties?.write) {
            writableChar = ch;
            break;
          }
        }
        if (writableChar) break;
      }
      if (!writableChar) {
        server.disconnect?.();
        return { ok: false, error: 'لم يتم العثور على قناة كتابة ESC/POS في طابعة البلوتوث المختارة.' };
      }
      device.addEventListener?.('gattserverdisconnected', () => {
        if (runtimeState.bleDevice === device) {
          runtimeState.bleDevice = null;
          runtimeState.bleCharacteristic = null;
          runtimeState.connectedLabel = '';
        }
      });
      runtimeState.bleDevice = device;
      runtimeState.bleCharacteristic = writableChar;
      const label = `BLE: ${device.name || 'Thermal Printer'}`;
      runtimeState.connectedLabel = label;
      return { ok: true, label };
    } catch {
      return { ok: false, error: 'تم إلغاء ربط طابعة البلوتوث أو تعذر الاتصال بها.' };
    }
  }

  if (cfg.driver === 'webusb') {
    if (!nav.usb) {
      return {
        ok: false,
        error: 'المتصفح لا يدعم WebUSB (استخدم Chrome أو Edge عبر HTTPS/localhost).',
      };
    }
    let newlyOpened: UsbDeviceLike | null = null;
    try {
      const device = await nav.usb.requestDevice({ filters: [] });
      if (runtimeState.usbDevice && runtimeState.usbDevice !== device && runtimeState.usbDevice.opened) {
        try {
          await runtimeState.usbDevice.close?.();
        } catch {
          // Ignore prior close error
        }
        runtimeState.usbDevice = null;
        runtimeState.connectedLabel = '';
      }
      if (!device.opened) {
        await device.open();
        newlyOpened = device;
      }
      if (device.configuration === null) {
        await device.selectConfiguration(1);
      }
      const interfaces = device.configuration?.interfaces || [];
      const outIface =
        interfaces.find((inf) =>
          inf.alternate.endpoints.some(
            (ep) => ep.direction === 'out' && (!ep.type || ep.type === 'bulk')
          )
        ) || interfaces[0];
      if (outIface) {
        await device.claimInterface(outIface.interfaceNumber);
        const epOut =
          outIface.alternate.endpoints.find(
            (ep) => ep.direction === 'out' && (!ep.type || ep.type === 'bulk')
          ) || outIface.alternate.endpoints.find((ep) => ep.direction === 'out');
        runtimeState.usbEndpointOut = epOut ? epOut.endpointNumber : 1;
      }
      runtimeState.usbDevice = device;
      const label = device.productName || 'USB Thermal Printer';
      runtimeState.connectedLabel = label;
      return { ok: true, label };
    } catch {
      if (newlyOpened?.opened) {
        try {
          await newlyOpened.close?.();
        } catch {
          // Ignore cleanup error
        }
      }
      return { ok: false, error: 'تم إلغاء ربط WebUSB أو تعذر الوصول للطابعة.' };
    }
  }

  if (!nav.serial) {
    return {
      ok: false,
      error: 'المتصفح لا يدعم WebSerial (استخدم Chrome أو Edge عبر HTTPS/localhost).',
    };
  }
  try {
    const port = await nav.serial.requestPort();
    const targetBaud = cfg.baudRate || 9600;
    if (runtimeState.serialPort && runtimeState.serialPort !== port) {
      try {
        await runtimeState.serialPort.close?.();
      } catch {
        // Ignore prior close error
      }
      runtimeState.serialPort = null;
      runtimeState.serialBaudRate = 0;
      runtimeState.connectedLabel = '';
    }
    if (port.writable) {
      if (runtimeState.serialPort === port && runtimeState.serialBaudRate === targetBaud) {
        const label = `Serial (${targetBaud})`;
        runtimeState.connectedLabel = label;
        return { ok: true, label };
      }
      try {
        await port.close?.();
      } catch {
        // Ignore close error before reopening with updated baud rate
      }
    }
    await port.open({ baudRate: targetBaud });
    runtimeState.serialPort = port;
    runtimeState.serialBaudRate = targetBaud;
    const label = `Serial (${targetBaud})`;
    runtimeState.connectedLabel = label;
    return { ok: true, label };
  } catch {
    return { ok: false, error: 'تم إلغاء اختيار المنفذ أو المنفذ مستخدم من تطبيق آخر.' };
  }
}

export async function sendRawEscPosBytes(
  bytes: Uint8Array,
  cfg: EscPosConfig = getEscPosConfig()
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (cfg.driver === 'tauri_windows') {
      if (!isTauriDesktop()) {
        return {
          ok: false,
          error: 'الطباعة الصامتة لـ Windows WinSpool متاحة داخل تطبيق سطح المكتب (Tauri).',
        };
      }
      await getTauriBridge().printRawWindowsPrinter(cfg.tauriPrinterName || '', bytes);
      return { ok: true };
    }

    if (cfg.driver === 'tauri_tcp') {
      if (!isTauriDesktop()) {
        return {
          ok: false,
          error: 'الطباعة المباشرة TCP 9100 بدون وكيل متاحة داخل تطبيق سطح المكتب (Tauri).',
        };
      }
      await getTauriBridge().printRawTcp(
        cfg.tauriPrinterIp || '192.168.1.100',
        cfg.tauriPrinterPort || 9100,
        bytes
      );
      return { ok: true };
    }

    if (cfg.driver === 'ipad_airprint') {
      return {
        ok: false,
        error:
          'وضع iPad AirPrint يطبع مباشرة من زر «طباعة الفاتورة» القياسي على طابعات Wi-Fi/AirPrint دون الحاجة لبايتات USB.',
      };
    }

    if (cfg.driver === 'rawbt_url') {
      if (typeof window === 'undefined') {
        return { ok: false, error: 'بيئة المتصفح غير متاحة لإرسال رابط RawBT.' };
      }
      const b64 = uint8ToBase64(bytes);
      window.location.href = `rawbt:base64,${b64}`;
      return { ok: true };
    }

    if (cfg.driver === 'webbluetooth') {
      const ch = runtimeState.bleCharacteristic;
      if (!ch || !runtimeState.bleDevice?.gatt?.connected) {
        return { ok: false, error: 'اربط طابعة البلوتوث أولاً من صفحة السحابة و ESC/POS.' };
      }
      const CHUNK_SIZE = 100;
      for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
        const chunk = bytes.slice(offset, offset + CHUNK_SIZE);
        if (ch.properties?.writeWithoutResponse && ch.writeValueWithoutResponse) {
          await ch.writeValueWithoutResponse(chunk);
        } else {
          await ch.writeValue(chunk);
        }
      }
      return { ok: true };
    }

    if (cfg.driver === 'webusb') {
      if (!runtimeState.usbDevice || !runtimeState.usbDevice.opened) {
        return { ok: false, error: 'اربط طابعة WebUSB أولاً من صفحة السحابة و ESC/POS.' };
      }
      const copy = new Uint8Array(bytes);
      const result = (await runtimeState.usbDevice.transferOut(
        runtimeState.usbEndpointOut || 1,
        copy.buffer
      )) as { status?: string } | undefined;
      if (result && result.status && result.status !== 'ok') {
        return { ok: false, error: `تعذر إرسال الطباعة عبر WebUSB (${result.status})` };
      }
      return { ok: true };
    }

    if (cfg.driver === 'webserial') {
      if (!runtimeState.serialPort || !runtimeState.serialPort.writable) {
        return { ok: false, error: 'اربط المنفذ التسلسلي أولاً من إعدادات ESC/POS.' };
      }
      const writer = runtimeState.serialPort.writable.getWriter();
      try {
        await writer.write(bytes);
      } finally {
        writer.releaseLock();
      }
      return { ok: true };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.bridgeToken?.trim()) {
        headers['X-Bridge-Token'] = cfg.bridgeToken.trim();
      }
      res = await fetch(cfg.proxyUrl || 'http://127.0.0.1:9100/print', {
        method: 'POST',
        headers,
        body: JSON.stringify({ rawBase64: uint8ToBase64(bytes) }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
    if (!res.ok) {
      return { ok: false, error: `رفض وكيل الشبكة TCP 9100 الطلب (${res.status})` };
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'انتهت مهلة الاتصال بوكيل الطابعة الحرارية (8 ثوانٍ).' };
    }
    // The browser says only "Failed to fetch" when the printer program does not answer
    if (cfg.driver === 'proxy' && err instanceof TypeError) {
      return {
        ok: false,
        error: 'لم نصل إلى الطابعة. تأكد أن الطابعة وبرنامج الطباعة على الكمبيوتر يعملان، وأن العنوان صحيح.',
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'تعذر الإرسال للطابعة الحرارية',
    };
  }
}
