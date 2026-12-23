/**
 * Thermal Sticker Label Engine for Sweets Workshops & Bakeries
 * Supports:
 *  - High-precision 1D/2D barcodes via lazy-loaded `bwip-js` (Code128, EAN-13, QR)
 *  - Native TSPL (Xprinter XP-365B/420B, TSC, Gprinter) with Arabic-safe raster BITMAP
 *  - Native ZPL (Zebra ZD220/GK420/ZD421) with Arabic-safe raster ^GFA
 *  - WebUSB direct dispatch, Tauri Desktop silent TCP/Windows Spooler dispatch, and Browser/AirPrint fallback
 */
import { addDaysToIsoDate } from './workshopOps';
import { getTauriBridge, isTauriDesktop } from './tauriBridge';

export type LabelSizePreset = '40x30' | '50x30' | '58x40' | '60x40' | '100x60';
export type LabelBarcodeType = 'code128' | 'ean13' | 'qrcode';
export type LabelDispatchTarget = 'browser_print' | 'webusb_tspl' | 'webusb_zpl' | 'tauri_usb' | 'tauri_tcp' | 'download_tspl' | 'download_zpl';

export interface LabelSizeSpec {
  id: LabelSizePreset;
  label: string;
  widthMm: number;
  heightMm: number;
  /** 203 DPI (~8 dots/mm), byte-aligned width for TSPL/ZPL bitmaps */
  dotsW: number;
  dotsH: number;
}

export const LABEL_SIZE_SPECS: Record<LabelSizePreset, LabelSizeSpec> = {
  '40x30': { id: '40x30', label: '40 × 30 مم (علب صغيرة)', widthMm: 40, heightMm: 30, dotsW: 320, dotsH: 240 },
  '50x30': { id: '50x30', label: '50 × 30 مم (قياسي حلويات)', widthMm: 50, heightMm: 30, dotsW: 400, dotsH: 240 },
  '58x40': { id: '58x40', label: '58 × 40 مم (رول 58 مم)', widthMm: 58, heightMm: 40, dotsW: 464, dotsH: 320 },
  '60x40': { id: '60x40', label: '60 × 40 مم (علب كيلو وصواني)', widthMm: 60, heightMm: 40, dotsW: 480, dotsH: 320 },
  '100x60': { id: '100x60', label: '100 × 60 مم (كرتون جملة)', widthMm: 100, heightMm: 60, dotsW: 800, dotsH: 480 },
};

export const SWEETS_ALLERGEN_PRESETS = [
  'فستق / مكسرات',
  'جلوتين (قمح)',
  'حليب / سمن',
  'سمسم',
  'بيض',
  'فول سوداني',
] as const;

const ALLERGEN_EN_TO_AR_MAP: Record<string, string> = {
  nuts: 'فستق / مكسرات',
  tree_nuts: 'فستق / مكسرات',
  pistachio: 'فستق / مكسرات',
  almond: 'فستق / مكسرات',
  walnut: 'فستق / مكسرات',
  gluten: 'جلوتين (قمح)',
  wheat: 'جلوتين (قمح)',
  dairy: 'حليب / سمن',
  milk: 'حليب / سمن',
  lactose: 'حليب / سمن',
  sesame: 'سمسم',
  egg: 'بيض',
  eggs: 'بيض',
  peanut: 'فول سوداني',
  peanuts: 'فول سوداني',
  soy: 'صويا',
  fish: 'أسماك',
  shellfish: 'قشريات',
};

/**
 * Translates English catalog allergen keys (e.g. 'dairy', 'gluten', 'sesame') into clean Arabic
 * labels matching SWEETS_ALLERGEN_PRESETS so stickers and toggle chips stay 100% Arabic.
 */
