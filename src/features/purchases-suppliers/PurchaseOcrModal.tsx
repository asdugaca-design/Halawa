import { useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import { Modal } from '../../components/ui';
import type { Purchase, RawMaterial, Supplier, Tenant } from '../../contracts/types';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import {
  compressInvoiceImageToDataUrl,
  enrichOcrInvoiceWithCatalogAndAlerts,
  scanPurchaseInvoiceWithAi,
  type EnrichedOcrInvoice,
} from '../../services/purchaseOcr';
import { useUiStore } from '../../stores/uiStore';

interface PurchaseOcrModalProps {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  rawMaterials: RawMaterial[];
  suppliers: Supplier[];
  purchases: Purchase[];
  hasBomFeature: boolean;
  inline?: boolean;
  onApplyInvoice: (
    invoice: EnrichedOcrInvoice,
    options?: { autoCreateSupplier: boolean; autoCreateMaterials: boolean }
  ) => void | Promise<void>;
}

export function PurchaseOcrModal({
  open,
  onClose,
  tenant,
  rawMaterials,
  suppliers,
  purchases,
  hasBomFeature,
  inline = false,
  onApplyInvoice,
}: PurchaseOcrModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const tableCaptionId = useId();
  const autoSupId = useId();
  const autoMatsId = useId();
  const autoMatsHelpId = useId();

  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [usedModel, setUsedModel] = useState('');
  const [result, setResult] = useState<EnrichedOcrInvoice | null>(null);
  const [autoCreateSupplier, setAutoCreateSupplier] = useState(true);
  const [autoCreateMaterials, setAutoCreateMaterials] = useState(true);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setPreviewUrl('');
      setScanning(false);
      setErrorMsg('');
      setUsedModel('');
      setResult(null);
      setAutoCreateSupplier(true);
      setAutoCreateMaterials(true);
      setApplying(false);
    }
  }, [open]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const processFile = async (file: File) => {
    abortRef.current?.abort();
    setErrorMsg('');
    setResult(null);
    setScanning(true);

    try {
      const compressedDataUrl = await compressInvoiceImageToDataUrl(file);
      setPreviewUrl(compressedDataUrl);

      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const scanRes = await scanPurchaseInvoiceWithAi({
        imageDataUrl: compressedDataUrl,
        currencyCode: tenant.currency_code,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        todayIso: toLocalDateIso(),
        rawMaterials: hasBomFeature ? rawMaterials : [],
        suppliers,
        signal: ctrl.signal,
      });

      if (!scanRes.ok) {
        setErrorMsg(scanRes.error);
        return;
      }

      const enriched = enrichOcrInvoiceWithCatalogAndAlerts({
        invoice: scanRes.invoice,
        rawMaterials: hasBomFeature ? rawMaterials : [],
        suppliers,
        purchases,
        decimals: dec,
      });
      setUsedModel(scanRes.model);
      setResult(enriched);
      if (enriched.items.length === 0) {
        setErrorMsg(
          enriched.notes ||
            'لم يتم اكتشاف بنود واضحة في الصورة — تأكد من وضوح الفاتورة وأعد المحاولة.'
        );
      } else if (enriched.priceIncreaseCount > 0) {
        showToast(
          `⚠️ تنبيه أسعار: تم رصد ارتفاع سعر في ${enriched.priceIncreaseCount} بند عن آخر شراء!`,
          'amber'
        );
      } else {
        const newNote =
          hasBomFeature && enriched.unmatchedItemsCount > 0
            ? ` (بينها ${enriched.unmatchedItemsCount} صنف جديد سيُضاف تلقائياً للمخزون)`
            : '';
        showToast(`✅ تم استخراج ${enriched.items.length} بند من الفاتورة بنجاح${newNote}`, 'forest');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر معالجة صورة الفاتورة.');
    } finally {
      setScanning(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void processFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          void processFile(file);
          break;
        }
      }
    }
  };

  const handleReScan = async () => {
    if (!previewUrl || scanning) return;
    setErrorMsg('');
    setScanning(true);
    try {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const scanRes = await scanPurchaseInvoiceWithAi({
        imageDataUrl: previewUrl,
        currencyCode: tenant.currency_code,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        todayIso: toLocalDateIso(),
        rawMaterials: hasBomFeature ? rawMaterials : [],
        suppliers,
        signal: ctrl.signal,
      });
      if (!scanRes.ok) {
        setErrorMsg(scanRes.error);
        return;
      }
      const enriched = enrichOcrInvoiceWithCatalogAndAlerts({
        invoice: scanRes.invoice,
        rawMaterials: hasBomFeature ? rawMaterials : [],
        suppliers,
        purchases,
        decimals: dec,
      });
      setUsedModel(scanRes.model);
      setResult(enriched);
    } finally {
      setScanning(false);
    }
  };

  if (!open) return null;

  const content = (
    <div className="space-y-4 text-xs" onPaste={handlePaste}>
        {/* Hidden File Inputs */}
        <input name="purchase_ocr_modal_file_1"
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileChange}
          className="visually-hidden"
          aria-label="تصوير الفاتورة بالكاميرا"
        />
        <input name="purchase_ocr_modal_file_2"
          ref={galleryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handleFileChange}
          className="visually-hidden"
          aria-label="اختيار صورة فاتورة من الجهاز"
        />

        {/* Dropzone / Action Buttons */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          className="bg-stoneBg border-2 border-dashed border-gray-300 rounded-2xl p-4 text-center space-y-3 hover:border-forest transition-colors"
        >
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={scanning}
              onClick={() => cameraInputRef.current?.click()}
              className="btn btn-primary btn-md"
            >
              📸 تصوير الفاتورة بالكاميرا
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => galleryInputRef.current?.click()}
              className="btn btn-secondary btn-md"
            >
              🖼️ رفع صورة فاتورة
            </button>
            {previewUrl && !scanning && (
              <button type="button" onClick={() => void handleReScan()} className="btn btn-soft btn-md">
                🔄 إعادة القراءة
              </button>
            )}
          </div>
          <p className="text-[11px] text-gray-600 font-semibold">
            يدعم الفواتير العربية والإنجليزية • يمكنك أيضاً سحب الصورة وإفلاتها هنا أو لصقها بـ Ctrl+V
          </p>
        </div>

        {/* Preview + Live Scan Progress */}
        {previewUrl && (
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
            <div className="sm:col-span-4 bg-white border border-gray-200 rounded-2xl p-2">
              <img
                src={previewUrl}
                alt="معاينة فاتورة المشتريات المرفوعة"
                className="w-full max-h-56 object-contain rounded-xl bg-stoneBg"
              />
            </div>

            <div className="sm:col-span-8 space-y-2.5">
              {scanning && (
                <div
                  role="status"
                  aria-live="polite"
                  className="bg-forest-soft border border-forest/20 rounded-2xl p-4 space-y-2 text-forest"
                >
                  <p className="font-extrabold text-sm">
                    ✨ جاري قراءة الفاتورة وتحليل البنود ومقارنة الأسعار...
                  </p>
                  <p className="text-[11px] font-semibold opacity-90">
                    يستخدم نموذج Cloudflare Workers AI Vision لاستخراج المورد والكميات وأسعار الوحدات وربطها بموادك الخام.
                  </p>
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="btn btn-ghost btn-sm"
                  >
                    إلغاء المسح
                  </button>
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="bg-rose-50 border border-rose-200 rounded-2xl p-3.5 text-rose-800 space-y-1"
                >
                  <p className="font-extrabold">⚠️ {errorMsg}</p>
                </div>
              )}

              {result && !scanning && (
                <div className="bg-white border border-gray-200 rounded-2xl p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-extrabold text-sm text-gray-900">
                      🧾 {result.supplier_name || 'مورد غير محدد بالصورة'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          result.confidence === 'high'
                            ? 'bg-emerald-100 text-emerald-800'
                            : result.confidence === 'medium'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {result.confidence === 'high'
                          ? '✓ دقة عالية'
                          : result.confidence === 'medium'
                            ? 'ℹ️ راجع الأرقام'
                            : '⚠️ دقة منخفضة'}
                      </span>
                      {result.matched_supplier_id && (
                        <span className="px-2 py-0.5 rounded-full bg-forest-soft text-forest text-[10px] font-extrabold">
                          🤝 مورد مطابق
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] bg-stoneBg rounded-xl p-2.5">
                    <div>
                      <span className="text-gray-500 block">التاريخ:</span>
                      <strong className="font-mono text-gray-900">{result.purchase_date}</strong>
                    </div>
                    <div>
                      <span className="text-gray-500 block">الضريبة:</span>
                      <strong className="text-gray-900">
                        {result.vat_mode === 'none'
                          ? 'بدون ضريبة'
                          : `${result.vat_mode === 'inclusive' ? 'شاملة' : 'تُضاف'} (${result.vat_rate}%)`}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-500 block">الإجمالي المقروء:</span>
                      <strong className="text-forest font-black">{fmt(result.total)}</strong>
                    </div>
                  </div>

                  {result.notes && (
                    <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-1.5 font-semibold">
                      📝 ملاحظة النموذج: {result.notes}
                    </p>
                  )}
                  {!result.matched_supplier_id && result.supplier_name.trim() && (
                    <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-2.5 flex items-start gap-2 text-[11px] text-indigo-950">
                      <input
                        id={autoSupId}
                        name="auto_create_supplier"
                        type="checkbox"
                        checked={autoCreateSupplier}
                        onChange={(e) => setAutoCreateSupplier(e.target.checked)}
                        className="w-4 h-4 mt-0.5 accent-forest rounded shrink-0"
                      />
                      <label htmlFor={autoSupId} className="cursor-pointer font-bold leading-relaxed">
                        🤝 إضافة المورد الجديد تلقائياً إلى قائمة الموردين: <strong>«{result.supplier_name}»</strong>
                        {result.supplier_phone || result.supplier_vat_number ? (
                          <span className="block text-[10px] font-mono text-indigo-800 mt-0.5">
                            {[
                              result.supplier_phone ? `جوال: ${result.supplier_phone}` : '',
                              result.supplier_vat_number ? `ضريبي: ${result.supplier_vat_number}` : '',
                            ]
                              .filter(Boolean)
                              .join(' • ')}
                          </span>
                        ) : null}
                      </label>
                    </div>
                  )}
                  {hasBomFeature && result.unmatchedItemNames.length > 0 && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 flex items-start gap-2 text-[11px] text-emerald-950">
                      <input
                        id={autoMatsId}
                        name="auto_create_materials"
                        type="checkbox"
                        checked={autoCreateMaterials}
                        aria-describedby={autoMatsHelpId}
                        onChange={(e) => setAutoCreateMaterials(e.target.checked)}
                        className="w-4 h-4 mt-0.5 accent-forest rounded shrink-0"
                      />
                      <div className="space-y-0.5">
                        <label htmlFor={autoMatsId} className="cursor-pointer font-extrabold leading-relaxed block">
                          ✨ إضافة الأصناف الجديدة غير المسجّلة تلقائياً للمخزون ({result.unmatchedItemNames.length} صنف):{' '}
                          <span className="text-forest">«{result.unmatchedItemNames.join('، ')}»</span>
                        </label>
                        <p id={autoMatsHelpId} className="text-[10px] text-emerald-800 font-semibold">
                          الأصناف الموجودة مسبقاً مربوطة تلقائياً، والأصناف الجديدة ستُضاف كمواد خام بالمخزون مع كميتها وسعرها بمجرد اعتماد الفاتورة.
                        </p>
                      </div>
                    </div>
                  )}
                  {usedModel && (
                    <p className="text-[10px] text-gray-400 font-mono" dir="ltr">
                      Model: {usedModel}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Price Increase Alert Summary */}
        {result && result.priceIncreaseCount > 0 && !scanning && (
          <div
            role="alert"
            className="bg-amber-50 border border-amber-300 rounded-2xl p-3 text-amber-950 flex items-center gap-2 font-extrabold"
          >
            <span className="text-base">🚨</span>
            <span>
              تنبيه ارتفاع الأسعار: ارتفع سعر {result.priceIncreaseCount} بند في هذه الفاتورة عن آخر سعر شراء مسجّل! راجع البنود المميزة باللون الأحمر أدناه.
            </span>
          </div>
        )}

        {/* Extracted Items Table */}
        {result && result.items.length > 0 && !scanning && (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="overflow-x-auto border border-gray-200 rounded-2xl"
          >
            <table className="w-full text-right border-collapse text-xs">
              <caption id={tableCaptionId} className="visually-hidden">
                جدول بنود فاتورة المشتريات المستخرجة بالذكاء الاصطناعي
              </caption>
              <thead>
                <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-2.5 px-3">الصنف والربط بالمخزون</th>
                  <th scope="col" className="py-2.5 px-2.5 text-center">الكمية / الوحدة</th>
                  <th scope="col" className="py-2.5 px-2.5">سعر الوحدة</th>
                  <th scope="col" className="py-2.5 px-2.5">الإجمالي</th>
                  <th scope="col" className="py-2.5 px-3">مقارنة آخر سعر</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {result.items.map((item, idx) => {
                  const linkedMat = item.matched_material_id
                    ? rawMaterials.find((m) => m.id === item.matched_material_id)
                    : null;
                  const pa = item.priceAlert;
                  return (
                    <tr
                      key={`${item.name}_${idx}`}
                      className={pa.status === 'increase' ? 'bg-rose-50/50' : 'hover:bg-stoneBg/50'}
                    >
                      <th scope="row" className="py-2.5 px-3 font-extrabold text-gray-900 text-right">
                        <div>{item.name}</div>
                        {linkedMat ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-forest-soft text-forest text-[10px] font-bold">
                            📦 موجود ومربوط بـ: {linkedMat.name} ({linkedMat.unit})
                          </span>
                        ) : hasBomFeature && autoCreateMaterials ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-200 text-[10px] font-extrabold">
                            ✨ صنف جديد — سيُضاف تلقائياً للمخزون
                          </span>
                        ) : hasBomFeature ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-[10px] font-bold">
                            — غير مربوط بالمخزون (يمكنك اختياره لاحقاً)
                          </span>
                        ) : null}
                      </th>
                      <td className="py-2.5 px-2.5 text-center whitespace-nowrap font-bold">
                        {item.qty} {item.unit}
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap font-extrabold text-forest">
                        {fmt(item.unit_cost)}
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap font-bold">
                        {fmt(item.line_total)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {pa.status === 'increase' ? (
                          <span className="inline-block px-2 py-0.5 rounded-lg bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-extrabold">
                            ⚠️ +{pa.changePct}% (كان {fmt(pa.previousUnitCost || 0)})
                          </span>
                        ) : pa.status === 'decrease' ? (
                          <span className="inline-block px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-extrabold">
                            ✅ {pa.changePct}% (كان {fmt(pa.previousUnitCost || 0)})
                          </span>
                        ) : pa.status === 'same' ? (
                          <span className="text-[10px] font-bold text-gray-500">
                            ✓ نفس السعر ({fmt(pa.previousUnitCost || 0)})
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold text-gray-400">أول تسجيل</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer Buttons */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {result && result.items.length > 0 && !scanning && (
            <button
              type="button"
              disabled={applying}
              onClick={async () => {
                if (applying) return;
                setApplying(true);
                try {
                  await onApplyInvoice(result, {
                    autoCreateSupplier: Boolean(
                      autoCreateSupplier && !result.matched_supplier_id && result.supplier_name.trim()
                    ),
                    autoCreateMaterials: Boolean(hasBomFeature && autoCreateMaterials),
                  });
                  onClose();
                } finally {
                  setApplying(false);
                }
              }}
              className="btn btn-primary btn-md flex-1"
            >
              {applying
                ? '⏳ جاري تجهيز المورد والأصناف وتعبئة الفاتورة...'
                : hasBomFeature && autoCreateMaterials && result.unmatchedItemNames.length > 0
                  ? `✅ تعبئة الفاتورة (${result.items.length} بند • +${result.unmatchedItemNames.length} صنف جديد تلقائياً)`
                  : `✅ تعبئة الفاتورة (${result.items.length} بند) في نموذج المشتريات للمراجعة والاعتماد`}
            </button>
          )}
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md">
            إغلاق
          </button>
        </div>
      </div>
  );

  if (inline) {
    return (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
              📷 تصوير فاتورة المشتريات واستخراج الأصناف تلقائياً
            </h2>
            <p className="text-xs text-gray-500">
              صوّر الفاتورة أو ارفعها لربط الأصناف الموجودة وإضافة الأصناف الجديدة تلقائياً إلى مخزون المعمل
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn btn-secondary btn-sm">
            ← إغلاق الماسح
          </button>
        </div>
        {content}
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="📷 تصوير فاتورة المشتريات واستخراج الأصناف تلقائياً"
      subtitle="صوّر الفاتورة أو ارفعها لربط الأصناف الموجودة وإضافة الأصناف الجديدة تلقائياً إلى مخزون المعمل"
      maxWidthClass="max-w-3xl"
    >
      {content}
    </Modal>
  );
}
