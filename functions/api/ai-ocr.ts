/**
 * Cloudflare Pages Function: /api/ai-ocr
 * Extracts structured purchase invoice data (supplier, date, VAT, line items, quantities,
 * unit costs) from Arabic/English invoice photos using Cloudflare Workers AI Vision models.
 */

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

interface Env {
  AI?: AiBinding;
  AI_OCR_MODEL?: string;
  AI_OCR_FALLBACK_MODEL?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

interface KnownMaterialHint {
  id: string;
  name: string;
  unit: string;
}

interface KnownSupplierHint {
  id: string;
  name: string;
}

interface NormalizedOcrItem {
  name: string;
  unit: string;
  qty: number;
  unit_cost: number;
  line_total: number;
  matched_material_id: string | null;
}

interface NormalizedOcrInvoice {
  supplier_name: string;
  supplier_phone: string;
  supplier_vat_number: string;
  invoice_number: string;
  purchase_date: string;
  vat_mode: 'exclusive' | 'inclusive' | 'none';
  vat_rate: number;
  subtotal: number;
  vat_amount: number;
  total: number;
  confidence: 'high' | 'medium' | 'low';
  notes: string;
  items: NormalizedOcrItem[];
}

const DEFAULT_OCR_PRIMARY_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const DEFAULT_OCR_FALLBACK_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const MAX_REQUEST_BYTES = 4_800_000; // ~3.5MB compressed image in base64 JSON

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
  if (origin && origin !== url.origin) {
    return false;
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }
  return true;
}

function clampText(val: unknown, maxLen: number): string {
  const s = typeof val === 'string' ? val : val == null ? '' : String(val);
  return s.trim().slice(0, maxLen);
}

function toAsciiDigits(raw: string): string {
  return String(raw || '').replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return ch;
  });
}

function parseNumeric(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = toAsciiDigits(val)
      .replace(/[,٬\s]/g, '')
      .replace(/[^\d.-]/g, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function extractTextFromVisionResult(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as Record<string, unknown>;
  if (typeof obj.response === 'string') return obj.response;
  if (obj.response && typeof obj.response === 'object') {
    return JSON.stringify(obj.response);
  }
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg =
      first?.message && typeof first.message === 'object'
        ? (first.message as Record<string, unknown>)
        : null;
    if (msg && typeof msg.content === 'string') return msg.content;
    if (msg && Array.isArray(msg.content)) {
      return msg.content
        .map((part) =>
          part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string'
            ? String((part as Record<string, unknown>).text)
            : ''
        )
        .join('\n');
    }
  }
  return '';
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Fall through to brace extraction
  }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const sliced = JSON.parse(cleaned.slice(start, end + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
        return sliced as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeDate(raw: unknown, fallbackToday: string): string {
  const s = toAsciiDigits(clampText(raw, 30));
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // Support DD/MM/YYYY or DD-MM-YYYY common on Arabic/Gulf invoices
  const dmy = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yyyy = dmy[3];
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm}-${dd}`;
    }
  }
  const ymdSlash = /^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/.exec(s);
  if (ymdSlash) {
    const yyyy = ymdSlash[1];
    const mm = ymdSlash[2].padStart(2, '0');
    const dd = ymdSlash[3].padStart(2, '0');
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm}-${dd}`;
    }
  }
  return fallbackToday;
}

