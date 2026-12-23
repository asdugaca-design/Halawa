import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui';
import type { DisplayLangMode } from '../../contracts/constants';
import type { OrderItem, Product, ProductModifier, ProductRemoval } from '../../contracts/types';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';

interface ProductCustomizationModalProps {
  open: boolean;
  onClose: () => void;
  product: Product | null;
  existingCartItem?: OrderItem | null;
  langMode: DisplayLangMode;
  currencyCode: string;
  currencySymbol: string;
  onConfirmAdd: (params: {
    product: Product;
    modifiers: ProductModifier[];
    removals: ProductRemoval[];
    itemNote: string;
  }) => void;
  onConfirmEditCartItem?: (params: {
    editCartKey: string;
    product: Product;
    modifiers: ProductModifier[];
    removals: ProductRemoval[];
    itemNote: string;
    qtyScope: 'split_one' | 'apply_all';
  }) => void;
}

const FALLBACK_REMOVALS: ProductRemoval[] = [
  { id: 'gen_sauce', name_ar: 'بدون صوص', name_en: 'No Sauce' },
  { id: 'gen_salt', name_ar: 'بدون ملح', name_en: 'No Salt' },
  { id: 'gen_sugar', name_ar: 'بدون سكر', name_en: 'No Sugar' },
  { id: 'gen_ice', name_ar: 'بدون ثلج', name_en: 'No Ice' },
];

