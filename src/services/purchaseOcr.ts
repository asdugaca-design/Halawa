import type { VatMode } from '../contracts/constants';
import type { Purchase, RawMaterial, Supplier } from '../contracts/types';
import { getPurchaseToMaterialUnitFactor } from '../stores/financeStore';
import { roundMoney } from './mathEngine';

export interface OcrExtractedItem {
  name: string;
  unit: string;
  qty: number;
  unit_cost: number;
  line_total: number;
  matched_material_id: string | null;
}

export interface OcrExtractedInvoice {
  supplier_name: string;
  supplier_phone: string;
  supplier_vat_number: string;
  invoice_number: string;
  purchase_date: string;
  vat_mode: VatMode;
  vat_rate: number;
  subtotal: number;
  vat_amount: number;
  total: number;
  confidence: 'high' | 'medium' | 'low';
  notes: string;
  items: OcrExtractedItem[];
}

export interface PurchasePriceAlert {
  status: 'increase' | 'decrease' | 'same' | 'new';
  previousUnitCost: number | null;
  previousDate: string | null;
  previousSupplier: string | null;
  diffAmount: number;
  changePct: number;
}

export interface EnrichedOcrItem extends OcrExtractedItem {
  priceAlert: PurchasePriceAlert;
}

export interface EnrichedOcrInvoice extends Omit<OcrExtractedInvoice, 'items'> {
  matched_supplier_id: string | null;
  items: EnrichedOcrItem[];
  priceIncreaseCount: number;
}

export function normalizeArabicTextForMatch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fuzzy-matches an OCR item name to the closest raw material in the tenant's catalog.
 */
export function matchRawMaterialByName(
  itemName: string,
  materials: RawMaterial[]
): RawMaterial | null {
  const q = normalizeArabicTextForMatch(itemName);
  if (!q || materials.length === 0) return null;

  const exact = materials.find((m) => normalizeArabicTextForMatch(m.name) === q);
  if (exact) return exact;

  const qTokens = q.split(' ').filter((t) => t.length >= 2);
  let best: { mat: RawMaterial; score: number } | null = null;

  for (const m of materials) {
    const mn = normalizeArabicTextForMatch(m.name);
    if (!mn) continue;
    let score = 0;
    if (mn.includes(q) || q.includes(mn)) {
      score += 85;
    }
    const mTokens = mn.split(' ').filter((t) => t.length >= 2);
    let overlap = 0;
    for (const qt of qTokens) {
      if (mTokens.some((mt) => mt === qt || mt.includes(qt) || qt.includes(mt))) {
        overlap += 1;
      }
    }
    if (qTokens.length > 0 && overlap > 0) {
      score += Math.round((overlap / Math.max(qTokens.length, mTokens.length)) * 70);
    }
    if (score >= 45 && (!best || score > best.score)) {
      best = { mat: m, score };
    }
  }

  return best ? best.mat : null;
}

export function matchSupplierByName(
  supplierName: string,
  suppliers: Supplier[]
): Supplier | null {
  const q = normalizeArabicTextForMatch(supplierName);
  if (!q || suppliers.length === 0) return null;
  const exact = suppliers.find((s) => normalizeArabicTextForMatch(s.name) === q);
  if (exact) return exact;
  return (
    suppliers.find((s) => {
      const sn = normalizeArabicTextForMatch(s.name);
      return sn && (sn.includes(q) || q.includes(sn));
    }) || null
  );
}

/**
 * Evaluates whether a purchase item's unit_cost increased/decreased compared to the most recent
 * historical purchase (or fallback rawMaterial.unit_cost), normalizing units (e.g. g vs kg).
 */
export function evaluatePurchaseItemPriceAlert(params: {
  name: string;
  unit: string;
  unitCost: number;
  linkedMaterialId: string | null;
  purchases: Purchase[];
  rawMaterials: RawMaterial[];
  decimals?: number;
  thresholdPct?: number;
}): PurchasePriceAlert {
  const dec = params.decimals ?? 2;
  const thresholdPct = params.thresholdPct ?? 2;
  const currentCost = Number(params.unitCost) || 0;

  if (currentCost <= 0) {
    return {
      status: 'new',
      previousUnitCost: null,
      previousDate: null,
      previousSupplier: null,
      diffAmount: 0,
      changePct: 0,
    };
  }

  const normName = normalizeArabicTextForMatch(params.name);
  const sortedPurchases = [...params.purchases].sort(
    (a, b) =>
      b.purchase_date.localeCompare(a.purchase_date) || b.created_at.localeCompare(a.created_at)
  );

  let prevCostComparable: number | null = null;
  let prevDate: string | null = null;
  let prevSupplier: string | null = null;

  for (const pur of sortedPurchases) {
    for (const histItem of pur.items || []) {
      const histCost = Number(histItem.unit_cost) || 0;
      if (histCost <= 0) continue;

      const byMat = Boolean(
        params.linkedMaterialId &&
          histItem.linked_material_id &&
          histItem.linked_material_id === params.linkedMaterialId
      );
      const byName = Boolean(
        normName && normalizeArabicTextForMatch(histItem.name) === normName
      );
      if (!byMat && !byName) continue;

      // Convert historical unit cost into the current item's unit scale
      const factor = getPurchaseToMaterialUnitFactor(params.unit, histItem.unit);
      prevCostComparable = roundMoney(histCost * factor, Math.max(dec, 3));
      prevDate = pur.purchase_date;
      prevSupplier = pur.supplier_name;
      break;
    }
    if (prevCostComparable !== null) break;
  }

  // Fallback to current RawMaterial.unit_cost when no historical purchase exists yet
  if (prevCostComparable === null && params.linkedMaterialId) {
    const mat = params.rawMaterials.find((m) => m.id === params.linkedMaterialId);
    if (mat && (Number(mat.unit_cost) || 0) > 0) {
      const factor = getPurchaseToMaterialUnitFactor(params.unit, mat.unit);
      prevCostComparable = roundMoney((Number(mat.unit_cost) || 0) * factor, Math.max(dec, 3));
      prevDate = mat.updated_at ? mat.updated_at.slice(0, 10) : null;
      prevSupplier = 'تكلفة المخزون الحالية';
    }
  }

  if (prevCostComparable === null || prevCostComparable <= 0) {
    return {
      status: 'new',
      previousUnitCost: null,
      previousDate: null,
      previousSupplier: null,
      diffAmount: 0,
      changePct: 0,
    };
  }

  const diffAmount = roundMoney(currentCost - prevCostComparable, dec);
  const changePct = roundMoney(((currentCost - prevCostComparable) / prevCostComparable) * 100, 1);

  const status: PurchasePriceAlert['status'] =
    changePct >= thresholdPct
      ? 'increase'
      : changePct <= -thresholdPct
        ? 'decrease'
        : 'same';

  return {
    status,
    previousUnitCost: roundMoney(prevCostComparable, dec),
    previousDate: prevDate,
    previousSupplier: prevSupplier,
    diffAmount,
    changePct,
  };
}