export function normalizeAllergensToArabic(rawAllergens: string[] | null | undefined): string[] {
  if (!Array.isArray(rawAllergens) || rawAllergens.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawAllergens) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const mapped = ALLERGEN_EN_TO_AR_MAP[trimmed.toLowerCase()] || trimmed;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

export const SHELF_LIFE_DAY_PRESETS = [2, 3, 5, 7, 14, 30, 90] as const;

export const NET_WEIGHT_PRESETS = ['250 جم', '500 جم', '750 جم', '1 كجم', '2 كجم', 'صينية'] as const;

export interface SweetLabelPayload {
  storeName: string;
  productNameAr: string;
  productNameEn?: string;
  priceText: string;
  barcodeValue: string;
  barcodeType: LabelBarcodeType;
  productionDate: string;
  expiryDate: string;
  netWeightText?: string;
  batchCode?: string;
  calories?: number | null;
  allergens: string[];
  ingredientsNote?: string;
  copies: number;
  sizePreset: LabelSizePreset;
}

export function computeExpiryDateFromShelfLife(productionDate: string, shelfLifeDays: number): string {
  const safeDays = Math.max(0, Math.min(1825, Math.floor(Number(shelfLifeDays) || 0)));
  return addDaysToIsoDate(productionDate, safeDays);
}

/**
 * Computes standard EAN-13 check digit for 12 numeric digits.
 */
export function computeEan13CheckDigit(twelveDigits: string): string {
  const digits = twelveDigits.replace(/\D/g, '').padStart(12, '0').slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const n = Number(digits[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return `${digits}${check}`;
}

export function normalizeBarcodeForType(rawValue: string, type: LabelBarcodeType): string {
  const trimmed = String(rawValue || '').trim();
  if (type === 'ean13') {
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length === 13) {
      return computeEan13CheckDigit(digits.slice(0, 12));
    }
    const base12 = (digits || '200001000001').padStart(12, '200000000000').slice(0, 12);
    return computeEan13CheckDigit(base12);
  }
  if (type === 'code128') {
    const ascii = trimmed.replace(/[^\x20-\x7E]/g, '').slice(0, 32);
    return ascii || 'HLW-1001';
  }
  return trimmed || 'HLW-1001';
}

/**
 * Renders a crisp high-DPI 1D/2D barcode data URL using lazy-loaded `bwip-js`.
 */
export async function renderBarcodeToDataUrl(
  rawValue: string,
  type: LabelBarcodeType
): Promise<{ dataUrl: string; normalizedText: string }> {
  const normalizedText = normalizeBarcodeForType(rawValue, type);
  if (typeof document === 'undefined') {
    return { dataUrl: '', normalizedText };
  }
  const canvas = document.createElement('canvas');
  const bwipMod = await import('bwip-js/browser');
  const bwip = bwipMod.default || bwipMod;

  const bcid = type === 'ean13' ? 'ean13' : type === 'qrcode' ? 'qrcode' : 'code128';
  bwip.toCanvas(canvas, {
    bcid,
    text: normalizedText,
    scale: type === 'qrcode' ? 4 : 3,
    height: type === 'qrcode' ? 24 : 11,
    includetext: type !== 'qrcode',
    textxalign: 'center',
    textsize: 10,
    backgroundcolor: 'FFFFFF',
    barcolor: '000000',
  });

  return { dataUrl: canvas.toDataURL('image/png'), normalizedText };
}

/**
 * Converts RGBA pixels into TSPL BITMAP command bytes (`1` = white, `0` = black in TSPL mode 0).
 * Guaranteed 100% Arabic-safe across Xprinter, TSC, and Gprinter thermal sticker printers.
 */
export function encodeMonochromeBitmapToTspl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sizePreset: LabelSizePreset,
  copies = 1
): Uint8Array {
  const spec = LABEL_SIZE_SPECS[sizePreset];
  const widthBytes = Math.ceil(width / 8);
  const safeCopies = Math.max(1, Math.min(500, Math.floor(copies) || 1));

  const bitmapBytes = new Uint8Array(widthBytes * height);
  // TSPL BITMAP: bit 1 = white (no dot), bit 0 = black (burn dot)
  bitmapBytes.fill(0xff);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const alpha = rgba[idx + 3] ?? 255;
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const isBlack = alpha > 80 && lum < 175;
      if (isBlack) {
        const byteIdx = y * widthBytes + (x >> 3);
        bitmapBytes[byteIdx] &= ~(0x80 >> (x & 7));
      }
    }
  }

  const encoder = new TextEncoder();
  const header = encoder.encode(
    `SIZE ${spec.widthMm} mm,${spec.heightMm} mm\r\n` +
      `GAP 2 mm,0 mm\r\n` +
      `DIRECTION 1\r\n` +
      `CLS\r\n` +
      `BITMAP 0,0,${widthBytes},${height},0,`
  );
  const footer = encoder.encode(`\r\nPRINT ${safeCopies},1\r\n`);

  const out = new Uint8Array(header.length + bitmapBytes.length + footer.length);
  out.set(header, 0);
  out.set(bitmapBytes, header.length);
  out.set(footer, header.length + bitmapBytes.length);
  return out;
}

/**
 * Converts RGBA pixels into Zebra ZPL II `^GFA` graphic command bytes (`1` = black dot).
 * Guaranteed 100% Arabic-safe across Zebra ZD220 / GK420 / ZD421 sticker printers.
 */
