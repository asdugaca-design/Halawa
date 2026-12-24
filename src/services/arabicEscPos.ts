/**
 * Arabic Contextual Shaper, Bidirectional Visual Reorderer & Codepage Encoder (CP864 / Windows-1256)
 * for direct ESC/POS thermal receipt printers (inspired by escpos-arabic & ReceiptLine).
 *
 * Also includes iPad/iOS device detection and ReceiptLine-style plain-text receipt previews.
 */
import type { Order, Tenant } from '../contracts/types';
import { formatAmountNumber, getCurrencyInfo, roundMoney } from './mathEngine';
import { getReceiptTitleAr } from './saudiCompliance';

export type EscPosArabicMode = 'raster' | 'cp864' | 'win1256' | 'ascii';

interface ArabicGlyphForms {
  isolated: number;
  final: number;
  initial: number;
  medial: number;
  connectsAfter: boolean;
}

/**
 * Arabic Presentation Forms-B mapping for all standard Arabic letters.
 * Letters with `connectsAfter: false` (ا أ إ آ د ذ ر ز و ؤ ة ى) connect only to the preceding letter.
 */
const ARABIC_FORMS: Record<number, ArabicGlyphForms> = {
  0x0621: { isolated: 0xfe80, final: 0xfe80, initial: 0xfe80, medial: 0xfe80, connectsAfter: false }, // ء
  0x0622: { isolated: 0xfe81, final: 0xfe82, initial: 0xfe81, medial: 0xfe82, connectsAfter: false }, // آ
  0x0623: { isolated: 0xfe83, final: 0xfe84, initial: 0xfe83, medial: 0xfe84, connectsAfter: false }, // أ
  0x0624: { isolated: 0xfe85, final: 0xfe86, initial: 0xfe85, medial: 0xfe86, connectsAfter: false }, // ؤ
  0x0625: { isolated: 0xfe87, final: 0xfe88, initial: 0xfe87, medial: 0xfe88, connectsAfter: false }, // إ
  0x0626: { isolated: 0xfe89, final: 0xfe8a, initial: 0xfe8b, medial: 0xfe8c, connectsAfter: true },  // ئ
  0x0627: { isolated: 0xfe8d, final: 0xfe8e, initial: 0xfe8d, medial: 0xfe8e, connectsAfter: false }, // ا
  0x0628: { isolated: 0xfe8f, final: 0xfe90, initial: 0xfe91, medial: 0xfe92, connectsAfter: true },  // ب
  0x0629: { isolated: 0xfe93, final: 0xfe94, initial: 0xfe93, medial: 0xfe94, connectsAfter: false }, // ة
  0x062a: { isolated: 0xfe95, final: 0xfe96, initial: 0xfe97, medial: 0xfe98, connectsAfter: true },  // ت
  0x062b: { isolated: 0xfe99, final: 0xfe9a, initial: 0xfe9b, medial: 0xfe9c, connectsAfter: true },  // ث
  0x062c: { isolated: 0xfe9d, final: 0xfe9e, initial: 0xfe9f, medial: 0xfea0, connectsAfter: true },  // ج
  0x062d: { isolated: 0xfea1, final: 0xfea2, initial: 0xfea3, medial: 0xfea4, connectsAfter: true },  // ح
  0x062e: { isolated: 0xfea5, final: 0xfea6, initial: 0xfea7, medial: 0xfea8, connectsAfter: true },  // خ
  0x062f: { isolated: 0xfea9, final: 0xfeaa, initial: 0xfea9, medial: 0xfeaa, connectsAfter: false }, // د
  0x0630: { isolated: 0xfeab, final: 0xfeac, initial: 0xfeab, medial: 0xfeac, connectsAfter: false }, // ذ
  0x0631: { isolated: 0xfead, final: 0xfeae, initial: 0xfead, medial: 0xfeae, connectsAfter: false }, // ر
  0x0632: { isolated: 0xfeaf, final: 0xfeb0, initial: 0xfeaf, medial: 0xfeb0, connectsAfter: false }, // ز
  0x0633: { isolated: 0xfeb1, final: 0xfeb2, initial: 0xfeb3, medial: 0xfeb4, connectsAfter: true },  // س
  0x0634: { isolated: 0xfeb5, final: 0xfeb6, initial: 0xfeb7, medial: 0xfeb8, connectsAfter: true },  // ش
  0x0635: { isolated: 0xfeb9, final: 0xfeba, initial: 0xfebb, medial: 0xfebc, connectsAfter: true },  // ص
  0x0636: { isolated: 0xfebd, final: 0xfebe, initial: 0xfebf, medial: 0xfec0, connectsAfter: true },  // ض
  0x0637: { isolated: 0xfec1, final: 0xfec2, initial: 0xfec3, medial: 0xfec4, connectsAfter: true },  // ط
  0x0638: { isolated: 0xfec5, final: 0xfec6, initial: 0xfec7, medial: 0xfec8, connectsAfter: true },  // ظ
  0x0639: { isolated: 0xfec9, final: 0xfeca, initial: 0xfecb, medial: 0xfecc, connectsAfter: true },  // ع
  0x063a: { isolated: 0xfecd, final: 0xfece, initial: 0xfecf, medial: 0xfed0, connectsAfter: true },  // غ
  0x0640: { isolated: 0x0640, final: 0x0640, initial: 0x0640, medial: 0x0640, connectsAfter: true },  // ـ
  0x0641: { isolated: 0xfed1, final: 0xfed2, initial: 0xfed3, medial: 0xfed4, connectsAfter: true },  // ف
  0x0642: { isolated: 0xfed5, final: 0xfed6, initial: 0xfed7, medial: 0xfed8, connectsAfter: true },  // ق
  0x0643: { isolated: 0xfed9, final: 0xfeda, initial: 0xfedb, medial: 0xfedc, connectsAfter: true },  // ك
  0x0644: { isolated: 0xfedd, final: 0xfede, initial: 0xfedf, medial: 0xfee0, connectsAfter: true },  // ل
  0x0645: { isolated: 0xfee1, final: 0xfee2, initial: 0xfee3, medial: 0xfee4, connectsAfter: true },  // م
  0x0646: { isolated: 0xfee5, final: 0xfee6, initial: 0xfee7, medial: 0xfee8, connectsAfter: true },  // ن
  0x0647: { isolated: 0xfee9, final: 0xfeea, initial: 0xfeeb, medial: 0xfeec, connectsAfter: true },  // ه
  0x0648: { isolated: 0xfeed, final: 0xfeee, initial: 0xfeed, medial: 0xfeee, connectsAfter: false }, // و
  0x0649: { isolated: 0xfeef, final: 0xfef0, initial: 0xfeef, medial: 0xfef0, connectsAfter: false }, // ى
  0x064a: { isolated: 0xfef1, final: 0xfef2, initial: 0xfef3, medial: 0xfef4, connectsAfter: true },  // ي
};