function buildOcrPrompt(params: {
  currencyCode: string;
  defaultVatRate: number;
  knownMaterials: KnownMaterialHint[];
  knownSuppliers: KnownSupplierHint[];
}): string {
  const matList = params.knownMaterials
    .slice(0, 70)
    .map((m) => `- id="${clampText(m.id, 48)}" | ${clampText(m.name, 60)} (${clampText(m.unit, 16)})`)
    .join('\n');
  const supList = params.knownSuppliers
    .slice(0, 40)
    .map((s) => `- ${clampText(s.name, 60)}`)
    .join('\n');

  return [
    `You are an expert Arabic & English purchase invoice OCR extractor for a sweets/bakery POS system.`,
    `Read the attached purchase/supplier invoice image carefully and return ONLY one valid JSON object (no markdown fences, no commentary).`,
    ``,
    `Store currency: ${params.currencyCode} | Default VAT rate: ${params.defaultVatRate}%`,
    supList ? `Known suppliers (prefer matching exact name if visibly the same supplier):\n${supList}` : '',
    matList
      ? `Known raw materials (set matched_material_id ONLY when clearly the EXACT same ingredient — never match a different ingredient like "دقيق" to "خبز" or "بيض"; leave matched_material_id as null for any new/unlisted item so the system auto-adds it to inventory):\n${matList}`
      : '',
    ``,
    `Required JSON schema:`,
    `{`,
    `  "supplier_name": "string (supplier/vendor name from invoice header, empty if unreadable)",`,
    `  "supplier_phone": "string (digits if shown)",`,
    `  "supplier_vat_number": "string (tax/VAT registration number if shown)",`,
    `  "invoice_number": "string (vendor invoice reference if shown)",`,
    `  "purchase_date": "YYYY-MM-DD (invoice date in Gregorian format, or empty string if unreadable)",`,
    `  "vat_mode": "exclusive | inclusive | none (use none if no VAT/tax is on invoice; inclusive if prices already include VAT; exclusive if VAT is added after subtotal)",`,
    `  "vat_rate": 15,`,
    `  "subtotal": 0,`,
    `  "vat_amount": 0,`,
    `  "total": 0,`,
    `  "confidence": "high | medium | low",`,
    `  "notes": "short Arabic note if anything is blurry or partially cropped",`,
    `  "items": [`,
    `    {`,
    `      "name": "string (item description in Arabic or original language)",`,
    `      "unit": "string (e.g. كجم, جم, لتر, مل, كرتون, علبة, كيس, حبة)",`,
    `      "qty": 1,`,
    `      "unit_cost": 0,`,
    `      "line_total": 0,`,
    `      "matched_material_id": "matching material id from list above or null"`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `Strict accuracy rules:`,
    `1. Use Western ASCII digits (0-9) and dot decimals in JSON numbers.`,
    `2. Extract EVERY purchased line item. Never invent items not visible in the image.`,
    `3. If only line_total and qty are shown, compute unit_cost = line_total / qty.`,
    `4. If the image is not a receipt/invoice or is completely unreadable, return items: [], confidence: "low", and explain briefly in Arabic inside notes.`,
  ]
    .filter(Boolean)
    .join('\n');
}

