import { useEffect, useId, useMemo, useState } from 'react';
import { Modal } from '../../components/ui';
import type { Product, ProductionBatch, Tenant } from '../../contracts/types';
import { toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import {
  computeExpiryDateFromShelfLife,
  dispatchThermalLabel,
  LABEL_SIZE_SPECS,
  NET_WEIGHT_PRESETS,
  normalizeAllergensToArabic,
  renderBarcodeToDataUrl,
  SHELF_LIFE_DAY_PRESETS,
  SWEETS_ALLERGEN_PRESETS,
  type LabelBarcodeType,
  type LabelSizePreset,
  type SweetLabelPayload,
} from '../../services/labelPrinter';
import { formatMoney } from '../../services/mathEngine';
import { getTauriBridge, isTauriDesktop } from '../../services/tauriBridge';
import { useUiStore } from '../../stores/uiStore';

interface LabelStudioModalProps {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  product?: Product | null;
  batch?: ProductionBatch | null;
}

export function LabelStudioModal({
  open,
  onClose,
  tenant,
  product,
  batch,
}: LabelStudioModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const formHeadingId = useId();
  const todayIso = toLocalDateIso();

  const [productNameAr, setProductNameAr] = useState('');
  const [priceText, setPriceText] = useState('');
  const [barcodeValue, setBarcodeValue] = useState('');
  const [barcodeType, setBarcodeType] = useState<LabelBarcodeType>('code128');
  const [productionDate, setProductionDate] = useState(todayIso);
  const [shelfLifeDays, setShelfLifeDays] = useState(7);
  const [expiryDate, setExpiryDate] = useState(() => computeExpiryDateFromShelfLife(todayIso, 7));
  const [netWeightText, setNetWeightText] = useState('500 جم');
  const [batchCode, setBatchCode] = useState('');
  const [calories, setCalories] = useState<string>('');
  const [allergens, setAllergens] = useState<string[]>(['فستق / مكسرات', 'جلوتين (قمح)']);
  const [ingredientsNote, setIngredientsNote] = useState('');
  const [sizePreset, setSizePreset] = useState<LabelSizePreset>('50x30');
  const [copies, setCopies] = useState('10');
  const [barcodeImg, setBarcodeImg] = useState('');
  const [normalizedCode, setNormalizedCode] = useState('');
  const [printing, setPrinting] = useState(false);

  // Tauri native printers list when running on Windows Desktop
  const inTauri = isTauriDesktop();
  const [systemPrinters, setSystemPrinters] = useState<string[]>([]);
  const [selectedSystemPrinter, setSelectedSystemPrinter] = useState('');
  const [rawLang, setRawLang] = useState<'tspl' | 'zpl'>('tspl');

  useEffect(() => {
    if (!open) return;
    const baseName = batch?.product_name || product?.name_ar || 'بقلاوة فستق ملكي';
    const baseProdDate = batch?.production_date || todayIso;
    const basePrice =
      product && product.price > 0
        ? formatMoney(product.price, tenant.currency_code, tenant.currency_symbol)
        : formatMoney(0, tenant.currency_code, tenant.currency_symbol);
    const rawCode =
      product?.barcode?.trim() ||
      `HLW-${(product?.id || batch?.id || '1001').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase()}`;

    setProductNameAr(baseName);
    setPriceText(basePrice);
    setBarcodeValue(rawCode);
    setBarcodeType(/^\d{12,13}$/.test(rawCode) ? 'ean13' : 'code128');
    setProductionDate(baseProdDate);
    setShelfLifeDays(7);
    setExpiryDate(computeExpiryDateFromShelfLife(baseProdDate, 7));
    setNetWeightText(batch ? `1 ${batch.unit}` : '500 جم');
    setBatchCode(batch ? `B-${baseProdDate.replace(/-/g, '').slice(2)}` : '');
    setCalories(product?.calories ? String(product.calories) : '');
    const normalizedAllergens = normalizeAllergensToArabic(product?.allergens);
    setAllergens(
      normalizedAllergens.length > 0
        ? normalizedAllergens
        : ['فستق / مكسرات', 'جلوتين (قمح)']
    );
    setIngredientsNote('');
    setCopies(batch ? String(Math.max(1, Math.min(200, Math.round(batch.actual_qty || 10)))) : '10');

    if (inTauri) {
      void getTauriBridge()
        .listSystemPrinters()
        .then((list) => {
          setSystemPrinters(list);
          if (list.length > 0 && !selectedSystemPrinter) setSelectedSystemPrinter(list[0]);
        })
        .catch(() => undefined);
    }
  }, [open, product, batch, tenant.currency_code, tenant.currency_symbol, todayIso, inTauri]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void renderBarcodeToDataUrl(barcodeValue, barcodeType)
      .then(({ dataUrl, normalizedText }) => {
        if (!cancelled) {
          setBarcodeImg(dataUrl);
          setNormalizedCode(normalizedText);
        }
      })
      .catch(() => {
        if (!cancelled) setBarcodeImg('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, barcodeValue, barcodeType]);

  const safeCopies = Math.max(1, Math.min(200, Math.floor(Number(copies) || 1)));
  const spec = LABEL_SIZE_SPECS[sizePreset];

  const payload: SweetLabelPayload = useMemo(
    () => ({
      storeName: tenant.name_ar,
      productNameAr: productNameAr.trim() || 'منتج حلويات',
      priceText: priceText.trim(),
      barcodeValue: normalizedCode || barcodeValue,
      barcodeType,
      productionDate,
      expiryDate,
      netWeightText: netWeightText.trim(),
      batchCode: batchCode.trim(),
      calories: Number(calories) > 0 ? Number(calories) : null,
      allergens,
      ingredientsNote,
      copies: safeCopies,
      sizePreset,
    }),
    [
      tenant.name_ar,
      productNameAr,
      priceText,
      normalizedCode,
      barcodeValue,
      barcodeType,
      productionDate,
      expiryDate,
      netWeightText,
      batchCode,
      calories,
      allergens,
      ingredientsNote,
      safeCopies,
      sizePreset,
    ]
  );

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleDirectDispatch = async (
    target: 'webusb_tspl' | 'webusb_zpl' | 'tauri_usb' | 'download_tspl' | 'download_zpl'
  ) => {
    if (printing) return;
    setPrinting(true);
    try {
      const res = await dispatchThermalLabel({
        payload,
        barcodeDataUrl: barcodeImg,
        target,
        tauriPrinterName: selectedSystemPrinter,
        rawLang,
      });
      showToast(res.message, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إرسال الملصق للطابعة', 'rose');
    } finally {
      setPrinting(false);
    }
  };

  const handleBrowserPrint = () => {
    triggerElementPrint('printable-sweet-label-sheet', 'print-thermal-58');
  };

  return (
    <Modal
      open={open}
      onClose={() => !printing && onClose()}
      busy={printing}
      title="🏷️ استوديو طباعة ملصقات العلب الحرارية (Stickers)"
      subtitle="طباعة باركود + تاريخ الإنتاج والانتهاء + الوزن ومسببات الحساسية لطابعات Xprinter / TSC / Zebra / المتصفح"
      maxWidthClass="max-w-3xl"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-sm">
        {/* Form Controls */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleBrowserPrint();
          }}
          aria-labelledby={formHeadingId}
          className="lg:col-span-7 space-y-3"
        >
          <h2 id={formHeadingId} className="sr-only">
            إعدادات ملصق علبة الحلويات
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="lbl-prod-name" className="block text-xs font-extrabold text-gray-700 mb-1">
                اسم الصنف على العلبة *
              </label>
              <input
                id="lbl-prod-name"
                name="product_name_ar"
                type="text"
                required
                value={productNameAr}
                onChange={(e) => setProductNameAr(e.target.value)}
                className="w-full min-h-[42px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>

            <div>
              <label htmlFor="lbl-price" className="block text-xs font-extrabold text-gray-700 mb-1">
                السعر المطبوع
              </label>
              <input
                id="lbl-price"
                name="price_text"
                type="text"
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                className="w-full min-h-[42px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-extrabold text-forest"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="lbl-size" className="block text-xs font-extrabold text-gray-700 mb-1">
                مقاس الستيكر
              </label>
              <select
                id="lbl-size"
                name="size_preset"
                value={sizePreset}
                onChange={(e) => setSizePreset(e.target.value as LabelSizePreset)}
                className="w-full min-h-[42px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl text-xs font-bold"
              >
                {Object.values(LABEL_SIZE_SPECS).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="lbl-weight" className="block text-xs font-extrabold text-gray-700 mb-1">
                الوزن الصافي
              </label>
              <input
                id="lbl-weight"
                name="net_weight"
                type="text"
                value={netWeightText}
                onChange={(e) => setNetWeightText(e.target.value)}
                className="w-full min-h-[42px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl text-sm font-bold"
              />
            </div>

            <div>
              <label htmlFor="lbl-copies" className="block text-xs font-extrabold text-gray-700 mb-1">
                عدد الملصقات
              </label>
              <input
                id="lbl-copies"
                name="copies"
                type="number"
                inputMode="numeric"
                min="1"
                max="200"
                dir="ltr"
                value={copies}
                onChange={(e) => setCopies(e.target.value)}
                className="w-full min-h-[42px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl text-base font-extrabold text-center"
              />
            </div>
          </div>

          {/* Quick Weight Pills */}
          <div className="flex flex-wrap gap-1">
            {NET_WEIGHT_PRESETS.map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setNetWeightText(w)}
                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                  netWeightText === w
                    ? 'bg-forest text-white border-forest'
                    : 'bg-stoneBg text-gray-700 border-gray-200'
                }`}
              >
                {w}
              </button>
            ))}
          </div>

          {/* Production & Expiry Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="lbl-mfg" className="block text-xs font-extrabold text-gray-700 mb-1">
                تاريخ الإنتاج *
              </label>
              <input
                id="lbl-mfg"
                name="production_date"
                type="date"
                required
                value={productionDate}
                onChange={(e) => {
                  setProductionDate(e.target.value);
                  setExpiryDate(computeExpiryDateFromShelfLife(e.target.value, shelfLifeDays));
                }}
                className="w-full min-h-[42px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-sm font-bold"
              />
            </div>

            <div>
              <label htmlFor="lbl-exp" className="block text-xs font-extrabold text-gray-700 mb-1">
                تاريخ الانتهاء *
              </label>
              <input
                id="lbl-exp"
                name="expiry_date"
                type="date"
                required
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full min-h-[42px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-sm font-extrabold text-rose-700"
              />
            </div>
          </div>

          {/* Shelf-Life Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-gray-500">مدة الصلاحية:</span>
            {SHELF_LIFE_DAY_PRESETS.map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => {
                  setShelfLifeDays(days);
                  setExpiryDate(computeExpiryDateFromShelfLife(productionDate, days));
                }}
                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                  shelfLifeDays === days
                    ? 'bg-amberAccent text-white border-amberAccent'
                    : 'bg-stoneBg text-gray-700 border-gray-200'
                }`}
              >
                {days} يوم
              </button>
            ))}
          </div>

          {/* Barcode Settings */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-2">
              <label htmlFor="lbl-barcode" className="block text-xs font-extrabold text-gray-700 mb-1">
                قيمة الباركود / SKU
              </label>
              <input
                id="lbl-barcode"
                name="barcode_value"
                type="text"
                dir="ltr"
                value={barcodeValue}
                onChange={(e) => setBarcodeValue(e.target.value)}
                className="w-full min-h-[42px] px-3 bg-stoneBg border border-gray-300 rounded-xl font-mono text-sm font-bold"
              />
            </div>

            <div>
              <label htmlFor="lbl-btype" className="block text-xs font-extrabold text-gray-700 mb-1">
                نوع الباركود
              </label>
              <select
                id="lbl-btype"
                name="barcode_type"
                value={barcodeType}
                onChange={(e) => setBarcodeType(e.target.value as LabelBarcodeType)}
                className="w-full min-h-[42px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl text-xs font-bold"
              >
                <option value="code128">Code128 (مرن)</option>
                <option value="ean13">EAN-13 (أرقام)</option>
                <option value="qrcode">QR Code</option>
              </select>
            </div>
          </div>

          {/* Allergens */}
          <fieldset className="rounded-xl border border-gray-200 p-2.5">
            <legend className="text-xs font-extrabold text-gray-700 px-1">
              ⚠️ مسببات الحساسية (مهم لمتطلبات البلدية وهيئة الغذاء)
            </legend>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SWEETS_ALLERGEN_PRESETS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergen(a)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                      active
                        ? 'bg-rose-50 text-rose-800 border-rose-300'
                        : 'bg-stoneBg text-gray-600 border-gray-200'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {a}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="lbl-batch" className="block text-xs font-extrabold text-gray-700 mb-1">
                رقم الدفعة / اللوت
              </label>
              <input
                id="lbl-batch"
                name="batch_code"
                type="text"
                dir="ltr"
                value={batchCode}
                onChange={(e) => setBatchCode(e.target.value)}
                placeholder="B-261223"
                className="w-full min-h-[40px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl font-mono text-xs font-bold"
              />
            </div>

            <div>
              <label htmlFor="lbl-cal" className="block text-xs font-extrabold text-gray-700 mb-1">
                السعرات الحرارية (اختياري)
              </label>
              <input
                id="lbl-cal"
                name="calories"
                type="number"
                inputMode="numeric"
                min="0"
                dir="ltr"
                value={calories}
                onChange={(e) => setCalories(e.target.value)}
                placeholder="420"
                className="w-full min-h-[40px] px-2.5 bg-stoneBg border border-gray-300 rounded-xl text-xs font-bold"
              />
            </div>
          </div>
        </form>

        {/* Live Sticker Preview & Print Actions */}
        <div className="lg:col-span-5 flex flex-col justify-between gap-3 bg-stoneBg rounded-2xl p-3.5 border border-gray-200">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-extrabold text-gray-800">👁️ معاينة الستيكر الحقيقية</span>
              <span dir="ltr" className="inline-block font-mono text-[11px] text-gray-500">
                {spec.widthMm}×{spec.heightMm}mm
              </span>
            </div>

            {/* Visual Sticker Card */}
            <div className="bg-white rounded-xl border-2 border-gray-900 p-3 text-center space-y-1.5 shadow-sm">
              <div className="flex items-center justify-between border-b border-gray-300 pb-1 text-[11px]">
                <strong className="text-gray-800 truncate">{tenant.name_ar}</strong>
                <strong className="text-forest text-xs font-extrabold shrink-0">{priceText}</strong>
              </div>
              <div className="text-sm font-extrabold text-gray-900 leading-tight">
                {productNameAr || 'اسم الصنف'}
              </div>
              <div className="text-[10px] font-bold text-gray-600">
                {[
                  netWeightText ? `الوزن: ${netWeightText}` : '',
                  Number(calories) > 0 ? `${calories} سعرة` : '',
                  batchCode ? `#${batchCode}` : '',
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </div>
              <div className="text-[10px] font-extrabold text-gray-900 bg-stoneBg rounded px-2 py-0.5 inline-block">
                إنتاج: <span dir="ltr" className="inline-block font-mono">{productionDate}</span> | انتهاء:{' '}
                <span dir="ltr" className="inline-block font-mono text-rose-700">{expiryDate}</span>
              </div>
              {allergens.length > 0 && (
                <div className="text-[9.5px] font-bold text-rose-800">
                  ⚠️ الحساسية: {allergens.join('، ')}
                </div>
              )}
              {barcodeImg && (
                <div className="pt-1 flex justify-center">
                  <img
                    src={barcodeImg}
                    alt={`باركود ${normalizedCode}`}
                    className="max-h-14 object-contain"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Native Tauri Printer Picker (Windows Desktop) */}
          {inTauri && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 space-y-2 text-xs">
              <div className="font-extrabold text-emerald-900">
                ⚡ طباعة صامتة عبر تطبيق سطح المكتب (Tauri)
              </div>
              <div className="flex gap-1.5">
                <select name="label_studio_modal_select_1"
                  aria-label="طابعة النظام"
                  value={selectedSystemPrinter}
                  onChange={(e) => setSelectedSystemPrinter(e.target.value)}
                  className="flex-1 h-9 px-2 bg-white border border-emerald-300 rounded-lg text-xs font-bold"
                >
                  {systemPrinters.length === 0 ? (
                    <option value="">الطابعة الافتراضية</option>
                  ) : (
                    systemPrinters.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))
                  )}
                </select>
                <select name="label_studio_modal_select_2"
                  aria-label="لغة الطابعة"
                  value={rawLang}
                  onChange={(e) => setRawLang(e.target.value as 'tspl' | 'zpl')}
                  className="h-9 px-2 bg-white border border-emerald-300 rounded-lg text-xs font-bold"
                >
                  <option value="tspl">TSPL</option>
                  <option value="zpl">ZPL</option>
                </select>
              </div>
              <button
                type="button"
                disabled={printing}
                onClick={() => void handleDirectDispatch('tauri_usb')}
                className="btn btn-primary btn-sm w-full"
              >
                ⚡ طباعة صامتة ({safeCopies} ملصق)
              </button>
            </div>
          )}

          {/* Print Action Buttons */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={printing}
              onClick={handleBrowserPrint}
              className="btn btn-primary btn-md w-full"
            >
              🖨️ طباعة الملصقات ({safeCopies}) — المتصفح / AirPrint
            </button>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={printing}
                onClick={() => void handleDirectDispatch('webusb_tspl')}
                className="btn btn-soft btn-sm"
                title="إرسال مباشر عبر USB لطابعات Xprinter / TSC / Gprinter"
              >
                🔌 USB (TSPL)
              </button>
              <button
                type="button"
                disabled={printing}
                onClick={() => void handleDirectDispatch('webusb_zpl')}
                className="btn btn-soft btn-sm"
                title="إرسال مباشر عبر USB لطابعات Zebra"
              >
                🦓 USB (ZPL)
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={printing}
                onClick={() => void handleDirectDispatch('download_tspl')}
                className="btn btn-ghost btn-xs"
              >
                ⬇️ تحميل TSPL
              </button>
              <button
                type="button"
                disabled={printing}
                onClick={() => void handleDirectDispatch('download_zpl')}
                className="btn btn-ghost btn-xs"
              >
                ⬇️ تحميل ZPL
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Hidden Printable Sticker Sheet (1..N copies for thermal roll / AirPrint) */}
      <div id="printable-sweet-label-sheet" className="hidden print:block">
        {Array.from({ length: Math.min(safeCopies, 60) }).map((_, i) => (
          <div
            key={i}
            style={{
              width: `${spec.widthMm}mm`,
              minHeight: `${spec.heightMm}mm`,
              pageBreakAfter: 'always',
              border: '1px solid #000',
              padding: '2mm',
              boxSizing: 'border-box',
              textAlign: 'center',
              direction: 'rtl',
              background: '#fff',
              color: '#000',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                borderBottom: '1px solid #000',
                paddingBottom: '1mm',
                fontSize: '8pt',
                fontWeight: 700,
              }}
            >
              <span>{tenant.name_ar}</span>
              <span>{priceText}</span>
            </div>
            <div style={{ fontSize: '10pt', fontWeight: 900, marginTop: '1mm' }}>{productNameAr}</div>
            <div style={{ fontSize: '7.5pt', fontWeight: 700 }}>
              {[netWeightText, batchCode ? `#${batchCode}` : ''].filter(Boolean).join(' • ')}
            </div>
            <div style={{ fontSize: '7.5pt', fontWeight: 800, marginTop: '0.5mm' }}>
              إنتاج: {productionDate} | انتهاء: {expiryDate}
            </div>
            {allergens.length > 0 && (
              <div style={{ fontSize: '6.5pt', fontWeight: 700 }}>
                الحساسية: {allergens.join('، ')}
              </div>
            )}
            {barcodeImg && (
              <img
                src={barcodeImg}
                alt={normalizedCode}
                style={{ maxHeight: '11mm', maxWidth: '100%', margin: '1mm auto 0' }}
              />
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}