const LAM_ALEF_LIGATURES: Record<number, { isolated: number; final: number }> = {
  0x0622: { isolated: 0xfef5, final: 0xfef6 }, // لآ
  0x0623: { isolated: 0xfef7, final: 0xfef8 }, // لأ
  0x0625: { isolated: 0xfef9, final: 0xfefa }, // لإ
  0x0627: { isolated: 0xfefb, final: 0xfefc }, // لا
};

/** IBM CP864 (standard Arabic codepage supported by Epson / Rongta / Xprinter / Star ESC/POS) */
const CP864_MAP: Record<number, number> = {
  0x060c: 0xac, // ،
  0x061b: 0xbb, // ؛
  0x061f: 0xbf, // ؟
  0x0621: 0xc1, 0xfe80: 0xc1, // ء
  0x0622: 0xc2, 0xfe81: 0xc2, 0xfe82: 0xa2, // آ
  0x0623: 0xc3, 0xfe83: 0xc3, 0xfe84: 0xa5, // أ
  0x0624: 0xc4, 0xfe85: 0xc4, 0xfe86: 0xc4, // ؤ
  0x0625: 0xc5, 0xfe87: 0xc5, 0xfe88: 0xc5, // إ
  0x0626: 0xc6, 0xfe89: 0xc6, 0xfe8a: 0xc6, 0xfe8b: 0xc6, 0xfe8c: 0xc6, // ئ
  0x0627: 0xc7, 0xfe8d: 0xc7, 0xfe8e: 0xa8, // ا
  0x0628: 0xc8, 0xfe8f: 0xa9, 0xfe90: 0xa9, 0xfe91: 0xc8, 0xfe92: 0xc8, // ب
  0x0629: 0xc9, 0xfe93: 0xc9, 0xfe94: 0xc9, // ة
  0x062a: 0xca, 0xfe95: 0xaa, 0xfe96: 0xaa, 0xfe97: 0xca, 0xfe98: 0xca, // ت
  0x062b: 0xcb, 0xfe99: 0xab, 0xfe9a: 0xab, 0xfe9b: 0xcb, 0xfe9c: 0xcb, // ث
  0x062c: 0xcc, 0xfe9d: 0xad, 0xfe9e: 0xad, 0xfe9f: 0xcc, 0xfea0: 0xcc, // ج
  0x062d: 0xcd, 0xfea1: 0xae, 0xfea2: 0xae, 0xfea3: 0xcd, 0xfea4: 0xcd, // ح
  0x062e: 0xce, 0xfea5: 0xaf, 0xfea6: 0xaf, 0xfea7: 0xce, 0xfea8: 0xce, // خ
  0x062f: 0xcf, 0xfea9: 0xcf, 0xfeaa: 0xcf, // د
  0x0630: 0xd0, 0xfeab: 0xd0, 0xfeac: 0xd0, // ذ
  0x0631: 0xd1, 0xfead: 0xd1, 0xfeae: 0xd1, // ر
  0x0632: 0xd2, 0xfeaf: 0xd2, 0xfeb0: 0xd2, // ز
  0x0633: 0xd3, 0xfeb1: 0xbc, 0xfeb2: 0xbc, 0xfeb3: 0xd3, 0xfeb4: 0xd3, // س
  0x0634: 0xd4, 0xfeb5: 0xbd, 0xfeb6: 0xbd, 0xfeb7: 0xd4, 0xfeb8: 0xd4, // ش
  0x0635: 0xd5, 0xfeb9: 0xbe, 0xfeba: 0xbe, 0xfebb: 0xd5, 0xfebc: 0xd5, // ص
  0x0636: 0xd6, 0xfebd: 0xeb, 0xfebe: 0xeb, 0xfebf: 0xd6, 0xfec0: 0xd6, // ض
  0x0637: 0xd7, 0xfec1: 0xd7, 0xfec2: 0xd7, 0xfec3: 0xd7, 0xfec4: 0xd7, // ط
  0x0638: 0xd8, 0xfec5: 0xd8, 0xfec6: 0xd8, 0xfec7: 0xd8, 0xfec8: 0xd8, // ظ
  0x0639: 0xd9, 0xfec9: 0xdf, 0xfeca: 0xc5, 0xfecb: 0xd9, 0xfecc: 0xec, // ع
  0x063a: 0xda, 0xfecd: 0xee, 0xfece: 0xed, 0xfecf: 0xda, 0xfed0: 0xf7, // غ
  0x0640: 0xe0, // ـ
  0x0641: 0xe1, 0xfed1: 0xba, 0xfed2: 0xba, 0xfed3: 0xe1, 0xfed4: 0xe1, // ف
  0x0642: 0xe2, 0xfed5: 0xf8, 0xfed6: 0xf8, 0xfed7: 0xe2, 0xfed8: 0xe2, // ق
  0x0643: 0xe3, 0xfed9: 0xfc, 0xfeda: 0xfc, 0xfedb: 0xe3, 0xfedc: 0xe3, // ك
  0x0644: 0xe4, 0xfedd: 0xfb, 0xfede: 0xfb, 0xfedf: 0xe4, 0xfee0: 0xe4, // ل
  0x0645: 0xe5, 0xfee1: 0xef, 0xfee2: 0xef, 0xfee3: 0xe5, 0xfee4: 0xe5, // م
  0x0646: 0xe6, 0xfee5: 0xf2, 0xfee6: 0xf2, 0xfee7: 0xe6, 0xfee8: 0xe6, // ن
  0x0647: 0xe7, 0xfee9: 0xf3, 0xfeea: 0xf3, 0xfeeb: 0xe7, 0xfeec: 0xf4, // ه
  0x0648: 0xe8, 0xfeed: 0xe8, 0xfeee: 0xe8, // و
  0x0649: 0xe9, 0xfeef: 0xe9, 0xfef0: 0xf5, // ى
  0x064a: 0xea, 0xfef1: 0xfd, 0xfef2: 0xf6, 0xfef3: 0xea, 0xfef4: 0xea, // ي
  0xfef5: 0x99, 0xfef6: 0x9a, // لآ
  0xfef7: 0x99, 0xfef8: 0x9a, // لأ
  0xfef9: 0x9d, 0xfefa: 0x9e, // لإ
  0xfefb: 0x9d, 0xfefc: 0x9e, // لا
  // Arabic-Indic digits -> standard ASCII digits for crystal-clear thermal legibility
  0x0660: 0x30, 0x0661: 0x31, 0x0662: 0x32, 0x0663: 0x33, 0x0664: 0x34,
  0x0665: 0x35, 0x0666: 0x36, 0x0667: 0x37, 0x0668: 0x38, 0x0669: 0x39,
};