function normalizeOcrOutput(
  parsed: Record<string, unknown>,
  validMaterialIds: Set<string>,
  defaultVatMode: 'exclusive' | 'inclusive' | 'none',
  defaultVatRate: number,
  todayIso: string
): NormalizedOcrInvoice {
  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: NormalizedOcrItem[] = [];

  for (const rawItem of rawItems.slice(0, 80)) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const rec = rawItem as Record<string, unknown>;
    const name = clampText(rec.name, 120);
    if (!name) continue;

    let qty = round3(Math.max(0.001, parseNumeric(rec.qty, 1)));
    let unitCost = round3(Math.max(0, parseNumeric(rec.unit_cost, 0)));
    let lineTotal = round3(Math.max(0, parseNumeric(rec.line_total, 0)));

    if (unitCost === 0 && lineTotal > 0 && qty > 0) {
      unitCost = round3(lineTotal / qty);
    } else if (lineTotal === 0 && unitCost > 0 && qty > 0) {
      lineTotal = round3(unitCost * qty);
    }
    if (!Number.isFinite(qty) || qty <= 0) qty = 1;
    if (!Number.isFinite(unitCost) || unitCost < 0) unitCost = 0;
    if (!Number.isFinite(lineTotal) || lineTotal < 0) lineTotal = round3(qty * unitCost);

    const rawMatId = clampText(rec.matched_material_id, 64);
    const matchedMatId = rawMatId && validMaterialIds.has(rawMatId) ? rawMatId : null;

    items.push({
      name,
      unit: clampText(rec.unit, 24) || 'حبة',
      qty,
      unit_cost: unitCost,
      line_total: lineTotal,
      matched_material_id: matchedMatId,
    });
  }

  const rawVatMode = clampText(parsed.vat_mode, 16).toLowerCase();
  const vatMode: 'exclusive' | 'inclusive' | 'none' =
    rawVatMode === 'exclusive' || rawVatMode === 'inclusive' || rawVatMode === 'none'
      ? rawVatMode
      : defaultVatMode;

  const rawVatRate = parseNumeric(parsed.vat_rate, vatMode === 'none' ? 0 : defaultVatRate);
  const vatRate = vatMode === 'none' ? 0 : Math.min(30, Math.max(0, round3(rawVatRate)));

  const itemsSum = round3(items.reduce((s, it) => s + it.line_total, 0));
  const subtotal = round3(Math.max(0, parseNumeric(parsed.subtotal, itemsSum)));
  const vatAmount = round3(Math.max(0, parseNumeric(parsed.vat_amount, 0)));
  const total = round3(Math.max(0, parseNumeric(parsed.total, itemsSum + (vatMode === 'exclusive' ? vatAmount : 0))));

  const rawConf = clampText(parsed.confidence, 12).toLowerCase();
  const confidence: 'high' | 'medium' | 'low' =
    rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
      ? rawConf
      : items.length > 0
        ? 'medium'
        : 'low';

  return {
    supplier_name: clampText(parsed.supplier_name, 100),
    supplier_phone: toAsciiDigits(clampText(parsed.supplier_phone, 30)),
    supplier_vat_number: toAsciiDigits(clampText(parsed.supplier_vat_number, 32)),
    invoice_number: clampText(parsed.invoice_number, 64),
    purchase_date: normalizeDate(parsed.purchase_date, todayIso),
    vat_mode: vatMode,
    vat_rate: vatRate,
    subtotal,
    vat_amount: vatAmount,
    total,
    confidence,
    notes: clampText(parsed.notes, 240),
    items,
  };
}