export function enrichOcrInvoiceWithCatalogAndAlerts(params: {
  invoice: OcrExtractedInvoice;
  rawMaterials: RawMaterial[];
  suppliers: Supplier[];
  purchases: Purchase[];
  decimals?: number;
}): EnrichedOcrInvoice {
  const dec = params.decimals ?? 2;
  const matchedSup = matchSupplierByName(params.invoice.supplier_name, params.suppliers);

  let priceIncreaseCount = 0;
  const enrichedItems: EnrichedOcrItem[] = (params.invoice.items || []).map((item) => {
    const linkedMat =
      (item.matched_material_id
        ? params.rawMaterials.find((m) => m.id === item.matched_material_id) || null
        : null) || matchRawMaterialByName(item.name, params.rawMaterials);

    const priceAlert = evaluatePurchaseItemPriceAlert({
      name: item.name,
      unit: item.unit || linkedMat?.unit || 'حبة',
      unitCost: item.unit_cost,
      linkedMaterialId: linkedMat?.id || null,
      purchases: params.purchases,
      rawMaterials: params.rawMaterials,
      decimals: dec,
    });
    if (priceAlert.status === 'increase') priceIncreaseCount += 1;

    return {
      ...item,
      unit: item.unit || linkedMat?.unit || 'حبة',
      matched_material_id: linkedMat?.id || null,
      priceAlert,
    };
  });

  return {
    ...params.invoice,
    matched_supplier_id: matchedSup?.id || null,
    items: enrichedItems,
    priceIncreaseCount,
  };
}

/**
 * Compresses a camera or gallery invoice photo on-device to crisp max-1600px JPEG Data URL
 * so mobile uploads to /api/ai-ocr stay fast (~150-450 KB) while keeping Arabic text sharp.
 */
export async function compressInvoiceImageToDataUrl(
  file: File,
  maxDimension = 1600,
  quality = 0.84
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('يرجى اختيار ملف صورة صالح (JPG / PNG / WebP).');
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.onload = () => {
      const srcUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!srcUrl) {
        reject(new Error('ملف الصورة فارغ.'));
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('تعذر فك ترميز الصورة — جرب صورة أخرى.'));
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(srcUrl);
          return;
        }
        const scale = Math.min(1, maxDimension / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(srcUrl);
          return;
        }
        try {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl);
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      };
      img.src = srcUrl;
    };
    reader.readAsDataURL(file);
  });
}

export async function scanPurchaseInvoiceWithAi(params: {
  imageDataUrl: string;
  currencyCode: string;
  vatMode: VatMode;
  vatRate: number;
  todayIso: string;
  rawMaterials: RawMaterial[];
  suppliers: Supplier[];
  signal?: AbortSignal;
}): Promise<{ ok: true; model: string; invoice: OcrExtractedInvoice } | { ok: false; error: string; code?: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      code: 'OFFLINE',
      error: 'قراءة الفواتير بالذكاء الاصطناعي تتطلب اتصالاً بالإنترنت (Cloudflare Workers AI).',
    };
  }

  try {
    const res = await fetch('/api/ai-ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: params.signal,
      body: JSON.stringify({
        imageDataUrl: params.imageDataUrl,
        currencyCode: params.currencyCode,
        vatMode: params.vatMode,
        vatRate: params.vatRate,
        todayIso: params.todayIso,
        knownMaterials: params.rawMaterials.slice(0, 70).map((m) => ({
          id: m.id,
          name: m.name,
          unit: m.unit,
        })),
        knownSuppliers: params.suppliers.slice(0, 40).map((s) => ({
          id: s.id,
          name: s.name,
        })),
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      model?: string;
      invoice?: OcrExtractedInvoice;
      error?: string;
      code?: string;
    } | null;

    if (!res.ok || !data?.ok || !data.invoice) {
      return {
        ok: false,
        code: data?.code || `HTTP_${res.status}`,
        error:
          data?.error ||
          (res.status === 404
            ? 'خدمة OCR تعمل على Cloudflare Pages المنشور (تأكد من وجود ربط Workers AI).'
            : `تعذر قراءة الفاتورة (رمز ${res.status}).`),
      };
    }

    return {
      ok: true,
      model: data.model || 'Cloudflare Workers AI Vision',
      invoice: data.invoice,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, code: 'ABORTED', error: 'تم إلغاء عملية المسح.' };
    }
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: 'تعذر الاتصال بخدمة قراءة الفواتير الذكية — تحقق من الاتصال بالإنترنت.',
    };
  }
}