export function ProductCustomizationModal({
  open,
  onClose,
  product,
  existingCartItem = null,
  langMode,
  currencyCode,
  currencySymbol,
  onConfirmAdd,
  onConfirmEditCartItem,
}: ProductCustomizationModalProps) {
  const [selectedModIds, setSelectedModIds] = useState<string[]>([]);
  const [selectedRemIds, setSelectedRemIds] = useState<string[]>([]);
  const [itemNote, setItemNote] = useState('');
  const [qtyScope, setQtyScope] = useState<'split_one' | 'apply_all'>('apply_all');

  useEffect(() => {
    if (!open || !product) return;
    setSelectedModIds(
      existingCartItem?.modifiers?.map((m) => m.id) ?? []
    );
    setSelectedRemIds(
      existingCartItem?.removals?.map((r) => r.id) ?? []
    );
    setItemNote(existingCartItem?.item_note ?? '');

    const hasExistingCust = Boolean(
      existingCartItem &&
        ((existingCartItem.modifiers && existingCartItem.modifiers.length > 0) ||
          (existingCartItem.removals && existingCartItem.removals.length > 0) ||
          existingCartItem.item_note)
    );
    setQtyScope(
      existingCartItem && existingCartItem.qty > 1
        ? hasExistingCust
          ? 'apply_all'
          : 'split_one'
        : 'apply_all'
    );
  }, [open, product, existingCartItem]);

  if (!product) return null;

  const baseModifiers = Array.isArray(product.modifiers) ? product.modifiers : [];
  const baseRemovals =
    Array.isArray(product.removals) && product.removals.length > 0
      ? product.removals
      : FALLBACK_REMOVALS;

  // Preserve modifiers/removals already attached to an edited cart item even if later removed from catalog
  const modifiers: ProductModifier[] = [
    ...baseModifiers,
    ...(existingCartItem?.modifiers || []).filter(
      (em) => !baseModifiers.some((bm) => bm.id === em.id)
    ),
  ];
  const removals: ProductRemoval[] = [
    ...baseRemovals,
    ...(existingCartItem?.removals || []).filter(
      (er) => !baseRemovals.some((br) => br.id === er.id)
    ),
  ];

  const selectedMods = modifiers.filter((m) => selectedModIds.includes(m.id));
  const selectedRems = removals.filter((r) => selectedRemIds.includes(r.id));
  const extraPrice = selectedMods.reduce((s, m) => s + (Number(m.price) || 0), 0);
  const dec = getCurrencyInfo(currencyCode).decimals;
  const computedPrice = roundMoney(Number(product.price) + extraPrice, dec);

  const toggleMod = (id: string) => {
    setSelectedModIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleRem = (id: string) => {
    setSelectedRemIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleConfirm = () => {
    if (existingCartItem && onConfirmEditCartItem) {
      onConfirmEditCartItem({
        editCartKey: existingCartItem.cart_key,
        product,
        modifiers: selectedMods,
        removals: selectedRems,
        itemNote: itemNote.trim(),
        qtyScope,
      });
    } else {
      onConfirmAdd({
        product,
        modifiers: selectedMods,
        removals: selectedRems,
        itemNote: itemNote.trim(),
      });
    }
    onClose();
  };

  const prodTitle = uiLabel(product.name_ar, product.name_en, langMode);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${product.emoji || '🍽️'} ${prodTitle}`}
      subtitle={`${uiLabel('السعر الأساسي:', 'Base Price:', langMode)} ${formatMoney(product.price, currencyCode, currencySymbol)}`}
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        {existingCartItem && existingCartItem.qty > 1 && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 space-y-2">
            <p className="text-[11px] font-extrabold text-amber-950">
              {uiLabel(
                `يوجد (${existingCartItem.qty}) قطع من هذا الصنف في السلة — طبّق التخصيص على:`,
                `You have (${existingCartItem.qty}) pcs in cart — apply customization to:`,
                langMode
              )}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setQtyScope('split_one')}
                className={`btn btn-sm h-9 ${
                  qtyScope === 'split_one' ? 'btn-primary' : 'btn-secondary'
                }`}
              >
                {uiLabel(
                  `قطعة واحدة (1 من ${existingCartItem.qty})`,
                  `1 piece only`,
                  langMode
                )}
              </button>
              <button
                type="button"
                onClick={() => setQtyScope('apply_all')}
                className={`btn btn-sm h-9 ${
                  qtyScope === 'apply_all' ? 'btn-primary' : 'btn-secondary'
                }`}
              >
                {uiLabel(
                  `كل الكمية (${existingCartItem.qty})`,
                  `All (${existingCartItem.qty} pcs)`,
                  langMode
                )}
              </button>
            </div>
          </div>
        )}

        {modifiers.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-extrabold text-forest">
                {uiLabel('➕ الإضافات الاختيارية:', '➕ Extra Add-ons:', langMode)}
              </p>
              <span className="text-[10px] font-bold text-gray-600">
                {uiLabel('اختياري', 'Optional', langMode)}
              </span>
            </div>
            <div className="space-y-2">
              {modifiers.map((m) => {
                const checked = selectedModIds.includes(m.id);
                const mEn = m.name_en || smartTranslateFoodPhraseEn(m.name_ar);
                const label = uiLabel(m.name_ar, mEn, langMode);
                return (
                  <label
                    key={m.id}
                    className={`flex items-center justify-between gap-3 p-3 rounded-2xl border cursor-pointer transition-colors ${
                      checked
                        ? 'border-forest bg-forest-soft'
                        : 'border-gray-200 bg-stoneBg hover:border-forest'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <input name="product_customization_modal_checkbox_1"
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMod(m.id)}
                        className="w-4 h-4 rounded"
                      />
                      <span className="text-xs sm:text-sm font-extrabold text-gray-800">
                        {label}
                      </span>
                    </div>
                    <span className="text-xs font-extrabold text-forest shrink-0 whitespace-nowrap">
                      + {formatMoney(m.price, currencyCode, currencySymbol)}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-extrabold text-rose-700">
              {uiLabel('🚫 بدون مكونات (إزالة):', '🚫 Without (Removals):', langMode)}
            </p>
            <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 text-[10px] font-extrabold border border-rose-200">
              {uiLabel('مجاناً', 'Free', langMode)}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {removals.map((r) => {
              const active = selectedRemIds.includes(r.id);
              const rEn = r.name_en || smartTranslateFoodPhraseEn(r.name_ar);
              const label = uiLabel(r.name_ar, rEn, langMode, ' / ');
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleRem(r.id)}
                  className={`btn btn-sm ${
                    active ? 'btn-danger-solid' : 'btn-danger'
                  }`}
                >
                  <span>{active ? '✓' : '🚫'}</span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="mod-item-note-input" className="block text-xs font-extrabold text-gray-700">
            {uiLabel('📝 ملاحظة خاصة على الصنف (اختياري):', '📝 Special Item Note (Optional):', langMode)}
          </label>
          <input
            id="mod-item-note-input"
            type="text"
            value={itemNote}
            onChange={(e) => setItemNote(e.target.value)}
            placeholder={uiLabel(
              'مثال: بدون ملح، صوص جانبي، استواء كامل...',
              'e.g. No salt, sauce on side, well done...',
              langMode
            )}
            className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
          />
        </div>

        <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-700">
            {uiLabel('سعر القطعة بعد التخصيص:', 'Customized Item Price:', langMode)}
          </span>
          <strong className="text-base font-extrabold text-forest">
            {formatMoney(computedPrice, currencyCode, currencySymbol)}
          </strong>
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <button type="button" onClick={handleConfirm} className="btn btn-primary btn-md flex-1">
            {existingCartItem
              ? uiLabel('✓ حفظ التخصيص في السلة', '✓ Save Customization', langMode)
              : uiLabel('+ إضافة إلى السلة', '+ Add to Cart', langMode)}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[90px]">
            {uiLabel('إلغاء', 'Cancel', langMode)}
          </button>
        </div>
      </div>
    </Modal>
  );
}