export async function onRequestOptions(context: PagesContext): Promise<Response> {
  if (!isAllowedOrigin(context.request)) {
    return new Response(null, { status: 403 });
  }
  const origin = context.request.headers.get('Origin') || new URL(context.request.url).origin;
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const configured = Boolean(context.env?.AI && typeof context.env.AI.run === 'function');
  const model = context.env?.AI_OCR_MODEL?.trim() || DEFAULT_OCR_PRIMARY_MODEL;
  return jsonResponse({
    ok: true,
    configured,
    model,
    provider: 'Cloudflare Workers AI Vision',
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  if (!isAllowedOrigin(context.request)) {
    return jsonResponse({ ok: false, code: 'FORBIDDEN_ORIGIN', error: 'طلب غير مصرح به.' }, 403);
  }

  const ai = context.env?.AI;
  if (!ai || typeof ai.run !== 'function') {
    return jsonResponse(
      {
        ok: false,
        code: 'AI_BINDING_MISSING',
        error:
          'لم يتم تفعيل ربط Cloudflare Workers AI بعد. تأكد من إضافة Binding باسم AI في إعدادات Cloudflare Pages ثم أعد النشر.',
      },
      503
    );
  }

  let bodyText: string;
  try {
    bodyText = await context.request.text();
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_BODY', error: 'تعذر قراءة بيانات الصورة.' }, 400);
  }

  if (bodyText.length > MAX_REQUEST_BYTES) {
    return jsonResponse(
      { ok: false, code: 'IMAGE_TOO_LARGE', error: 'حجم صورة الفاتورة كبير جداً — يرجى التقاط صورة أوضح وأصغر حجماً.' },
      413
    );
  }

  let payload: {
    imageDataUrl?: string;
    currencyCode?: string;
    vatMode?: 'exclusive' | 'inclusive' | 'none';
    vatRate?: number;
    todayIso?: string;
    knownMaterials?: KnownMaterialHint[];
    knownSuppliers?: KnownSupplierHint[];
  };
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_JSON', error: 'صيغة JSON غير صالحة.' }, 400);
  }

  const imageDataUrl = typeof payload.imageDataUrl === 'string' ? payload.imageDataUrl.trim() : '';
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(imageDataUrl)) {
    return jsonResponse(
      { ok: false, code: 'INVALID_IMAGE', error: 'يرجى رفع صورة فاتورة صالحة بصيغة JPG أو PNG أو WebP.' },
      400
    );
  }

  const knownMaterials = Array.isArray(payload.knownMaterials)
    ? payload.knownMaterials.filter((m) => m && typeof m.id === 'string' && typeof m.name === 'string')
    : [];
  const knownSuppliers = Array.isArray(payload.knownSuppliers)
    ? payload.knownSuppliers.filter((s) => s && typeof s.name === 'string')
    : [];
  const validMaterialIds = new Set(knownMaterials.map((m) => m.id));

  const currencyCode = clampText(payload.currencyCode || 'SAR', 12) || 'SAR';
  const defaultVatMode: 'exclusive' | 'inclusive' | 'none' =
    payload.vatMode === 'inclusive' || payload.vatMode === 'none' ? payload.vatMode : 'exclusive';
  const defaultVatRate = Math.min(30, Math.max(0, Number(payload.vatRate) || 15));
  const todayIso =
    typeof payload.todayIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.todayIso)
      ? payload.todayIso
      : new Date().toISOString().slice(0, 10);

  const promptText = buildOcrPrompt({
    currencyCode,
    defaultVatRate,
    knownMaterials,
    knownSuppliers,
  });

  const primaryModel = context.env?.AI_OCR_MODEL?.trim() || DEFAULT_OCR_PRIMARY_MODEL;
  const fallbackModel = context.env?.AI_OCR_FALLBACK_MODEL?.trim() || DEFAULT_OCR_FALLBACK_MODEL;

  const runVisionModel = async (modelId: string) => {
    return ai.run(modelId, {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
      max_tokens: 2048,
      temperature: 0.1,
    });
  };

  let usedModel = primaryModel;
  let rawResult: unknown;
  try {
    rawResult = await runVisionModel(primaryModel);
  } catch (primaryErr) {
    if (fallbackModel && fallbackModel !== primaryModel) {
      try {
        usedModel = fallbackModel;
        rawResult = await runVisionModel(fallbackModel);
      } catch (fallbackErr) {
        const msg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : primaryErr instanceof Error
              ? primaryErr.message
              : 'تعذر قراءة الصورة عبر Cloudflare Workers AI';
        return jsonResponse(
          {
            ok: false,
            code: 'AI_OCR_ERROR',
            error: `تعذر تحليل صورة الفاتورة: ${clampText(msg, 220)}`,
          },
          502
        );
      }
    } else {
      const msg =
        primaryErr instanceof Error
          ? primaryErr.message
          : 'تعذر قراءة الصورة عبر Cloudflare Workers AI';
      return jsonResponse(
        {
          ok: false,
          code: 'AI_OCR_ERROR',
          error: `تعذر تحليل صورة الفاتورة: ${clampText(msg, 220)}`,
        },
        502
      );
    }
  }

  const rawText = extractTextFromVisionResult(rawResult);
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    return jsonResponse(
      {
        ok: false,
        code: 'OCR_PARSE_FAILED',
        error:
          'لم يتمكن النموذج من استخراج بنود واضحة من هذه الصورة — حاول تصوير الفاتورة بإضاءة أوضح وبشكل مستقيم.',
      },
      422
    );
  }

  const invoice = normalizeOcrOutput(
    parsed,
    validMaterialIds,
    defaultVatMode,
    defaultVatRate,
    todayIso
  );

  return jsonResponse({
    ok: true,
    model: usedModel,
    invoice,
  });
}
