import { visibleModifiers } from '../../services/itemOptions';
import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui';
import type { DisplayLangMode } from '../../contracts/constants';
import type { Coupon, TableTab, Tenant } from '../../contracts/types';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { formatDateTime, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import {
  computeCouponDiscountAmount,
  computeOrderTotals,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface PreCheckModalProps {
  open: boolean;
  onClose: () => void;
  tab: TableTab | null;
  tenant: Tenant;
  coupons?: Coupon[];
  langMode?: DisplayLangMode;
  onProceedToPay?: (tab: TableTab) => void;
}

export function PreCheckModal({
  open,
  onClose,
  tab,
  tenant,
  coupons = [],
  langMode = 'both',
  onProceedToPay,
}: PreCheckModalProps) {
  const [paperWidth, setPaperWidth] = useState<'print-thermal-80' | 'print-thermal-58'>(
    'print-thermal-80'
  );
  const [printingEscPos, setPrintingEscPos] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void import('../../services/escpos')
      .then(({ getEscPosConfig }) => {
        if (!cancelled) {
          setPaperWidth(
            getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80'
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;

  const totals = useMemo(() => {
    if (!tab) return null;
    const rawSubtotal = roundMoney(
      (tab.items || []).reduce((sum, i) => sum + roundMoney(i.unit_price * i.qty, dec), 0),
      dec
    );
    const todayIso = toLocalDateIso();
    const rawCode = tab.coupon_code ? String(tab.coupon_code).trim().toUpperCase() : '';
    const matchedCoupon = rawCode
      ? coupons.find(
          (c) =>
            c.tenant_id === tab.tenant_id &&
            c.code.toUpperCase() === rawCode &&
            c.active &&
            (!c.expires_at || c.expires_at >= todayIso)
        ) ?? null
      : null;
    const couponDiscount = computeCouponDiscountAmount(matchedCoupon, rawSubtotal, dec);
    return computeOrderTotals({
      items: tab.items || [],
      discountMode: tab.discount_mode === 'percent' ? 'percent' : 'fixed',
      discountValue: Number(tab.discount_input) || 0,
      couponDiscount,
      loyaltyDiscount: 0,
      vatMode: tenant.vat_mode,
      vatRate: tenant.vat_rate,
      decimals: dec,
    });
  }, [tab, coupons, tenant.vat_mode, tenant.vat_rate, dec]);

  if (!tab || !totals) return null;

  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const printedAtIso = new Date().toISOString();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`🧾 كشف حساب مبدئي — طاولة ${tab.table_number}`}
      subtitle="مسودة حساب للعميل قبل السداد وإصدار الفاتورة الضريبية"
      maxWidthClass="max-w-sm"
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between bg-stoneBg rounded-xl px-3 py-1.5 border border-gray-200 text-xs">
          <span className="font-bold text-gray-600">مقاس الورق الحراري:</span>
          <div className="segmented-group">
            <button
              type="button"
              onClick={() => setPaperWidth('print-thermal-80')}
              className={`segmented-item ${paperWidth === 'print-thermal-80' ? 'is-active' : ''}`}
            >
              80mm
            </button>
            <button
              type="button"
              onClick={() => setPaperWidth('print-thermal-58')}
              className={`segmented-item ${paperWidth === 'print-thermal-58' ? 'is-active' : ''}`}
            >
              58mm
            </button>
          </div>
        </div>

        {/* Printable Provisional Check Surface (Explicitly Non-Tax-Invoice per ZATCA) */}
        <div
          id="printable-precheck-slip"
          className="p-4 text-center text-gray-800 space-y-3 bg-white border border-gray-200 rounded-2xl"
        >
          <div className="border-b border-dashed border-gray-300 pb-3 space-y-1">
            <div className="w-11 h-11 rounded-xl bg-forest text-white mx-auto flex items-center justify-center text-2xl mb-1 overflow-hidden">
              {tenant.logo_url ? (
                <img
                  src={tenant.logo_url}
                  alt={tenant.name_ar}
                  className="w-full h-full object-cover"
                />
              ) : (
                tenant.logo_emoji || '🌿'
              )}
            </div>
            <h3 className="font-extrabold text-base text-gray-900">{tenant.name_ar}</h3>
            {tenant.address && (
              <p className="text-[10px] text-gray-500 font-semibold">{tenant.address}</p>
            )}
            <div className="mt-1.5 py-1 px-2 rounded-lg border-2 border-dashed border-amber-500 bg-amber-50 text-amber-950">
              <p className="text-xs font-black">كشف حساب مبدئي — ليست فاتورة ضريبية</p>
              <p className="text-[10px] font-bold">PROVISIONAL CHECK — NOT A TAX INVOICE</p>
            </div>
            <p className="text-sm font-black text-forest pt-1">
              🍽️ طاولة {tab.table_number}
              {tab.rounds_count > 0 ? ` • جولة ${tab.rounds_count}` : ''}
            </p>
          </div>

          <div className="text-[11px] text-gray-600 space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-right">
            <div className="flex justify-between">
              <span>وقت فتح الطاولة:</span>
              <span className="font-semibold">{formatDateTime(tab.opened_at)}</span>
            </div>
            <div className="flex justify-between">
              <span>وقت طباعة الكشف:</span>
              <span className="font-semibold">{formatDateTime(printedAtIso)}</span>
            </div>
            {tab.guests_count > 1 && (
              <div className="flex justify-between">
                <span>عدد الضيوف:</span>
                <span className="font-semibold">{tab.guests_count}</span>
              </div>
            )}
            {tab.opened_by_name && (
              <div className="flex justify-between">
                <span>المضيف / الكاشير:</span>
                <span className="font-semibold">{tab.opened_by_name}</span>
              </div>
            )}
            {(tab.customer_name || tab.customer_phone) && (
              <div className="flex justify-between text-gray-800 font-bold">
                <span>👤 العميل:</span>
                <span className="font-extrabold">
                  {[tab.customer_name, tab.customer_phone].filter(Boolean).join(' • ')}
                </span>
              </div>
            )}
            {tab.notes && (
              <div className="flex justify-between text-amber-800 font-bold">
                <span>📝 ملاحظة:</span>
                <span className="font-extrabold">{tab.notes}</span>
              </div>
            )}
          </div>

          <table className="w-full text-right text-xs border-b border-dashed border-gray-300 pb-2">
            <thead>
              <tr className="text-[11px] text-gray-500 border-b border-gray-200">
                <th className="pb-1.5">الصنف</th>
                <th className="pb-1.5 text-center">الكمية</th>
                <th className="pb-1.5 text-left">الإجمالي</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {(tab.items || []).map((item, idx) => (
                <tr key={`${item.cart_key}_${idx}`}>
                  <td className="py-1.5 font-bold">
                    <div>{uiLabel(item.name_ar, item.name_en, langMode)}</div>
                    {visibleModifiers(item.modifiers).map((m) => (
                      <span key={m.id} className="block text-[10px] text-emerald-700 font-bold">
                        + {uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                      </span>
                    ))}
                    {(item.removals || []).map((r) => (
                      <span key={r.id} className="block text-[10px] text-rose-700 font-bold">
                        🚫 {uiLabel(r.name_ar, r.name_en || smartTranslateFoodPhraseEn(r.name_ar), langMode)}
                      </span>
                    ))}
                    {item.item_note && (
                      <span className="block text-[10px] text-amber-800 font-semibold">
                        📝 {item.item_note}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 text-center align-top">{item.qty}</td>
                  <td className="py-1.5 text-left font-bold align-top">
                    {formatAmountNumber(roundMoney(item.unit_price * item.qty, dec), tenant.currency_code)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="text-xs space-y-1 pt-1">
            <div className="flex justify-between text-gray-600">
              <span>المجموع الفرعي:</span>
              <span>{fmt(totals.rawSubtotal)}</span>
            </div>
            {totals.totalDiscount > 0 && (
              <div className="flex justify-between text-rose-600 font-bold">
                <span>
                  الخصم{tab.coupon_code ? ` (${tab.coupon_code})` : ''}:
                </span>
                <span>- {fmt(totals.totalDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between text-gray-600">
              <span>
                {tenant.vat_mode === 'none'
                  ? 'الضريبة (معفى 0%):'
                  : tenant.vat_mode === 'inclusive'
                  ? `الضريبة المضمّنة (${tenant.vat_rate}%):`
                  : `ضريبة القيمة المضافة (${tenant.vat_rate}%):`}
              </span>
              <span>{fmt(totals.vatAmount)}</span>
            </div>
            <div className="flex justify-between items-center text-base font-black text-forest pt-1.5 border-t border-gray-200">
              <span>المبلغ المستحق للدفع:</span>
              <span>{fmt(totals.grandTotal)}</span>
            </div>
            {tab.guests_count > 1 && totals.grandTotal > 0 && (
              <div className="flex justify-between text-[11px] font-bold text-gray-600 pt-0.5">
                <span>👥 حصة الفرد التقريبية (÷ {tab.guests_count}):</span>
                <span>{fmt(roundMoney(totals.grandTotal / tab.guests_count, dec))}</span>
              </div>
            )}
          </div>

          <div className="pt-2.5 border-t border-dashed border-gray-300 text-[10px] text-gray-500 space-y-1">
            <p className="font-extrabold text-gray-700">
              يرجى التوجه للكاشير للسداد وإصدار الفاتورة الضريبية الرسمية
            </p>
            <p>حلويات POS SaaS • كشف حساب مبدئي</p>
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-precheck-slip', paperWidth)}
              className="btn btn-primary btn-md flex-1"
            >
              <span>🖨️</span>
              <span>طباعة كشف الحساب</span>
            </button>
            {onProceedToPay && (
              <button
                type="button"
                onClick={() => {
                  onProceedToPay(tab);
                  onClose();
                }}
                className="btn btn-accent btn-md"
              >
                <span>💳</span>
                <span>فتح للسداد</span>
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={printingEscPos}
            onClick={async () => {
              if (printingEscPos) return;
              const auth = useAuthStore.getState();
              if (!auth.isSuperAdmin && !hasSubscriptionFeature(tenant, auth.planMatrix, 'escPos')) {
                auth.openFeatureLockedModal('escPos');
                return;
              }
              setPrintingEscPos(true);
              try {
                const { buildArabicPreCheckRasterBytes, getEscPosConfig, sendRawEscPosBytes } = await import(
                  '../../services/escpos'
                );
                const cfg = {
                  ...getEscPosConfig(),
                  paperWidth: (paperWidth === 'print-thermal-58' ? 58 : 80) as 58 | 80,
                };
                const bytes = buildArabicPreCheckRasterBytes(tab, tenant, totals, cfg);
                const res = await sendRawEscPosBytes(bytes, cfg);
                if (res.ok) {
                  useUiStore
                    .getState()
                    .showToast('⚡ تم إرسال كشف الحساب المبدئي لطابعة ESC/POS بنجاح', 'forest');
                } else {
                  useUiStore
                    .getState()
                    .showToast(res.error || 'تعذر الاتصال بطابعة ESC/POS', 'amber');
                }
              } catch (err) {
                useUiStore
                  .getState()
                  .showToast(err instanceof Error ? err.message : 'فشل الطباعة الحرارية', 'rose');
              } finally {
                setPrintingEscPos(false);
              }
            }}
            className="btn btn-secondary btn-sm w-full"
          >
            <span>⚡</span>
            <span>{printingEscPos ? 'جاري الإرسال للطابعة...' : 'طباعة مباشرة عبر طابعة حرارية (ESC/POS)'}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