export function encodeMonochromeBitmapToZplGfa(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sizePreset: LabelSizePreset,
  copies = 1
): Uint8Array {
  const spec = LABEL_SIZE_SPECS[sizePreset];
  const widthBytes = Math.ceil(width / 8);
  const totalBytes = widthBytes * height;
  const safeCopies = Math.max(1, Math.min(500, Math.floor(copies) || 1));

  const hexChars: string[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let bx = 0; bx < widthBytes; bx += 1) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const x = bx * 8 + bit;
        if (x < width) {
          const idx = (y * width + x) * 4;
          const alpha = rgba[idx + 3] ?? 255;
          const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          if (alpha > 80 && lum < 175) {
            byteVal |= 0x80 >> bit;
          }
        }
      }
      hexChars.push(byteVal.toString(16).toUpperCase().padStart(2, '0'));
    }
  }

  const zpl =
    `^XA\r\n` +
    `^PW${spec.dotsW}\r\n` +
    `^LL${spec.dotsH}\r\n` +
    `^FO0,0^GFA,${totalBytes},${totalBytes},${widthBytes},${hexChars.join('')}^FS\r\n` +
    `^PQ${safeCopies},0,1,Y\r\n` +
    `^XZ\r\n`;

  return new TextEncoder().encode(zpl);
}

/**
 * Renders the complete sweets box sticker onto a 203-DPI HTMLCanvasElement for exact raster export.
 */
