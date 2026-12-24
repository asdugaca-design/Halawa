import { useState } from 'react';
import { Modal } from '../../components/ui';
import type { CreditNote, CustomerPayment, Order, Shift, Tenant } from '../../contracts/types';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { formatDateTime, shareZReportWhatsApp, triggerElementPrint } from '../../services/formatters';
import { computeShiftMetrics, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { useWords } from '../../stores/viewLevel';

interface ZReportModalProps {
  open: boolean;
  onClose: () => void;
  shift: Shift | null;
  orders: Order[];
  creditNotes: CreditNote[];
  customerPayments?: CustomerPayment[];
  tenant: Tenant;
}

export function ZReportModal({
  open,
  onClose,
  shift,
  orders,
  creditNotes,
  customerPayments = [],
  tenant,
}: ZReportModalProps) {
  const w = useWords();
  const [printingEscPos, setPrintingEscPos] = useState(false);

  if (!shift) return null;

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const metrics = computeShiftMetrics(shift, orders, creditNotes, dec, customerPayments);
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const diff = shift.status === 'closed' && shift.variance !== null ? roundMoney(shift.variance, dec) : null;

  return (
    <Modal open={open} onClose={onClose} title={`📊 ${w('shiftReport')}`} maxWidthClass="max-w-sm">
      <div className="space-y-3">
        <div
          id="printable-zreport-area"
          className="p-4 text-center text-gray-800 space-y-3 bg-white border border-gray-200 rounded-2xl text-xs"
        >
          <div className="border-b border-dashed border-gray-300 pb-3">
            <div className="text-2xl mb-1">{tenant.logo_emoji || '🌿'}</div>
            <h3 className="font-extrabold text-base text-gray-900">{tenant.name_ar}</h3>
            <p className="text-[11px] font-extrabold text-forest">تقرير إغلاق الوردية (Z-Report)</p>
            <p className="font-mono font-bold text-gray-600 mt-0.5">{shift.shift_number}</p>
          </div>

          <div className="text-right space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-[11px]">
            <div className="flex justify-between">
              <span>وقت الفتح:</span>
              <span className="font-bold">{formatDateTime(shift.opened_at)}</span>
            </div>
            <div className="flex justify-between">
              <span>وقت الإغلاق:</span>
              <span className="font-bold">
                {shift.closed_at ? formatDateTime(shift.closed_at) : 'مفتوحة الآن'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>فتح بواسطة:</span>
              <span className="font-bold">{shift.opened_by_name}</span>
            </div>
            {shift.closed_by_name && (
              <div className="flex justify-between">
                <span>أُغلقت بواسطة:</span>
                <span className="font-bold">{shift.closed_by_name}</span>
              </div>
            )}
          </div>

          <div className="text-right space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-[11px]">
            <p className="font-extrabold text-gray-800 mb-1">ملخص المبيعات والمرتجعات:</p>
            <div className="flex justify-between">
              <span>عدد فواتير البيع:</span>
              <strong>{metrics.orders_count}</strong>
            </div>
            <div className="flex justify-between">
              <span>مبيعات نقدية:</span>
              <strong>{fmt(metrics.cash_sales)}</strong>
            </div>
            <div className="flex justify-between">
              <span>مبيعات شبكة / مدى:</span>
              <strong>{fmt(metrics.card_sales)}</strong>
            </div>
            {(metrics.app_sales || 0) > 0 && (
              <div className="flex justify-between text-gray-600">
                <span>منها عن طريق تطبيقات التوصيل (ليست في جهاز الشبكة):</span>
                <strong>{fmt(metrics.app_sales || 0)}</strong>
              </div>
            )}
            {(metrics.credit_sales || 0) > 0 && (
              <div className="flex justify-between text-amber-800">
                <span>مبيعات آجل (ذمم عملاء):</span>
                <strong>{fmt(metrics.credit_sales || 0)}</strong>
              </div>
            )}
            <div className="flex justify-between">
              <span>إجمالي الخصومات:</span>
              <strong>{fmt(metrics.total_discounts)}</strong>
            </div>
            <div className="flex justify-between text-rose-600">
              <span>عدد إشعارات المرتجع:</span>
              <strong>{metrics.returns_count} إشعار</strong>
            </div>
            <div className="flex justify-between text-rose-600">
              <span>مرتجعات نقدية:</span>
              <strong>- {fmt(metrics.cash_refunds)}</strong>
            </div>
            <div className="flex justify-between text-rose-600">
              <span>مرتجعات شبكة:</span>
              <strong>- {fmt(metrics.card_refunds)}</strong>
            </div>
            {(metrics.credit_refunds || 0) > 0 && (
              <div className="flex justify-between text-rose-600">
                <span>مرتجعات خُصمت من الآجل:</span>
                <strong>- {fmt(metrics.credit_refunds || 0)}</strong>
              </div>
            )}
            <div className="flex justify-between">
              <span>صافي الضريبة المحصّلة:</span>
              <strong>{fmt(metrics.total_vat_collected)}</strong>
            </div>
            <div className="flex justify-between font-extrabold text-forest pt-1 border-t border-gray-200">
              <span>صافي مبيعات الوردية:</span>
              <strong>{fmt(metrics.net_sales_with_vat)}</strong>
            </div>
          </div>

          <div className="text-right space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-[11px]">
            <p className="font-extrabold text-gray-800 mb-1">مطابقة صندوق الكاشير:</p>
            <div className="flex justify-between">
              <span>العهدة الافتتاحية:</span>
              <strong>{fmt(metrics.opening_cash)}</strong>
            </div>
            <div className="flex justify-between">
              <span>+ إيداعات نقدية:</span>
              <strong>{fmt(metrics.total_cash_in)}</strong>
            </div>
            {(metrics.credit_cash_collections || 0) > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>+ تحصيلات آجل نقدية:</span>
                <strong>{fmt(metrics.credit_cash_collections || 0)}</strong>
              </div>
            )}
            <div className="flex justify-between">
              <span>- مسحوبات نقدية:</span>
              <strong>{fmt(metrics.total_cash_out)}</strong>
            </div>
            <div className="flex justify-between font-extrabold">
              <span>النقد المتوقع بالصندوق:</span>
              <strong>{fmt(metrics.expected_cash)}</strong>
            </div>
            {(metrics.credit_card_collections || 0) > 0 && (
              <div className="flex justify-between text-blue-700">
                <span>تحصيلات آجل (شبكة/تحويل):</span>
                <strong>{fmt(metrics.credit_card_collections || 0)}</strong>
              </div>
            )}
            {shift.status === 'closed' && shift.actual_cash !== null && (
              <div className="flex justify-between font-extrabold text-forest">
                <span>الجرد الفعلي المعدود:</span>
                <strong>{fmt(shift.actual_cash)}</strong>
              </div>
            )}
            <div className="flex justify-between pt-1 border-t border-gray-200">
              <span>نتيجة المطابقة:</span>
              {diff === null ? (
                <span className="text-gray-500">مفتوحة</span>
              ) : Math.abs(diff) < Math.pow(10, -dec) / 2 ? (
                <strong className="text-emerald-700">مطابق تماماً ({fmt(0)})</strong>
              ) : diff < 0 ? (
                <strong className="text-rose-600">عجز نقدي: {fmt(diff)}</strong>
              ) : (
                <strong className="text-amber-700">زيادة نقدية: +{fmt(diff)}</strong>
              )}
            </div>
          </div>

          {shift.notes && <p className="text-[10px] text-gray-500 text-right">ملاحظة: {shift.notes}</p>}
          <p className="text-[10px] text-gray-600">حلويات POS SaaS • Z-Report</p>
        </div>

        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => {
              void import('../../services/escpos')
                .then(({ getEscPosConfig }) => {
                  if (!document.getElementById('printable-zreport-area')) return;
                  const paperClass =
                    getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                  triggerElementPrint('printable-zreport-area', paperClass);
                })
                .catch(() => {
                  if (document.getElementById('printable-zreport-area')) {
                    triggerElementPrint('printable-zreport-area', 'print-thermal-80');
                  }
                });
            }}
            className="btn btn-primary btn-md w-full"
          >
            🖨️ طباعة تقرير الوردية (Z-Report)
          </button>
          <div className="grid grid-cols-3 gap-1.5">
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
                  const { buildEscPosZReportBytes, getEscPosConfig, sendRawEscPosBytes } = await import(
                    '../../services/escpos'
                  );
                  const cfg = getEscPosConfig();
                  const bytes = buildEscPosZReportBytes(shift, metrics, tenant, cfg);
                  const res = await sendRawEscPosBytes(bytes, cfg);
                  if (res.ok) {
                    useUiStore.getState().showToast('⚡ تم إرسال تقرير Z لطابعة ESC/POS بنجاح', 'forest');
                  } else {
                    useUiStore.getState().showToast(res.error || 'تعذر الاتصال بطابعة ESC/POS', 'amber');
                  }
                } catch (err) {
                  useUiStore
                    .getState()
                    .showToast(err instanceof Error ? err.message : 'تعذر الطباعة عبر ESC/POS', 'rose');
                } finally {
                  setPrintingEscPos(false);
                }
              }}
              className="btn btn-secondary btn-sm h-9"
              title="طباعة حرارية مباشرة ESC/POS"
            >
              {printingEscPos ? '⏳ ...' : '⚡ ESC/POS'}
            </button>
            <button
              type="button"
              onClick={() => shareZReportWhatsApp(shift, metrics, tenant)}
              className="btn btn-secondary btn-sm h-9"
            >
              💬 واتساب
            </button>
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm h-9">
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