/** Windows-1256 (Arabic) logical byte mapping for printers with built-in Win-1256 shaping or logical mode */
const WIN1256_MAP: Record<number, number> = {
  0x060c: 0xa1, // ،
  0x061b: 0xba, // ؛
  0x061f: 0xbf, // ؟
  0x0621: 0xc1, 0x0622: 0xc2, 0x0623: 0xc3, 0x0624: 0xc4, 0x0625: 0xc5, 0x0626: 0xc6,
  0x0627: 0xc7, 0x0628: 0xc8, 0x0629: 0xc9, 0x062a: 0xca, 0x062b: 0xcb, 0x062c: 0xcc,
  0x062d: 0xcd, 0x062e: 0xce, 0x062f: 0xcf, 0x0630: 0xd0, 0x0631: 0xd1, 0x0632: 0xd2,
  0x0633: 0xd3, 0x0634: 0xd4, 0x0635: 0xd5, 0x0636: 0xd6, 0x0637: 0xd8, 0x0638: 0xd9,
  0x0639: 0xda, 0x063a: 0xdb, 0x0640: 0xdc, 0x0641: 0xdd, 0x0642: 0xde, 0x0643: 0xdf,
  0x0644: 0xe1, 0x0645: 0xe3, 0x0646: 0xe4, 0x0647: 0xe5, 0x0648: 0xe6, 0x0649: 0xec,
  0x064a: 0xed,
  0x0660: 0x30, 0x0661: 0x31, 0x0662: 0x32, 0x0663: 0x33, 0x0664: 0x34,
  0x0665: 0x35, 0x0666: 0x36, 0x0667: 0x37, 0x0668: 0x38, 0x0669: 0x39,
};