export async function renderSweetLabelToCanvas(
  payload: SweetLabelPayload,
  barcodeDataUrl: string
): Promise<HTMLCanvasElement> {
  const spec = LABEL_SIZE_SPECS[payload.sizePreset];
  const canvas = document.createElement('canvas');
  canvas.width = spec.dotsW;
  canvas.height = spec.dotsH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const w = spec.dotsW;
  const h = spec.dotsH;
  const pad = Math.max(10, Math.round(w * 0.03));

  // Pure white sticker background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Subtle crisp outer border
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  const scale = w / 400; // relative to 50x30 baseline
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'top';
  ctx.direction = 'rtl';

  // Header row: Store Name (right) & Price/Weight (left)
  let y = pad;
  ctx.font = `700 ${Math.round(15 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText(payload.storeName.slice(0, 26), w - pad, y);

  ctx.textAlign = 'left';
  ctx.font = `900 ${Math.round(18 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
  ctx.fillText(payload.priceText, pad, y - 1);

  y += Math.round(23 * scale);
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(w - pad, y);
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Main Product Title (Arabic bold centered)
  y += Math.round(6 * scale);
  ctx.textAlign = 'center';
  ctx.font = `900 ${Math.round(21 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
  ctx.fillText(payload.productNameAr.slice(0, 32), w / 2, y);
  y += Math.round(27 * scale);

  // Weight + Batch + Calories sub-bar
  const metaParts: string[] = [];
  if (payload.netWeightText) metaParts.push(`الوزن: ${payload.netWeightText}`);
  if (payload.calories && payload.calories > 0) metaParts.push(`${payload.calories} سعرة`);
  if (payload.batchCode) metaParts.push(`#${payload.batchCode}`);
  if (metaParts.length > 0) {
    ctx.font = `700 ${Math.round(13 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
    ctx.fillText(metaParts.join(' • '), w / 2, y);
    y += Math.round(18 * scale);
  }

  // Production & Expiry dates box
  ctx.font = `800 ${Math.round(13 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
  ctx.fillText(
    `إنتاج: ${payload.productionDate}   |   انتهاء: ${payload.expiryDate}`,
    w / 2,
    y
  );
  y += Math.round(19 * scale);

  // Allergens warning line (critical for sweets: nuts/pistachio/gluten/dairy)
  if (payload.allergens.length > 0) {
    ctx.font = `700 ${Math.round(11.5 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
    const allergenLine = `⚠️ الحساسية: ${payload.allergens.join('، ')}`;
    ctx.fillText(allergenLine.slice(0, 56), w / 2, y);
    y += Math.round(16 * scale);
  } else if (payload.ingredientsNote?.trim()) {
    ctx.font = `700 ${Math.round(11.5 * scale)}px Cairo, Tahoma, Arial, sans-serif`;
    ctx.fillText(payload.ingredientsNote.trim().slice(0, 56), w / 2, y);
    y += Math.round(16 * scale);
  }

  // Embed real bwip-js barcode in the remaining bottom band
  if (barcodeDataUrl) {
    const availH = Math.max(40, h - y - pad);
    const availW = w - pad * 2;
    await new Promise<void>((resolve) => {
      const img = new Image();
      img.onload = () => {
        const aspect = img.width / Math.max(1, img.height);
        let drawH = availH;
        let drawW = drawH * aspect;
        if (drawW > availW) {
          drawW = availW;
          drawH = drawW / aspect;
        }
        const drawX = Math.round((w - drawW) / 2);
        const drawY = Math.round(y + (availH - drawH) / 2);
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
        resolve();
      };
      img.onerror = () => resolve();
      img.src = barcodeDataUrl;
    });
  }

  return canvas;
}

interface LabelUsbDeviceLike {
  opened: boolean;
  productName?: string;
  configuration: {
    interfaces: Array<{
      interfaceNumber: number;
      alternate: { endpoints: Array<{ direction: string; endpointNumber: number }> };
    }>;
  } | null;
  open(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<unknown>;
}

let cachedLabelUsbDevice: LabelUsbDeviceLike | null = null;
let cachedLabelUsbEndpoint = 1;

async function sendBytesOverWebUsbLabelPrinter(bytes: Uint8Array): Promise<void> {
  const nav = navigator as Navigator & {
    usb?: { requestDevice(opts: { filters: unknown[] }): Promise<LabelUsbDeviceLike> };
  };
  if (!nav.usb) {
    throw new Error('المتصفح لا يدعم WebUSB — استخدم طباعة المتصفح أو تطبيق Tauri Desktop.');
  }
  if (!cachedLabelUsbDevice || !cachedLabelUsbDevice.opened) {
    const dev = await nav.usb.requestDevice({ filters: [] });
    await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    const iface = dev.configuration?.interfaces[0];
    if (!iface) throw new Error('لم يتم العثور على واجهة طباعة USB.');
    await dev.claimInterface(iface.interfaceNumber);
    const outEp = iface.alternate.endpoints.find((e) => e.direction === 'out');
    cachedLabelUsbEndpoint = outEp?.endpointNumber ?? 1;
    cachedLabelUsbDevice = dev;
  }

  // Send in 4KB chunks to prevent USB buffer overflow on Xprinter/TSC
  const CHUNK = 4096;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const slice = new Uint8Array(bytes.subarray(offset, Math.min(bytes.length, offset + CHUNK)));
    await cachedLabelUsbDevice.transferOut(cachedLabelUsbEndpoint, slice.buffer);
  }
}

export async function buildRawLabelBytes(
  payload: SweetLabelPayload,
  barcodeDataUrl: string,
  lang: 'tspl' | 'zpl'
): Promise<Uint8Array> {
  const canvas = await renderSweetLabelToCanvas(payload, barcodeDataUrl);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('تعذر توليد صورة الملصق الحراري.');
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return lang === 'zpl'
    ? encodeMonochromeBitmapToZplGfa(imgData.data, canvas.width, canvas.height, payload.sizePreset, payload.copies)
    : encodeMonochromeBitmapToTspl(imgData.data, canvas.width, canvas.height, payload.sizePreset, payload.copies);
}

export async function dispatchThermalLabel(params: {
  payload: SweetLabelPayload;
  barcodeDataUrl: string;
  target: LabelDispatchTarget;
  tauriPrinterName?: string;
  tauriPrinterIp?: string;
  tauriPrinterPort?: number;
  rawLang?: 'tspl' | 'zpl';
}): Promise<{ ok: boolean; message: string }> {
  const { payload, barcodeDataUrl, target } = params;
  const lang: 'tspl' | 'zpl' =
    params.rawLang ||
    (target === 'webusb_zpl' || target === 'download_zpl' ? 'zpl' : 'tspl');

  const bytes = await buildRawLabelBytes(payload, barcodeDataUrl, lang);

  if (target === 'download_tspl' || target === 'download_zpl') {
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `label-${payload.batchCode || payload.productionDate}.${lang}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return { ok: true, message: `✅ تم تحميل ملف ${lang.toUpperCase()} (${payload.copies} ملصق)` };
  }

  if (target === 'webusb_tspl' || target === 'webusb_zpl') {
    await sendBytesOverWebUsbLabelPrinter(bytes);
    return {
      ok: true,
      message: `🏷️ تم إرسال ${payload.copies} ملصق مباشرة لطابعة ${lang.toUpperCase()} عبر USB`,
    };
  }

  if (target === 'tauri_usb' || target === 'tauri_tcp') {
    if (!isTauriDesktop()) {
      throw new Error('الطباعة الصامتة الأصلية متاحة داخل تطبيق Windows Desktop (Tauri).');
    }
    const bridge = getTauriBridge();
    if (target === 'tauri_tcp') {
      await bridge.printRawTcp(
        params.tauriPrinterIp || '192.168.1.100',
        params.tauriPrinterPort || 9100,
        bytes
      );
    } else {
      await bridge.printRawWindowsPrinter(params.tauriPrinterName || '', bytes);
    }
    return {
      ok: true,
      message: `⚡ تم إرسال ${payload.copies} ملصق صامتاً عبر تطبيق سطح المكتب (${lang.toUpperCase()})`,
    };
  }

  return { ok: true, message: 'جاهز للطباعة' };
}
