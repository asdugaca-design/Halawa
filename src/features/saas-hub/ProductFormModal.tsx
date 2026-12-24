import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { ALLERGEN_LABELS } from '../../contracts/constants';
import type { BoxConfig, Product, ProductModifier, ProductRemoval } from '../../contracts/types';
import { smartTranslateFoodPhraseEn } from '../../services/bilingual';
import { generateUuidV4 } from '../../services/crypto';
import {
  getActiveTenantLimits,
  hasStaffPermission,
  hasSubscriptionFeature,
} from '../../services/entitlements';
import { uploadTenantAssetImage } from '../../services/imageCompressor';
import { calculateRecipeBomCost, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { computeBoxCost, describeBoxContents, findBoxesUsing, isBox } from '../../services/productBoxes';
import {
  computeSuggestedPriceFromMargin,
  convertRecipeQtyToMaterialUnit,
  getCompatibleRecipeUnits,
  isSweetsOrBakeryBusiness,
  pickBestDisplayRecipeUnit,
  RESTAURANT_REMOVAL_PRESETS,
  SWEETS_REMOVAL_PRESETS,
} from '../../services/sweetsMode';
import { isFeatureOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useUiStore } from '../../stores/uiStore';
import { useViewLevel } from '../../stores/viewLevel';

interface ProductFormModalProps {
  open: boolean;
  onClose: () => void;
  inline?: boolean;
  product: Product | null;
}

interface DraftModifier extends ProductModifier {
  price_input?: string;
  cost_input?: string;
}

interface DraftRecipeRow {
  _rowKey: string;
  material_id: string;
  qty_per_unit: number;
  qty_input?: string;
  input_unit?: string;
}

export function ProductFormModal({ open, onClose, inline = false, product }: ProductFormModalProps) {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const openQuotaLockedModal = useAuthStore((s) => s.openQuotaLockedModal);
  const canManageCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');

  const categories = useCatalogStore((s) => s.categories);
  const products = useCatalogStore((s) => s.products);
  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const productRecipes = useCatalogStore((s) => s.productRecipes);
  const saveProduct = useCatalogStore((s) => s.saveProduct);
  const showToast = useUiStore((s) => s.showToast);

  const [nameAr, setNameAr] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [emoji, setEmoji] = useState('🧁');
  const [barcode, setBarcode] = useState('');
  const [price, setPrice] = useState('25');
  const [wholesalePrice, setWholesalePrice] = useState('');
  const [cost, setCost] = useState('10');
  const [calories, setCalories] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [available, setAvailable] = useState(true);
  const [tagSpicy, setTagSpicy] = useState(false);
  const [tagNew, setTagNew] = useState(false);
  const [tagVeg, setTagVeg] = useState(false);
  const [allergens, setAllergens] = useState<string[]>([]);
  const [modifiers, setModifiers] = useState<DraftModifier[]>([]);
  const [removals, setRemovals] = useState<ProductRemoval[]>([]);
  const [recipeRows, setRecipeRows] = useState<DraftRecipeRow[]>([]);
  const [boxMode, setBoxMode] = useState(false);
  const [boxRows, setBoxRows] = useState<Array<{ _rowKey: string; product_id: string; qty_input: string }>>([]);
  const [targetMarginPct, setTargetMarginPct] = useState<number>(60);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const { simple } = useViewLevel();
  const [moreOpen, setMoreOpen] = useState(false);
  const full = !simple || moreOpen || boxMode;

  useEffect(() => {
    if (!open) return;
    setMoreOpen(false);
    const branchMaterialIds = new Set(rawMaterials.map((m) => m.id));
    if (product) {
      setNameAr(product.name_ar);
      setNameEn(product.name_en || '');
      setCategoryId(product.category_id || categories[0]?.id || '');
      setEmoji(product.emoji || '🧁');
      setBarcode(product.barcode || '');
      setPrice(String(product.price));
      setWholesalePrice(
        product.wholesale_price != null && product.wholesale_price > 0
          ? String(product.wholesale_price)
          : ''
      );
      setCost(String(product.cost));
      setCalories(product.calories != null ? String(product.calories) : '');
      setDescription(product.description || '');
      setImageUrl(product.image_url || '');
      setAvailable(Boolean(product.available));
      setTagSpicy(Boolean(product.tags?.spicy));
      setTagNew(Boolean(product.tags?.isNew));
      setTagVeg(Boolean(product.tags?.veg));
      setAllergens(Array.isArray(product.allergens) ? product.allergens : []);
      setModifiers(
        (product.modifiers || []).map((m) => ({
          ...m,
          price_input: String(m.price ?? 0),
          cost_input: String(m.cost ?? 0),
        }))
      );
      setRemovals(
        Array.isArray(product.removals) ? product.removals.map((r) => ({ ...r })) : []
      );
      setBoxMode(isBox(product));
      setBoxRows(
        (product.box_config?.components || []).map((c) => ({
          _rowKey: generateUuidV4(),
          product_id: c.product_id,
          qty_input: String(c.qty),
        }))
      );
      // A box shows only its own wrapping here; the rest of its recipe comes from its contents
      const ownRecipe = isBox(product)
        ? (product.box_config?.packaging || []).map((p) => ({ material_id: p.material_id, qty_per_unit: p.qty }))
        : productRecipes.filter((r) => r.product_id === product.id);
      setRecipeRows(
        ownRecipe
          .filter((r) => branchMaterialIds.has(r.material_id))
          .map((r) => {
            const mat = rawMaterials.find((m) => m.id === r.material_id);
            const best = pickBestDisplayRecipeUnit(r.qty_per_unit, mat?.unit || 'وحدة');
            return {
              _rowKey: generateUuidV4(),
              material_id: r.material_id,
              qty_per_unit: r.qty_per_unit,
              qty_input: String(best.displayQty),
              input_unit: best.unit,
            };
          })
      );
    } else {
      setNameAr('');
      setNameEn('');
      setCategoryId(categories[0]?.id || '');
      setEmoji(isSweetsOrBakeryBusiness(activeTenant) ? '🧁' : '🍰');
      setBarcode('');
      setPrice(simple ? '' : '25');
      setWholesalePrice('');
      setCost(simple ? '' : '10');
      setCalories('');
      setDescription('');
      setImageUrl('');
      setAvailable(true);
      setTagSpicy(false);
      setTagNew(false);
      setTagVeg(false);
      setAllergens([]);
      setModifiers([]);
      setRemovals([]);
      setRecipeRows([]);
      setBoxMode(false);
      setBoxRows([]);
    }
    // Reset cleanly when modal opens, product changes, or active tenant/branch switches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, product?.id, activeTenant?.id, activeBranch?.id]);

  if (!activeTenant) return null;

  const hasBomFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'inventoryBom');
  const dec = getCurrencyInfo(activeTenant.currency_code).decimals;
  const bomCost = calculateRecipeBomCost(recipeRows, rawMaterials, dec);
  const boxCandidates = products.filter((p) => p.id !== product?.id && !isBox(p));
  const boxConfig: BoxConfig | null = boxMode
    ? {
        components: boxRows
          .map((r) => ({ product_id: r.product_id, qty: roundMoney(Number(r.qty_input) || 0, 3) }))
          .filter((c) => c.qty > 0 && boxCandidates.some((p) => p.id === c.product_id)),
        packaging: [
          ...recipeRows
            .filter((r) => r.qty_per_unit > 0)
            .map((r) => ({ material_id: r.material_id, qty: roundMoney(r.qty_per_unit, 3) })),
          // Wrapping set up from another branch stays as it is
          ...(product?.box_config?.packaging || []).filter((p) => !rawMaterials.some((m) => m.id === p.material_id)),
        ],
      }
    : null;
  const boxCost = boxConfig ? computeBoxCost(boxConfig, products, rawMaterials, dec) : 0;
  const boxContents = describeBoxContents(boxConfig, products);
  const boxMissingRecipe = boxConfig
    ? boxConfig.components
        .filter((c) => !productRecipes.some((r) => r.product_id === c.product_id))
        .map((c) => products.find((p) => p.id === c.product_id)?.name_ar)
        .filter(Boolean)
    : [];
  const containingBoxes = product ? findBoxesUsing(product.id, products) : [];
  const parsedPrice = Number(price);
  const parsedCost = boxConfig ? boxCost : Number(cost);
  const numericPrice = Number.isFinite(parsedPrice) ? roundMoney(Math.max(0, parsedPrice), dec) : 0;
  const numericCost = Number.isFinite(parsedCost) ? roundMoney(Math.max(0, parsedCost), dec) : 0;
  const netUnitPrice =
    activeTenant.vat_mode === 'inclusive' && (activeTenant.vat_rate || 0) > 0
      ? roundMoney(numericPrice / (1 + activeTenant.vat_rate / 100), dec)
      : numericPrice;
  const unitProfit = roundMoney(netUnitPrice - numericCost, dec);
  const marginPct = netUnitPrice > 0 ? Math.round((unitProfit / netUnitPrice) * 100) : 0;
  const isSweetsShop = isSweetsOrBakeryBusiness(activeTenant);
  const effectiveCostForPricing = numericCost > 0 ? numericCost : bomCost;
  const suggestedPricing = computeSuggestedPriceFromMargin({
    unitCost: effectiveCostForPricing,
    targetMarginPct,
    vatMode: activeTenant.vat_mode,
    vatRate: activeTenant.vat_rate,
    decimals: dec,
  });
  const removalPresets = isSweetsShop ? SWEETS_REMOVAL_PRESETS : RESTAURANT_REMOVAL_PRESETS;

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadTenantAssetImage(file, activeTenant.id, 'product');
      setImageUrl(res.url);
      showToast(`🖼️ تم ضغط الصورة (${Math.round(res.byteSize / 1024)} KB WebP)`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'فشل رفع الصورة', 'rose');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageCatalog) {
      showToast('🔒 إضافة وتعديل الأصناف والوصفات متاح لمسؤولي إدارة المنيو فقط.', 'rose');
      onClose();
      return;
    }
    if (saving || uploading || !nameAr.trim()) return;
    if (product && product.tenant_id !== activeTenant.id) {
      showToast('⚠️ تم تبديل المنشأة النشطة — أعد فتح الصنف قبل الحفظ.', 'amber');
      onClose();
      return;
    }

    const rawPrice = Number(price);
    if (boxConfig && boxConfig.components.length === 0) {
      showToast('⚠️ أضف صنفاً واحداً على الأقل داخل العلبة.', 'amber');
      return;
    }
    const rawCost = boxConfig ? boxCost : cost.trim() === '' ? 0 : Number(cost);
    if (!Number.isFinite(rawPrice) || rawPrice < 0 || rawPrice > 1_000_000) {
      showToast('⚠️ أدخل سعر بيع صحيحاً.', 'amber');
      return;
    }
    if (!Number.isFinite(rawCost) || rawCost < 0 || rawCost > 1_000_000) {
      showToast('⚠️ أدخل تكلفة صنف صحيحة.', 'amber');
      return;
    }

    let safeCalories: number | null = null;
    if (calories.trim() !== '') {
      const rawCal = Number(calories);
      if (!Number.isFinite(rawCal) || rawCal < 0 || rawCal > 50_000) {
        showToast('⚠️ أدخل قيمة سعرات حرارية صحيحة (0 - 50000).', 'amber');
        return;
      }
      safeCalories = Math.floor(rawCal);
    }

    const resolvedCategoryId = categoryId || categories[0]?.id || '';
    if (!resolvedCategoryId) {
      showToast('⚠️ يرجى إنشاء قسم واحد على الأقل قبل إضافة الأصناف.', 'amber');
      return;
    }

    if (!product && !isSuperAdmin) {
      const limits = getActiveTenantLimits(activeTenant, planMatrix);
      if (products.length >= limits.max_products) {
        onClose();
        openQuotaLockedModal('الأصناف', products.length, limits.max_products);
        return;
      }
    }

    setSaving(true);
    try {
      const sanitizedModifiers: ProductModifier[] = modifiers
        .filter((m) => m.name_ar.trim())
        .map((m) => {
          const mp = Number(m.price_input ?? m.price);
          const mc = Number(m.cost_input ?? m.cost);
          return {
            id: m.id,
            name_ar: m.name_ar.trim(),
            name_en: m.name_en.trim() || smartTranslateFoodPhraseEn(m.name_ar) || m.name_ar.trim(),
            price: Number.isFinite(mp) ? roundMoney(Math.max(0, Math.min(100_000, mp)), dec) : 0,
            cost: Number.isFinite(mc) ? roundMoney(Math.max(0, Math.min(100_000, mc)), dec) : 0,
          };
        });

      const branchMaterialIds = new Set(rawMaterials.map((m) => m.id));
      const sanitizedRecipes = hasBomFeature
        ? recipeRows
            .filter((r) => branchMaterialIds.has(r.material_id))
            .map((r) => {
              const q = Number(r.qty_per_unit);
              return {
                material_id: r.material_id,
                qty_per_unit: Number.isFinite(q) && q > 0 ? roundMoney(Math.min(100_000, q), 4) : 0,
              };
            })
            .filter((r) => r.qty_per_unit > 0)
        : product
        ? productRecipes
            .filter((r) => r.product_id === product.id && branchMaterialIds.has(r.material_id))
            .map((r) => ({ material_id: r.material_id, qty_per_unit: r.qty_per_unit }))
        : [];

      const rawWholesale = wholesalePrice.trim() === '' ? null : Number(wholesalePrice);
      if (
        rawWholesale !== null &&
        (!Number.isFinite(rawWholesale) || rawWholesale < 0 || rawWholesale > 1_000_000)
      ) {
        showToast('⚠️ أدخل سعر جملة صحيحاً أو اتركه فارغاً.', 'amber');
        return;
      }

      const record: Product = {
        id: product?.id || generateUuidV4(),
        tenant_id: activeTenant.id,
        category_id: resolvedCategoryId,
        name_ar: nameAr.trim(),
        name_en: nameEn.trim() || smartTranslateFoodPhraseEn(nameAr) || nameAr.trim(),
        description: description.trim() || (boxContents ? `تحتوي على: ${boxContents}` : ''),
        barcode: barcode.trim(),
        emoji: emoji.trim() || '🧁',
        image_url: imageUrl,
        price: roundMoney(rawPrice, dec),
        wholesale_price:
          rawWholesale !== null && rawWholesale > 0 ? roundMoney(rawWholesale, dec) : null,
        cost: roundMoney(rawCost, dec),
        calories: safeCalories,
        tags: { spicy: tagSpicy, isNew: tagNew, veg: tagVeg },
        allergens,
        modifiers: sanitizedModifiers,
        removals: removals
          .filter((r) => r.name_ar.trim())
          .map((r) => ({
            ...r,
            name_ar: r.name_ar.trim(),
            name_en: r.name_en.trim() || smartTranslateFoodPhraseEn(r.name_ar) || r.name_ar.trim(),
          })),
        available,
        box_config: boxConfig,
        updated_at: new Date().toISOString(),
      };
      await saveProduct({ product: record, recipes: sanitizedRecipes });
      showToast(product ? '✅ تم تحديث الصنف والوصفة بنجاح' : '✅ تم إضافة الصنف الجديد', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ الصنف', 'rose');
    } finally {
      setSaving(false);
    }
  };

  if (!inline && !open) return null;

  const formContent = (
      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <div className="grid grid-cols-12 gap-2.5 items-center">
          <div className="col-span-3 sm:col-span-2 flex flex-col items-center gap-1">
            <div className="w-14 h-14 rounded-2xl bg-stoneBg border border-gray-200 flex items-center justify-center text-2xl overflow-hidden">
              {imageUrl ? (
                <img src={imageUrl} alt="preview" className="w-full h-full object-cover" />
              ) : (
                emoji
              )}
            </div>
            <label className="text-[10px] font-extrabold text-forest cursor-pointer underline">
              {uploading ? '...' : simple ? 'أضف صورة' : 'صورة WebP'}
              <input name="product_form_modal_file_1"
                type="file"
                accept="image/*"
                disabled={uploading}
                onChange={handleImageUpload}
                className="hidden"
              />
            </label>
          </div>

          <div className={`col-span-9 sm:col-span-10 grid gap-2 ${full ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div>
              <label htmlFor="prod-name-ar-inp" className="font-bold text-gray-700 block mb-1">{full ? 'اسم الصنف (عربي) *' : 'اسم الصنف *'}</label>
              <input
                id="prod-name-ar-inp"
                type="text"
                required
                value={nameAr}
                onChange={(e) => setNameAr(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            {full && (
            <div>
              <label htmlFor="prod-name-en-inp" className="font-bold text-gray-700 block mb-1">الاسم (English)</label>
              <input
                id="prod-name-en-inp"
                type="text"
                dir="ltr"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
              />
            </div>
            )}
          </div>
        </div>

        <div className={`grid grid-cols-2 gap-2 ${full ? 'sm:grid-cols-4' : ''}`}>
          <div className={full ? 'col-span-2 sm:col-span-1' : ''}>
            <label htmlFor="prod-cat-sel" className="font-bold text-gray-700 block mb-1">القسم *</label>
            <select
              id="prod-cat-sel"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.name_ar}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="prod-price-inp" className="font-bold text-gray-700 block mb-1">{full ? 'السعر (قطاعي) *' : 'سعر البيع *'}</label>
            <input
              id="prod-price-inp"
              type="number"
              required
              min="0"
              step="any"
              dir="ltr"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
            />
          </div>
          {full && (
          <>
          <div>
            <label htmlFor="prod-wholesale-inp" className="font-bold text-gray-700 block mb-1">سعر الجملة (محلات)</label>
            <input
              id="prod-wholesale-inp"
              type="number"
              min="0"
              step="any"
              dir="ltr"
              value={wholesalePrice}
              onChange={(e) => setWholesalePrice(e.target.value)}
              placeholder="اختياري"
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-blue-700"
            />
          </div>
          <div>
            <label htmlFor="prod-cost-inp" className="font-bold text-gray-700 block mb-1">التكلفة</label>
            <input
              id="prod-cost-inp"
              type="number"
              min="0"
              step="any"
              dir="ltr"
              readOnly={boxMode}
              title={boxMode ? 'تُحسب تلقائياً من محتويات العلبة' : undefined}
              value={boxMode ? String(boxCost) : cost}
              onChange={(e) => setCost(e.target.value)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold text-amber-700"
            />
          </div>
          <div>
            <label htmlFor="prod-emoji-inp" className="font-bold text-gray-700 block mb-1">الأيقونة / الباركود</label>
            <div className="flex gap-1">
              <input
                id="prod-emoji-inp"
                type="text"
                aria-label="أيقونة الصنف"
                maxLength={4}
                value={emoji}
                onChange={(e) => setEmoji(e.target.value)}
                className="w-11 h-9 px-1 bg-stoneBg border border-gray-200 rounded-xl text-center"
              />
              <input name="product_form_modal_text_2"
                type="text"
                aria-label="باركود الصنف"
                dir="ltr"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="Barcode"
                className="flex-1 h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-mono"
              />
            </div>
          </div>
          </>
          )}
        </div>

        {simple && !boxMode && (
          <div className="space-y-1">
            <button
              type="button"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
              className="btn btn-soft btn-md w-full"
            >
              {moreOpen ? 'إخفاء التفاصيل' : 'تفاصيل أكثر'}
            </button>
            {!moreOpen && (
              <p className="text-xs text-gray-600">
                {numericCost > 0
                  ? 'التكلفة والباركود والإضافات داخل «تفاصيل أكثر».'
                  : 'لو تعرف تكلفة الصنف عليك، اكتبها داخل «تفاصيل أكثر» ليكون حساب ربحك صحيحًا.'}
              </p>
            )}
          </div>
        )}

        {full && (
        <>
        {/* Live Unit Profit & Margin Preview + Margin Pricing Calculator */}
        <div className="rounded-xl px-3 py-2.5 bg-stoneBg border border-gray-200 space-y-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-gray-600">
              💰 ربح القطعة الصافي:{' '}
              <strong className={unitProfit >= 0 ? 'text-forest' : 'text-rose-700'}>
                {formatMoney(unitProfit, activeTenant.currency_code, activeTenant.currency_symbol)}
              </strong>
            </span>
            <span
              className={`px-2 py-0.5 rounded-full font-extrabold ${
                marginPct < 30
                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              }`}
            >
              هامش الربح: {marginPct}%
            </span>
          </div>
          {effectiveCostForPricing > 0 && (
            <div className="pt-1.5 border-t border-gray-200/80 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-bold text-gray-600">🧮 تسعير مقترح:</span>
                {[40, 50, 60, 70].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setTargetMarginPct(m)}
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold border ${
                      targetMarginPct === m
                        ? 'bg-forest text-white border-forest'
                        : 'bg-white text-gray-700 border-gray-200 hover:border-forest'
                    }`}
                  >
                    {m}%
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-forest">
                  {formatMoney(
                    suggestedPricing.suggestedMenuPrice,
                    activeTenant.currency_code,
                    activeTenant.currency_symbol
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setPrice(String(suggestedPricing.suggestedMenuPrice))}
                  className="btn btn-soft btn-sm !h-6 !px-2 !text-[10px]"
                >
                  اعتماد السعر
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-12 gap-2">
          <div className="col-span-8">
            <input name="product_form_modal_text_3"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف شهي مختصر للزبون..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div className="col-span-4">
            <input name="product_form_modal_number_4"
              type="number"
              min="0"
              dir="ltr"
              value={calories}
              onChange={(e) => setCalories(e.target.value)}
              placeholder="السعرات (kcal)"
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
        </div>

        {/* Tags & Allergens */}
        <div className="flex flex-wrap items-center gap-3 bg-stoneBg p-2.5 rounded-xl border border-gray-200">
          <label className="flex items-center gap-1 font-bold cursor-pointer">
            <input name="product_form_modal_checkbox_5" type="checkbox" checked={available} onChange={(e) => setAvailable(e.target.checked)} />
            <span>متوفر للبيع</span>
          </label>
          <label className="flex items-center gap-1 font-bold cursor-pointer">
            <input name="product_form_modal_checkbox_6" type="checkbox" checked={tagSpicy} onChange={(e) => setTagSpicy(e.target.checked)} />
            <span>🌶️ حار</span>
          </label>
          <label className="flex items-center gap-1 font-bold cursor-pointer">
            <input name="product_form_modal_checkbox_7" type="checkbox" checked={tagNew} onChange={(e) => setTagNew(e.target.checked)} />
            <span>✨ جديد</span>
          </label>
          <label className="flex items-center gap-1 font-bold cursor-pointer">
            <input name="product_form_modal_checkbox_8" type="checkbox" checked={tagVeg} onChange={(e) => setTagVeg(e.target.checked)} />
            <span>🥗 نباتي</span>
          </label>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {Object.entries(ALLERGEN_LABELS).map(([k, info]) => {
            const active = allergens.includes(k);
            return (
              <button
                key={k}
                type="button"
                onClick={() =>
                  setAllergens((prev) => (active ? prev.filter((x) => x !== k) : [...prev, k]))
                }
                className={`btn btn-sm ${active ? 'btn-accent' : 'btn-secondary'}`}
              >
                {info.icon} {info.ar}
              </button>
            );
          })}
        </div>

        {/* Paid Modifiers Builder */}
        <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-extrabold text-forest">➕ الإضافات المدفوعة:</span>
            <button
              type="button"
              onClick={() =>
                setModifiers((prev) => [
                  ...prev,
                  { id: generateUuidV4(), name_ar: '', name_en: '', price: 4, cost: 1 },
                ])
              }
              className="btn btn-soft btn-sm"
            >
              + إضافة
            </button>
          </div>
          {modifiers.map((m, idx) => (
            <div key={m.id} className="grid grid-cols-12 gap-1.5 items-center">
              <input name="product_form_modal_text_9"
                type="text"
                aria-label={`اسم الإضافة بالعربية ${idx + 1}`}
                value={m.name_ar}
                onChange={(e) =>
                  setModifiers((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, name_ar: e.target.value } : x))
                  )
                }
                placeholder="عربي: جبنة إضافية"
                className="col-span-4 h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
              />
              <input name="product_form_modal_text_10"
                type="text"
                dir="ltr"
                aria-label={`اسم الإضافة بالإنجليزية ${idx + 1}`}
                value={m.name_en}
                onChange={(e) =>
                  setModifiers((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, name_en: e.target.value } : x))
                  )
                }
                placeholder="EN (اختياري)"
                className="col-span-3 h-8 px-2 bg-white border border-gray-200 rounded-lg text-[11px]"
              />
              <input name="product_form_modal_number_11"
                type="number"
                min="0"
                max="100000"
                step="any"
                dir="ltr"
                aria-label={`سعر الإضافة ${idx + 1}`}
                value={m.price_input ?? String(m.price)}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = Number(raw);
                  setModifiers((prev) =>
                    prev.map((x, i) =>
                      i === idx
                        ? {
                            ...x,
                            price_input: raw,
                            price: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0,
                          }
                        : x
                    )
                  );
                }}
                title="سعر الإضافة"
                className="col-span-2 h-8 px-1.5 bg-white border border-gray-200 rounded-lg text-center font-bold"
              />
              <input name="product_form_modal_number_12"
                type="number"
                min="0"
                max="100000"
                step="any"
                dir="ltr"
                aria-label={`تكلفة الإضافة ${idx + 1}`}
                value={m.cost_input ?? String(m.cost)}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = Number(raw);
                  setModifiers((prev) =>
                    prev.map((x, i) =>
                      i === idx
                        ? {
                            ...x,
                            cost_input: raw,
                            cost: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0,
                          }
                        : x
                    )
                  );
                }}
                placeholder="تكلفة"
                title="تكلفة الإضافة"
                className="col-span-2 h-8 px-1.5 bg-white border border-gray-200 rounded-lg text-center"
              />
              <button
                type="button"
                aria-label={`حذف الإضافة ${idx + 1}`}
                onClick={() => setModifiers((prev) => prev.filter((_, i) => i !== idx))}
                className="col-span-1 btn btn-danger btn-icon-sm !w-full !h-8"
              >
                ✕
              </button>
            </div>
          ))}
        </div>

        {/* Removals ("Without") Builder */}
        <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-extrabold text-rose-700">🚫 خيارات الحذف والاستثناء (بدون مكونات):</span>
            <button
              type="button"
              onClick={() =>
                setRemovals((prev) => [
                  ...prev,
                  { id: generateUuidV4(), name_ar: '', name_en: '' },
                ])
              }
              className="btn btn-soft btn-sm"
            >
              + خيار بدون
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {removalPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  if (removals.some((r) => r.name_ar.trim() === preset)) return;
                  setRemovals((prev) => [
                    ...prev,
                    {
                      id: generateUuidV4(),
                      name_ar: preset,
                      name_en: smartTranslateFoodPhraseEn(preset) || '',
                    },
                  ]);
                }}
                className="px-2 py-0.5 rounded-lg bg-white border border-gray-200 text-[10px] font-bold text-gray-700 hover:border-rose-300 hover:text-rose-700"
              >
                + {preset}
              </button>
            ))}
          </div>
          {removals.map((r, idx) => (
            <div key={r.id} className="grid grid-cols-12 gap-1.5 items-center">
              <input name="product_form_modal_text_13"
                type="text"
                aria-label={`خيار الاستثناء بالعربية ${idx + 1}`}
                value={r.name_ar}
                onChange={(e) =>
                  setRemovals((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, name_ar: e.target.value } : x))
                  )
                }
                placeholder="مثال: بدون بصل"
                className="col-span-6 h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
              />
              <input name="product_form_modal_text_14"
                type="text"
                dir="ltr"
                aria-label={`خيار الاستثناء بالإنجليزية ${idx + 1}`}
                value={r.name_en}
                onChange={(e) =>
                  setRemovals((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, name_en: e.target.value } : x))
                  )
                }
                placeholder="No Onion (اختياري)"
                className="col-span-5 h-8 px-2 bg-white border border-gray-200 rounded-lg text-[11px]"
              />
              <button
                type="button"
                aria-label={`حذف خيار الاستثناء ${idx + 1}`}
                onClick={() => setRemovals((prev) => prev.filter((_, i) => i !== idx))}
                className="col-span-1 btn btn-danger btn-icon-sm !w-full !h-8"
              >
                ✕
              </button>
            </div>
          ))}
        </div>

        {/* Assorted box: one price, stock deducted from the items inside */}
        {(boxMode || isFeatureOn(activeTenant, 'boxes')) && (
        <div className={`rounded-2xl p-3 border space-y-2 ${boxMode ? 'bg-amber-50 border-amber-300' : 'bg-stoneBg border-gray-200'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 font-extrabold text-gray-800 cursor-pointer">
              <input
                name="product_is_box"
                type="checkbox"
                checked={boxMode}
                disabled={containingBoxes.length > 0}
                onChange={(e) => {
                  setBoxMode(e.target.checked);
                  if (e.target.checked && boxRows.length === 0 && boxCandidates[0]) {
                    setBoxRows([{ _rowKey: generateUuidV4(), product_id: boxCandidates[0].id, qty_input: '1' }]);
                  }
                }}
                className="w-4 h-4 accent-forest"
              />
              🎁 علبة مشكّلة بسعر واحد
            </label>
            {boxMode && (
              <button
                type="button"
                onClick={() => {
                  const used = new Set(boxRows.map((r) => r.product_id));
                  const next = boxCandidates.find((p) => !used.has(p.id));
                  if (!next) {
                    showToast('كل الأصناف مضافة داخل العلبة بالفعل', 'amber');
                    return;
                  }
                  setBoxRows((prev) => [...prev, { _rowKey: generateUuidV4(), product_id: next.id, qty_input: '1' }]);
                }}
                className="btn btn-soft btn-sm"
              >
                + صنف داخل العلبة
              </button>
            )}
          </div>
          {containingBoxes.length > 0 && (
            <p className="text-[11px] font-semibold text-gray-600">
              هذا الصنف موجود داخل: {containingBoxes.map((b) => b.name_ar).join('، ')}
            </p>
          )}
          {boxMode && (
            <>
              <p className="text-[11px] font-semibold text-gray-600">
                عند بيع العلبة تُخصم خامات كل صنف بداخلها تلقائياً. الكمية بنفس وحدة بيع الصنف (قطعة أو كيلو).
              </p>
              {boxRows.map((row, i) => (
                <div key={row._rowKey} className="flex items-center gap-1.5">
                  <select
                    name="box_item"
                    aria-label={`الصنف ${i + 1} داخل العلبة`}
                    value={row.product_id}
                    onChange={(e) =>
                      setBoxRows((prev) =>
                        prev.map((r) => (r._rowKey === row._rowKey ? { ...r, product_id: e.target.value } : r))
                      )
                    }
                    className="flex-1 min-w-0 h-9 px-2 bg-white border border-gray-200 rounded-lg font-bold"
                  >
                    {!boxCandidates.some((p) => p.id === row.product_id) && (
                      <option value={row.product_id}>صنف محذوف</option>
                    )}
                    {boxCandidates.map((p) => (
                      <option
                        key={p.id}
                        value={p.id}
                        disabled={p.id !== row.product_id && boxRows.some((r) => r.product_id === p.id)}
                      >
                        {p.name_ar}
                      </option>
                    ))}
                  </select>
                  <input
                    name="box_item_qty"
                    type="number"
                    min="0.001"
                    max="10000"
                    step="any"
                    dir="ltr"
                    aria-label={`كمية الصنف ${i + 1} داخل العلبة`}
                    value={row.qty_input}
                    onChange={(e) =>
                      setBoxRows((prev) =>
                        prev.map((r) => (r._rowKey === row._rowKey ? { ...r, qty_input: e.target.value } : r))
                      )
                    }
                    className="w-20 h-9 px-2 bg-white border border-gray-200 rounded-lg font-bold text-center"
                  />
                  <button
                    type="button"
                    aria-label={`حذف الصنف ${i + 1} من العلبة`}
                    onClick={() => setBoxRows((prev) => prev.filter((r) => r._rowKey !== row._rowKey))}
                    className="btn btn-danger btn-icon-sm shrink-0"
                  >
                    ✕
                  </button>
                </div>
              ))}
              <p className="font-extrabold text-gray-800">
                تكلفة العلبة:{' '}
                <strong className="text-forest">
                  {formatMoney(boxCost, activeTenant.currency_code, activeTenant.currency_symbol)}
                </strong>
              </p>
              {boxMissingRecipe.length > 0 && (
                <p className="text-[11px] font-bold text-amber-900">
                  ⚠️ بدون وصفة، فلن يُخصم لها مخزون: {boxMissingRecipe.join('، ')}
                </p>
              )}
            </>
          )}
        </div>
        )}

        {/* BOM Recipe Linking (requires inventoryBom subscription feature) */}
        {hasBomFeature && rawMaterials.length > 0 && (
          <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-gray-800">
                {boxMode ? '📦 خامات العلبة نفسها (الكرتون، الشريط)' : '📦 مكونات الوصفة (BOM)'} — التكلفة المحسوبة:{' '}
                <strong className="text-forest">
                  {formatMoney(bomCost, activeTenant.currency_code, activeTenant.currency_symbol)}
                </strong>
              </span>
              <div className="flex items-center gap-1">
                {recipeRows.length > 0 && !boxMode && (
                  <button
                    type="button"
                    onClick={() => setCost(String(bomCost))}
                    className="btn btn-secondary btn-sm"
                  >
                    اعتماد التكلفة
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setRecipeRows((prev) => {
                      const used = new Set(prev.map((r) => r.material_id));
                      const nextMat = rawMaterials.find((m) => !used.has(m.id));
                      if (!nextMat) {
                        showToast('تمت إضافة جميع المواد الخام المتاحة في هذه الوصفة بالفعل', 'amber');
                        return prev;
                      }
                      const units = getCompatibleRecipeUnits(nextMat.unit);
                      const defaultUnit = units[0]?.label || nextMat.unit;
                      const defaultDisplayQty = defaultUnit === 'جم' || defaultUnit === 'مل' ? 100 : 1;
                      const baseQty = convertRecipeQtyToMaterialUnit(
                        defaultDisplayQty,
                        defaultUnit,
                        nextMat.unit
                      );
                      return [
                        ...prev,
                        {
                          _rowKey: generateUuidV4(),
                          material_id: nextMat.id,
                          qty_per_unit: baseQty,
                          qty_input: String(defaultDisplayQty),
                          input_unit: defaultUnit,
                        },
                      ];
                    })
                  }
                  className="btn btn-soft btn-sm"
                >
                  + مكون
                </button>
              </div>
            </div>
            <p className="text-[10px] text-gray-500 font-semibold">
              💡 يمكنك إدخال الكمية بالجرام (جم) أو المليلتر (مل) مباشرة — سيحوّل النظام التكلفة والخصم آلياً حسب وحدة المخزون.
            </p>
            {recipeRows.map((row, rowIdx) => {
              const selectedMat = rawMaterials.find((m) => m.id === row.material_id);
              const unitOpts = getCompatibleRecipeUnits(selectedMat?.unit || 'وحدة');
              const activeUnit = row.input_unit || unitOpts[0]?.label || selectedMat?.unit || 'وحدة';
              const lineCost = roundMoney(
                (Number(row.qty_per_unit) || 0) * (Number(selectedMat?.unit_cost) || 0),
                dec
              );
              return (
                <div key={row._rowKey} className="grid grid-cols-12 gap-1.5 items-center">
                  <select name="product_form_modal_select_15"
                    aria-label={`المادة الخام في الوصفة ${rowIdx + 1}`}
                    value={row.material_id}
                    onChange={(e) => {
                      const nextMatId = e.target.value;
                      const nextMat = rawMaterials.find((m) => m.id === nextMatId);
                      const nextUnits = getCompatibleRecipeUnits(nextMat?.unit || 'وحدة');
                      const nextUnit = nextUnits[0]?.label || nextMat?.unit || 'وحدة';
                      const parsed = Number(row.qty_input ?? 0);
                      const nextBase = convertRecipeQtyToMaterialUnit(
                        Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
                        nextUnit,
                        nextMat?.unit || 'وحدة'
                      );
                      setRecipeRows((prev) =>
                        prev.map((r) =>
                          r._rowKey === row._rowKey
                            ? {
                                ...r,
                                material_id: nextMatId,
                                input_unit: nextUnit,
                                qty_per_unit: nextBase,
                              }
                            : r
                        )
                      );
                    }}
                    className="col-span-5 h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
                  >
                    {rawMaterials.map((mat) => (
                      <option key={mat.id} value={mat.id}>
                        {mat.name} ({mat.unit})
                      </option>
                    ))}
                  </select>
                  <input name="product_form_modal_number_16"
                    type="number"
                    min="0.001"
                    max="100000"
                    step="any"
                    dir="ltr"
                    aria-label={`الكمية المستخدمة في الوصفة ${rowIdx + 1}`}
                    value={row.qty_input ?? String(row.qty_per_unit)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = Number(raw);
                      const baseQty = convertRecipeQtyToMaterialUnit(
                        Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
                        activeUnit,
                        selectedMat?.unit || 'وحدة'
                      );
                      setRecipeRows((prev) =>
                        prev.map((r) =>
                          r._rowKey === row._rowKey
                            ? {
                                ...r,
                                qty_input: raw,
                                qty_per_unit: baseQty,
                              }
                            : r
                        )
                      );
                    }}
                    className="col-span-2 h-8 px-1.5 bg-white border border-gray-200 rounded-lg font-bold text-center"
                  />
                  <select name="product_form_modal_select_17"
                    aria-label={`وحدة الكمية في الوصفة ${rowIdx + 1}`}
                    value={activeUnit}
                    onChange={(e) => {
                      const nextUnit = e.target.value;
                      const parsed = Number(row.qty_input ?? 0);
                      const baseQty = convertRecipeQtyToMaterialUnit(
                        Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
                        nextUnit,
                        selectedMat?.unit || 'وحدة'
                      );
                      setRecipeRows((prev) =>
                        prev.map((r) =>
                          r._rowKey === row._rowKey
                            ? {
                                ...r,
                                input_unit: nextUnit,
                                qty_per_unit: baseQty,
                              }
                            : r
                        )
                      );
                    }}
                    className="col-span-2 h-8 px-1 bg-white border border-gray-200 rounded-lg font-extrabold text-center text-[11px]"
                  >
                    {unitOpts.map((u) => (
                      <option key={u.label} value={u.label}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                  <span
                    className="col-span-2 text-[10px] font-extrabold text-forest text-center truncate"
                    title="تكلفة هذا المكون في القطعة"
                  >
                    {formatMoney(lineCost, activeTenant.currency_code, activeTenant.currency_symbol)}
                  </span>
                  <button
                    type="button"
                    aria-label={`حذف مكون الوصفة ${rowIdx + 1}`}
                    onClick={() =>
                      setRecipeRows((prev) => prev.filter((r) => r._rowKey !== row._rowKey))
                    }
                    className="col-span-1 btn btn-danger btn-icon-sm !w-full !h-8"
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}

        </>
        )}

        <div className="flex items-center gap-2 pt-2 border-t border-gray-100">
          <button type="submit" disabled={saving || uploading} className="btn btn-primary btn-md flex-1">
            {saving ? '⏳ جاري الحفظ...' : full ? '💾 حفظ الصنف والوصفة' : '💾 حفظ الصنف'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[88px]">
            إلغاء
          </button>
        </div>
      </form>
  );

  if (inline) {
    return (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <h2 className="text-base font-extrabold text-gray-900">
            {product ? '✏️ تعديل الصنف والإضافات والوصفة (BOM)' : '➕ إضافة صنف جديد للمنيو'}
          </h2>
          <button type="button" onClick={onClose} className="btn btn-secondary btn-sm">
            ← العودة لقائمة الأصناف
          </button>
        </div>
        {formContent}
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={product ? '✏️ تعديل الصنف والإضافات والوصفة' : '➕ إضافة صنف جديد'}
      maxWidthClass="max-w-lg"
    >
      {formContent}
    </Modal>
  );
}