function isArabicDiacritic(cp: number): boolean {
  return (cp >= 0x064b && cp <= 0x065f) || cp === 0x0670;
}

function isArabicChar(cp: number): boolean {
  return (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  );
}

/**
 * Contextually shapes Arabic text into Arabic Presentation Forms-B glyphs
 * (including Lam-Alef ligatures), stripping thermal-unfriendly tashkeel marks.
 */
export function shapeArabicText(input: string): string {
  const cleanChars: number[] = [];
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0x20;
    if (isArabicDiacritic(cp)) continue;
    cleanChars.push(cp);
  }

  const out: number[] = [];
  for (let i = 0; i < cleanChars.length; i++) {
    const cur = cleanChars[i];
    const form = ARABIC_FORMS[cur];
    if (!form) {
      out.push(cur);
      continue;
    }

    const prev = i > 0 ? cleanChars[i - 1] : 0;
    const prevConnects = Boolean(ARABIC_FORMS[prev]?.connectsAfter);

    // Handle Lam-Alef ligatures (لا لأ لإ لآ)
    if (cur === 0x0644 && i + 1 < cleanChars.length) {
      const next = cleanChars[i + 1];
      const lig = LAM_ALEF_LIGATURES[next];
      if (lig) {
        out.push(prevConnects ? lig.final : lig.isolated);
        i++; // consume Alef
        continue;
      }
    }

    const next = i + 1 < cleanChars.length ? cleanChars[i + 1] : 0;
    const nextIsArabic = Boolean(ARABIC_FORMS[next]);
    const connectsNext = form.connectsAfter && nextIsArabic;

    if (prevConnects && connectsNext) {
      out.push(form.medial);
    } else if (prevConnects) {
      out.push(form.final);
    } else if (connectsNext) {
      out.push(form.initial);
    } else {
      out.push(form.isolated);
    }
  }

  return String.fromCodePoint(...out);
}

/**
 * Reorders an RTL line into visual left-to-right printer order while keeping
 * embedded LTR tokens (ASCII numbers, decimals, English words, invoice codes) readable left-to-right.
 */
