import { useState } from 'react';
import { Modal } from '../../components/ui';
import type { Tenant } from '../../contracts/types';
import { triggerElementPrint } from '../../services/formatters';
import { formatMoney } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { useUiStore } from '../../stores/uiStore';

export interface AccountingVoucherData {
  type: 'receipt' | 'payment';
  voucherNumber: string;
  date: string;
  partyName: string;
  partyPhone?: string;
  partyVat?: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  affectedRefs?: string[];
  previousBalance?: number;
  newBalance?: number;
  note?: string;
  actorName?: string;
}

interface AccountingVoucherModalProps {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  branchName?: string;
  voucher: AccountingVoucherData | null;
}

export function AccountingVoucherModal({
  open,
  onClose,
  tenant,
  branchName,
  voucher,
}: AccountingVoucherModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [printMode, setPrintMode] = useState<'print-a4' | 'print-thermal-80'>('print-a4');
  const [sendingWa, setSendingWa] = useState(false);

  if (!voucher) return null;

  const isReceipt = voucher.type === 'receipt';
  const title = isReceipt ? 'سند قبض (تحصيل من عميل)' : 'سند صرف (سداد لمورد)';
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const methodLabel =
    voucher.method === 'cash'
      ? 'نقدي (الخزينة)'
      : voucher.method === 'transfer'
        ? 'تحويل بنكي'
        : 'بطاقة / مدى';

  const handleSendWhatsApp = async () => {
    if (sendingWa) return;
    setSendingWa(true);
    try {
      const text = [
        `*${tenant.name_ar}*`,
        `${isReceipt ? '🧾' : '💵'} *${title}*`,
        `رقم السند: *${voucher.voucherNumber}*`,
        `التاريخ: ${voucher.date}`,
        `الطرف: *${voucher.partyName}*`,
        '━━━━━━━━━━━━',
        `• المبلغ: *${fmt(voucher.amount)}*`,
        `• طريقة الدفع: ${methodLabel}`,
        ...(voucher.affectedRefs && voucher.affectedRefs.length > 0
          ? [`• الفواتير المسوّاة: ${voucher.affectedRefs.join('، ')}`]
          : []),
        ...(voucher.newBalance != null ? [`• الرصيد المتبقي: *${fmt(voucher.newBalance)}*`] : []),
        ...(voucher.note ? [`• بيان: ${voucher.note}`] : []),
        '━━━━━━━━━━━━',
        'تم اعتماد السند إلكترونياً.',
      ].join('\n');

      const res = await sendWhatsAppMessage({
        phone: voucher.partyPhone || '',
        text,
        tenant,
        allowFallbackToWaMe: true,
      });
      if (res.ok && res.via !== 'wa_me') {
        showToast('💬 تم إرسال إشعار السند تلقائياً عبر واتساب', 'forest');
      } else if (res.error) {
        showToast(`ℹ️ ${res.error}`, 'amber');
      }
    } finally {
      setSendingWa(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidthClass="max-w-xl">
      <div className="space-y-4 text-xs">
        <div
          id="printable-accounting-voucher"
          className={`bg-white border border-gray-200 rounded-2xl p-5 space-y-4 ${
            printMode === 'print-thermal-80' ? 'max-w-[300px] mx-auto text-[11px]' : ''
          }`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-dashed border-gray-300 pb-3">
            <div>
              <h2 className="font-extrabold text-base text-gray-900">{tenant.name_ar}</h2>
              {branchName && <p className="text-[11px] text-gray-500">{branchName}</p>}
              {tenant.vat_number && (
                <p className="text-[10px] font-mono text-gray-500">الضريبي: {tenant.vat_number}</p>
              )}
            </div>
            <div className="text-left">
              <span
                className={`inline-block px-2.5 py-1 rounded-full font-extrabold text-[11px] ${
                  isReceipt ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                }`}
              >
                {title}
              </span>
              <p className="font-mono font-bold text-gray-700 mt-1">{voucher.voucherNumber}</p>
              <p className="text-[10px] text-gray-500 font-mono">{voucher.date}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-stoneBg/70 rounded-xl p-3 border border-gray-100">
            <div>
              <span className="text-[10px] text-gray-500 block">
                {isReceipt ? 'استلمنا من السيد / المحل:' : 'صرفنا للسيد / المورد:'}
              </span>
              <strong className="text-sm font-extrabold text-gray-900">{voucher.partyName}</strong>
              {voucher.partyPhone && (
                <p className="text-[10px] font-mono text-gray-500">{voucher.partyPhone}</p>
              )}
              {voucher.partyVat && (
                <p className="text-[10px] font-mono text-gray-500">ضريبي: {voucher.partyVat}</p>
              )}
            </div>
            <div className="sm:text-left">
              <span className="text-[10px] text-gray-500 block">مبلغ وقدره:</span>
              <strong
                className={`text-xl font-extrabold ${
                  isReceipt ? 'text-emerald-700' : 'text-amber-800'
                }`}
                dir="ltr"
              >
                {fmt(voucher.amount)}
              </strong>
              <p className="text-[10px] font-bold text-gray-600 mt-0.5">طريقة الدفع: {methodLabel}</p>
            </div>
          </div>

          {voucher.affectedRefs && voucher.affectedRefs.length > 0 && (
            <div className="text-[11px] bg-white rounded-xl p-2.5 border border-gray-200">
              <span className="font-bold text-gray-600">الفواتير المسوّاة: </span>
              <span className="font-mono font-extrabold text-gray-900">
                {voucher.affectedRefs.join(' ، ')}
              </span>
            </div>
          )}

          {voucher.note && (
            <div className="text-[11px] text-gray-700">
              <span className="font-bold text-gray-500">البيان / الملاحظة: </span>
              <span className="font-semibold">{voucher.note}</span>
            </div>
          )}

          {(voucher.previousBalance != null || voucher.newBalance != null) && (
            <div className="grid grid-cols-2 gap-2 border-t border-dashed border-gray-300 pt-3 text-center">
              {voucher.previousBalance != null && (
                <div className="bg-stoneBg rounded-xl p-2">
                  <span className="text-[10px] text-gray-500 block">الرصيد السابق</span>
                  <strong className="font-extrabold text-gray-800">
                    {fmt(voucher.previousBalance)}
                  </strong>
                </div>
              )}
              {voucher.newBalance != null && (
                <div className="bg-forest-soft/60 rounded-xl p-2">
                  <span className="text-[10px] text-forest block">الرصيد المتبقي الحالي</span>
                  <strong className="font-extrabold text-forest">{fmt(voucher.newBalance)}</strong>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 pt-6 text-center text-[11px] text-gray-500">
            <div>
              <p className="border-t border-gray-300 pt-1.5 font-bold">
                توقيع المحاسب / المعمل
                {voucher.actorName ? ` (${voucher.actorName})` : ''}
              </p>
            </div>
            <div>
              <p className="border-t border-gray-300 pt-1.5 font-bold">
                توقيع المستلم ({isReceipt ? 'العميل' : 'المورد'})
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 no-print">
          <div className="segmented-group">
            <button
              type="button"
              onClick={() => setPrintMode('print-a4')}
              className={`segmented-item ${printMode === 'print-a4' ? 'is-active' : ''}`}
            >
              A4
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('print-thermal-80')}
              className={`segmented-item ${printMode === 'print-thermal-80' ? 'is-active' : ''}`}
            >
              80mm
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={sendingWa}
              onClick={() => void handleSendWhatsApp()}
              className="btn btn-secondary btn-sm"
            >
              💬 واتساب
            </button>
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-accounting-voucher', printMode)}
              className="btn btn-primary btn-sm"
            >
              🖨️ طباعة السند
            </button>
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
