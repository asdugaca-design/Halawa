import { channelLabel, isAppOrder } from '../../services/channels';
import { visibleModifiers } from '../../services/itemOptions';
import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui';
import type { DisplayLangMode } from '../../contracts/constants';
import type { Order, Tenant } from '../../contracts/types';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import { getOrderCreditPortion } from '../../services/creditLedger';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { formatDateTime, triggerElementPrint } from '../../services/formatters';
import { getReceiptTitleAr, getTaxQrVatNumber } from '../../services/saudiCompliance';
import {
  buildInvoiceWhatsAppMessage,
  sendWhatsAppMessage,
} from '../../services/whatsappAutomation';
import {
  formatAmountNumber,
  formatMoney,
  generateZatcaTlvBase64,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { isAutoPrintPrepEnabled, isSweetsOrBakeryBusiness } from '../../services/sweetsMode';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface ReceiptModalProps {
  open: boolean;
  onClose: () => void;
  order: Order | null;
  tenant: Tenant;
  langMode?: DisplayLangMode;
  canRefund?: boolean;
  isFullyReturned?: boolean;
  onRingPager?: (order: Order) => void | Promise<void>;
  onOpenReturn?: (order: Order) => void;
}

export function PrintableKitchenTicket({
  order,
  langMode = 'both',
  elementId = 'printable-kitchen-ticket',
  prepLabelAr = 'تذكرة تحضير الطلب',
  prepLabelEn = 'ORDER PREP TICKET',
}: {
  order: Order | null;
  langMode?: DisplayLangMode;
  elementId?: string;
  prepLabelAr?: string;
  prepLabelEn?: string;
}) {
  if (!order) return null;
  const typeText =
    channelLabel(order)
      ? channelLabel(order)
      : order.order_type === 'dine_in'
      ? `${uiLabel('محلي — طاولة', 'Dine-In — Table', langMode)} ${order.table_number || '1'}`
      : uiLabel('استلام مباشر / سفري', 'Direct Pickup / Takeaway', langMode);

  return (
    <div id={elementId} className="hidden print:block text-gray-900 bg-white p-3 text-right">
      <div className="text-center border-b-2 border-gray-900 pb-2 mb-2">
        <div className="text-xs font-extrabold">
          📋 {uiLabel(prepLabelAr, prepLabelEn, langMode)}
        </div>
        <div className="text-2xl font-black tracking-wide my-0.5">
          {order.pager_number || order.invoice_number}
        </div>
        <div className="text-xs font-extrabold">{typeText}</div>
        <div className="text-[11px] mt-0.5">
          #{order.invoice_number} • {formatDateTime(order.created_at)}
        </div>
        {(order.customer_name || order.customer_phone) && (
          <div className="text-xs font-extrabold mt-0.5">
            👤 {order.customer_name} {order.customer_phone}
          </div>
        )}
      </div>

      {order.notes && (
        <div className="border-2 border-dashed border-gray-900 p-1.5 mb-2 text-xs font-extrabold">
          📝 {order.notes}
        </div>
      )}

      <div>
        {(order.items || []).map((item, idx) => {
          const titleDisplay = uiLabel(item.name_ar, item.name_en, langMode, ' / ');
          return (
            <div key={`${item.cart_key}_${idx}`} className="border-b border-dashed border-gray-400 py-1.5">
              <div className="flex justify-between items-start gap-2 text-sm font-black">
                <span>{titleDisplay}</span>
                <span className="border-2 border-gray-900 rounded px-1.5 text-base">×{item.qty}</span>
              </div>
              {visibleModifiers(item.modifiers).map((m) => (
                <div key={m.id} className="text-xs font-extrabold pr-2.5">
                  + {uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                </div>
              ))}
              {(item.removals || []).map((r) => (
                <div key={r.id} className="text-xs font-extrabold pr-2.5 underline">
                  🚫 {uiLabel(r.name_ar, r.name_en || smartTranslateFoodPhraseEn(r.name_ar), langMode)}
                </div>
              ))}
              {item.item_note && (
                <div className="text-xs font-extrabold pr-2.5">
                  📝 {uiLabel(item.item_note, smartTranslateFoodPhraseEn(item.item_note) || item.item_note, langMode)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ReceiptModal({
  open,
  onClose,
  order,
  tenant,
  langMode = 'both',
  canRefund = false,
  isFullyReturned = false,
  onRingPager,
  onOpenReturn,
}: ReceiptModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [paperWidth, setPaperWidth] = useState<'print-thermal-80' | 'print-thermal-58'>('print-thermal-80');
  const [printingEscPos, setPrintingEscPos] = useState(false);
  const [sendingWhatsApp, setSendingWhatsApp] = useState(false);
  const [ringingPager, setRingingPager] = useState(false);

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

  useEffect(() => {
    if (!open || !order) {
      setQrDataUrl('');
      return;
    }

    const qrVat = getTaxQrVatNumber(tenant);
    if (!qrVat) {
      setQrDataUrl('');
      return;
    }

    let cancelled = false;
    const tlvDecimals = Math.max(2, getCurrencyInfo(tenant.currency_code).decimals);
    const tlv = generateZatcaTlvBase64(
      tenant.name_ar,
      qrVat,
      order.created_at,
      order.total,
      order.vat_amount,
      tlvDecimals
    );

    import('qrcode')
      .then((QRCode) => QRCode.toDataURL(tlv, { width: 120, margin: 1, errorCorrectionLevel: 'M' }))
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [open, order, tenant.name_ar, tenant.vat_number, tenant.currency_code]);

  if (!order) return null;

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  return (
    <Modal open={open} onClose={onClose} title="🧾 معاينة الفاتورة الحرارية" maxWidthClass="max-w-sm">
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

        {/* Printable Thermal Receipt Surface */}
        <div
          id="printable-receipt-area"
          className="p-4 text-center text-gray-800 space-y-3 bg-white border border-gray-200 rounded-2xl"
        >
          <div className="border-b border-dashed border-gray-300 pb-3">
            <div className="w-11 h-11 rounded-xl bg-forest text-white mx-auto flex items-center justify-center text-2xl mb-1.5 overflow-hidden">
              {tenant.logo_url ? (
                <img src={tenant.logo_url} alt={tenant.name_ar} className="w-full h-full object-cover" />
              ) : (
                tenant.logo_emoji || '🌿'
              )}
            </div>
            <h3 className="font-extrabold text-base text-gray-900">{tenant.name_ar}</h3>
            {(tenant.address || tenant.vat_number) && (
              <p className="text-[10px] text-gray-500 font-semibold">
                {[tenant.address, tenant.vat_number ? `الرقم الضريبي: ${tenant.vat_number}` : '']
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            )}
            <p className="text-[11px] text-gray-500 font-bold mt-0.5">{getReceiptTitleAr(tenant)}</p>
            <p className="text-xs font-mono font-bold text-forest mt-1">#{order.invoice_number}</p>
          </div>

          <div className="text-[11px] text-gray-600 space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-right">
            <div className="flex justify-between">
              <span>التاريخ والوقت:</span>
              <span className="font-semibold">{formatDateTime(order.created_at)}</span>
            </div>
            <div className="flex justify-between">
              <span>نوع الطلب:</span>
              <span className="font-semibold">
                {channelLabel(order) || (order.order_type === 'dine_in' ? `محلي (طاولة ${order.table_number || '1'})` : 'سفري')}
              </span>
            </div>
            <div className="flex justify-between">
              <span>طريقة الدفع:</span>
              <span className="font-semibold">
                {order.payment_method === 'credit'
                  ? '📋 آجل (ذمم عملاء)'
                  : order.payment_method === 'split'
                  ? `مقسّم (نقدي ${formatAmountNumber(order.cash_paid, tenant.currency_code)} + شبكة ${formatAmountNumber(order.card_paid, tenant.currency_code)})`
                  : order.payment_method === 'cash'
                  ? 'نقدي (Cash)'
                  : isAppOrder(order)
                  ? `عن طريق ${order.sale_info?.channel_name || 'التطبيق'}`
                  : 'شبكة / مدى'}
              </span>
            </div>
            {order.pricing_tier === 'wholesale' && (
              <div className="flex justify-between text-indigo-800 font-bold">
                <span>فئة التسعير:</span>
                <span>🏪 أسعار الجملة (محلات)</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>المصدر:</span>
              <span className="font-semibold">
                {order.source === 'QR' ? 'منيو الزبون (QR)' : 'شاشة الكاشير'}
              </span>
            </div>
            {order.pager_number && !order.tenant_id?.includes('demo') && (
              <div className="flex justify-between text-forest font-extrabold">
                <span>رقم الطلب / التسليم:</span>
                <span className="font-mono">{order.pager_number}</span>
              </div>
            )}
            {(order.customer_name || order.customer_phone) && (
              <div className="flex justify-between text-gray-800 font-bold">
                <span>👤 العميل:</span>
                <span className="font-extrabold">
                  {[order.customer_name, order.customer_phone].filter(Boolean).join(' • ')}
                </span>
              </div>
            )}
            {order.notes && (
              <div className="flex justify-between text-amber-800 font-bold">
                <span>📝 ملاحظة:</span>
                <span className="font-extrabold">{order.notes}</span>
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
              {(order.items || []).map((item, idx) => (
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
              <span>{fmt(order.subtotal)}</span>
            </div>
            {order.discount_amount > 0 && (
              <div className="flex justify-between text-rose-600">
                <span>الخصم:</span>
                <span>- {fmt(order.discount_amount)}</span>
              </div>
            )}
            <div className="flex justify-between text-gray-600">
              <span>
                {order.vat_mode === 'none' || Number(order.vat_amount) <= 0
                  ? 'الضريبة (0%):'
                  : `ضريبة القيمة المضافة${order.vat_mode === 'inclusive' ? ' (شاملة)' : ''}${
                      tenant.vat_rate > 0 ? ` (${tenant.vat_rate}%)` : ''
                    }:`}
              </span>
              <span>{fmt(order.vat_amount)}</span>
            </div>
            <div className="flex justify-between font-extrabold text-sm text-gray-900 pt-1.5 border-t border-gray-300">
              <span>الإجمالي المستحق:</span>
              <span>{fmt(order.total)}</span>
            </div>

            {order.payment_method === 'cash' && order.cash_received > 0 && (
              <div className="pt-1 text-[11px] text-gray-600 space-y-0.5">
                <div className="flex justify-between">
                  <span>المدفوع نقداً:</span>
                  <span className="font-bold">{fmt(order.cash_received)}</span>
                </div>
                <div className="flex justify-between text-emerald-700 font-extrabold">
                  <span>الباقي للعميل:</span>
                  <span>{fmt(order.cash_change)}</span>
                </div>
              </div>
            )}
            {order.payment_method === 'split' && (
              <div className="pt-1 text-[11px] text-gray-600 space-y-0.5">
                <div className="flex justify-between">
                  <span>المدفوع نقداً:</span>
                  <span className="font-bold">{fmt(order.cash_paid)}</span>
                </div>
                <div className="flex justify-between">
                  <span>المدفوع شبكة:</span>
                  <span className="font-bold">{fmt(order.card_paid)}</span>
                </div>
              </div>
            )}
            {order.payment_method === 'credit' && (
              <div className="pt-1.5 mt-1 border-t border-dashed border-amber-300 text-[11px] space-y-0.5 bg-amber-50/70 rounded-lg p-2">
                {roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), dec) > 0 && (
                  <div className="flex justify-between text-emerald-800 font-bold">
                    <span>
                      دفعة مقدمة ({Number(order.cash_paid) > 0 ? 'نقدي' : 'شبكة'}):
                    </span>
                    <span>
                      {fmt(roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), dec))}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-amber-950 font-extrabold">
                  <span>المتبقي بالآجل (على الحساب):</span>
                  <span>{fmt(getOrderCreditPortion(order, dec))}</span>
                </div>
                {order.due_date && (
                  <div className="flex justify-between text-amber-900 font-bold">
                    <span>تاريخ الاستحقاق:</span>
                    <span className="font-mono" dir="ltr">
                      {order.due_date}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-dashed border-gray-300 text-[11px] text-gray-500 space-y-2">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="ZATCA TLV QR" className="w-28 h-28 mx-auto rounded-lg" />
            ) : !getTaxQrVatNumber(tenant) ? null : (
              <div className="w-28 h-28 mx-auto rounded-lg bg-stoneBg flex items-center justify-center text-[10px]">
                ZATCA QR
              </div>
            )}
            <p className="font-bold text-gray-700">
              {tenant.footer_note || 'شكراً لزيارتكم وبالعافية!'}
            </p>
            {getTaxQrVatNumber(tenant) && (
              <p className="text-[10px]">رمز الفاتورة الضريبية (هيئة الزكاة والضريبة والجمارك)</p>
            )}
          </div>
        </div>

        {/* Printable Offscreen Prep/Kitchen Ticket */}
        <PrintableKitchenTicket
          order={order}
          langMode={tenant.kds_lang_mode || langMode}
          prepLabelAr={isSweetsOrBakeryBusiness(tenant) ? 'تذكرة تحضير الطلب' : 'تذكرة تحضير المطبخ'}
          prepLabelEn={isSweetsOrBakeryBusiness(tenant) ? 'ORDER PREP TICKET' : 'KITCHEN ORDER TICKET'}
        />

        {/* Dual Print Prompt when autoPrintPrepTicket is enabled */}
        {isAutoPrintPrepEnabled(tenant) && (
          <div className="rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-extrabold text-amber-950">
              📋 وضع الطباعة المزدوجة مفعّل (فاتورة عميل + تذكرة تحضير)
            </span>
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-kitchen-ticket', paperWidth)}
              className="btn btn-accent btn-sm !h-7 shrink-0"
            >
              🖨️ اطبع التحضير
            </button>
          </div>
        )}

        {/* Footer Actions */}
        <div className="space-y-2 pt-1">
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-receipt-area', paperWidth)}
              className={`btn btn-primary btn-md ${onRingPager ? 'col-span-2' : 'col-span-3'}`}
            >
              <span>🖨️</span>
              <span>طباعة الفاتورة</span>
            </button>
            {onRingPager && (
              <button
                type="button"
                disabled={ringingPager}
                onClick={async () => {
                  if (ringingPager) return;
                  const auth = useAuthStore.getState();
                  if (!auth.isSuperAdmin && !hasSubscriptionFeature(tenant, auth.planMatrix, 'kdsPager')) {
                    auth.openFeatureLockedModal('kdsPager');
                    return;
                  }
                  setRingingPager(true);
                  try {
                    await onRingPager(order);
                  } catch (err) {
                    useUiStore
                      .getState()
                      .showToast(err instanceof Error ? err.message : 'تعذر إرسال نداء البيجر', 'rose');
                  } finally {
                    setRingingPager(false);
                  }
                }}
                className="btn btn-accent btn-md"
                title="نداء الزبون برقم البيجر"
              >
                <span>🔔</span>
                <span>{ringingPager ? '...' : 'نداء'}</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-kitchen-ticket', paperWidth)}
              className="btn btn-secondary btn-sm h-9"
            >
              <span>{isSweetsOrBakeryBusiness(tenant) ? '🧁' : '👨‍🍳'}</span>
              <span>{isSweetsOrBakeryBusiness(tenant) ? 'تذكرة التحضير' : 'المطبخ'}</span>
            </button>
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
                  const { buildSmartEscPosReceiptBytes, getEscPosConfig, sendRawEscPosBytes } = await import(
                    '../../services/escpos'
                  );
                  const cfg = {
                    ...getEscPosConfig(),
                    paperWidth: (paperWidth === 'print-thermal-58' ? 58 : 80) as 58 | 80,
                  };
                  if (cfg.driver === 'ipad_airprint') {
                    triggerElementPrint('printable-receipt-area', paperWidth);
                    return;
                  }
                  const bytes = buildSmartEscPosReceiptBytes(order, tenant, cfg);
                  const res = await sendRawEscPosBytes(bytes, cfg);
                  if (res.ok) {
                    useUiStore.getState().showToast('⚡ تم إرسال الفاتورة الحرارية العربية بنجاح', 'forest');
                  } else {
                    useUiStore.getState().showToast(res.error || 'تعذر الاتصال بطابعة ESC/POS', 'amber');
                  }
                } catch (err) {
                  useUiStore
                    .getState()
                    .showToast(err instanceof Error ? err.message : 'تعذر الاتصال بطابعة ESC/POS', 'rose');
                } finally {
                  setPrintingEscPos(false);
                }
              }}
              className="btn btn-secondary btn-sm h-9"
              title="طباعة حرارية عربية مباشرة ESC/POS (WebUSB / WebBluetooth / WebSerial / iPad / TCP 9100)"
            >
              <span>⚡</span>
              <span>{printingEscPos ? 'جاري...' : 'ESC/POS'}</span>
            </button>
            <button
              type="button"
              disabled={sendingWhatsApp}
              onClick={async () => {
                if (sendingWhatsApp) return;
                setSendingWhatsApp(true);
                try {
                  const text = buildInvoiceWhatsAppMessage(order, tenant);
                  const res = await sendWhatsAppMessage({
                    phone: order.customer_phone || '',
                    text,
                    tenant,
                    allowFallbackToWaMe: true,
                  });
                  if (res.ok && res.via !== 'wa_me') {
                    useUiStore.getState().showToast('💬 تم إرسال الفاتورة عبر بوابة واتساب الآلية بنجاح', 'forest');
                  } else if (res.error) {
                    useUiStore.getState().showToast(`ℹ️ ${res.error}`, 'amber');
                  }
                } finally {
                  setSendingWhatsApp(false);
                }
              }}
              className="btn btn-secondary btn-sm h-9"
            >
              <span>💬</span>
              <span>{sendingWhatsApp ? 'جاري...' : 'واتساب'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {canRefund && !isFullyReturned && onOpenReturn && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenReturn(order);
                }}
                className="btn btn-danger btn-md flex-1"
              >
                <span>↩️</span>
                <span>إصدار مرتجع</span>
              </button>
            )}
            <button type="button" onClick={onClose} className="btn btn-ghost btn-md flex-1">
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