export function reorderBidiForThermalPrinter(text: string): string {
  const hasArabic = Array.from(text).some((ch) => isArabicChar(ch.codePointAt(0) ?? 0));
  if (!hasArabic) return text;

  // Tokenize into LTR runs (numbers/Latin/codes) vs RTL/neutral characters
  const tokens: Array<{ value: string; isLtr: boolean }> = [];
  const ltrRunRe = /[A-Za-z0-9][A-Za-z0-9.,:/#%+_-]*/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = ltrRunRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const rtlSegment = text.slice(lastIdx, match.index);
      tokens.push({ value: rtlSegment, isLtr: false });
    }
    tokens.push({ value: match[0], isLtr: true });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    tokens.push({ value: text.slice(lastIdx), isLtr: false });
  }

  // Reverse visual order of tokens; reverse characters inside RTL runs, keep LTR runs intact
  const visualParts: string[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i];
    if (tok.isLtr) {
      visualParts.push(tok.value);
    } else {
      const mirrored = Array.from(tok.value)
        .reverse()
        .map((c) => (c === '(' ? ')' : c === ')' ? '(' : c === '[' ? ']' : c === ']' ? '[' : c))
        .join('');
      visualParts.push(mirrored);
    }
  }
  return visualParts.join('');
}

/**
 * Encodes a single Arabic/bilingual line into ESC/POS printer bytes for the requested mode.
 */
export function encodeArabicEscPosLine(
  line: string,
  mode: 'cp864' | 'win1256' = 'cp864'
): number[] {
  const bytes: number[] = [];
  if (mode === 'cp864') {
    const shaped = shapeArabicText(line);
    const visual = reorderBidiForThermalPrinter(shaped);
    for (const ch of visual) {
      const cp = ch.codePointAt(0) ?? 0x20;
      if (cp >= 0x20 && cp <= 0x7e) {
        bytes.push(cp);
      } else if (CP864_MAP[cp] !== undefined) {
        bytes.push(CP864_MAP[cp]);
      } else if (cp === 0x0a) {
        bytes.push(0x0a);
      } else if (cp > 0x7e) {
        // Strip emojis/unsupported unicode cleanly to single space or omit
        if (cp === 0x2022 || cp === 0x2500) bytes.push(0x2d);
      }
    }
  } else {
    // Windows-1256 visual reversed line
    const visual = reorderBidiForThermalPrinter(line);
    for (const ch of visual) {
      const cp = ch.codePointAt(0) ?? 0x20;
      if (cp >= 0x20 && cp <= 0x7e) {
        bytes.push(cp);
      } else if (WIN1256_MAP[cp] !== undefined) {
        bytes.push(WIN1256_MAP[cp]);
      } else if (cp === 0x2022 || cp === 0x2500) {
        bytes.push(0x2d);
      }
    }
  }
  bytes.push(0x0a);
  return bytes;
}

/**
 * Formats a ReceiptLine-style plain-text visual preview of an Arabic receipt
 * (useful in the ESC/POS Settings preview panel and WhatsApp/plain-text export).
 */
export function buildReceiptLinePreview(
  order: Order,
  tenant: Tenant,
  paperWidth: 58 | 80 = 80
): string {
  const cols = paperWidth === 58 ? 32 : 44;
  const line = '─'.repeat(cols);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (n: number) => `${formatAmountNumber(n, tenant.currency_code)} ${tenant.currency_symbol}`;
  const out: string[] = [
    tenant.name_ar || tenant.name_en,
    ...(tenant.vat_number ? [`الرقم الضريبي: ${tenant.vat_number}`] : []),
    `${getReceiptTitleAr(tenant)} #${order.invoice_number}`,
    line,
    ...(order.items || []).map((it) => {
      const qtyTxt = Number.isInteger(it.qty) ? `${it.qty}×` : `${Number(it.qty.toFixed(3))} كجم ×`;
      return `${it.name_ar} (${qtyTxt}) — ${fmt(roundMoney(it.unit_price * it.qty, dec))}`;
    }),
    line,
    `المجموع الفرعي: ${fmt(order.subtotal)}`,
    ...(order.discount_amount > 0 ? [`الخصم: -${fmt(order.discount_amount)}`] : []),
    `الضريبة: ${fmt(order.vat_amount)}`,
    `الإجمالي: ${fmt(order.total)}`,
    ...(order.payment_method === 'credit'
      ? [
          `الدفع: آجل (ذمم عملاء)${order.due_date ? ` • الاستحقاق: ${order.due_date}` : ''}`,
        ]
      : []),
    line,
    tenant.footer_note || 'شكراً لزيارتكم!',
  ];
  return out.join('\n');
}

/**
 * Detects iPad / iPhone / iPadOS (including iPadOS 13+ Safari which reports `MacIntel` + touch points).
 */
export function isIosOrIpadDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) {
    return true;
  }
  return false;
}
