import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui';
import type { CreditNote, Tenant } from '../../contracts/types';
import { formatDateTime, triggerElementPrint } from '../../services/formatters';
import { getTaxQrVatNumber } from '../../services/saudiCompliance';
import {
  formatMoney,
  generateZatcaTlvBase64,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';

interface CreditNoteModalProps {
  open: boolean;
  onClose: () => void;
  creditNote: CreditNote | null;
  tenant: Tenant;
}

export function CreditNoteModal({
  open,
  onClose,
  creditNote,
  tenant,
}: CreditNoteModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState('');

  useEffect(() => {
    setQrDataUrl('');
    if (!open || !creditNote) return;
    const qrVat = getTaxQrVatNumber(tenant);
    if (!qrVat) return;
    let cancelled = false;
    const tlvDecimals = Math.max(2, getCurrencyInfo(tenant.currency_code).decimals);
    const tlv = generateZatcaTlvBase64(
      tenant.name_ar,
      qrVat,
      creditNote.created_at,
      creditNote.total,
      creditNote.vat_amount,
      tlvDecimals
    );
    import('qrcode')
      .then((QR) =>
        QR.toDataURL(tlv, {
          width: 140,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#FFFFFF' },
        })
      )
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, creditNote?.id, creditNote?.created_at, creditNote?.total, creditNote?.vat_amount, tenant.name_ar, tenant.vat_number, tenant.currency_code]);

  if (!creditNote) return null;

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  return (
    <Modal open={open} onClose={onClose} title="↩️ إشعار دائن ضريبي (Credit Note)" maxWidthClass="max-w-sm">
      <div className="space-y-3">
        <div
          id="printable-creditnote-area"
          className="p-4 text-center text-gray-800 space-y-3 bg-white border border-gray-200 rounded-2xl text-xs"
        >
          <div className="border-b border-dashed border-gray-300 pb-3">
            <div className="text-2xl mb-1">{tenant.logo_emoji || '🌿'}</div>
            <h3 className="font-extrabold text-base text-gray-900">{tenant.name_ar}</h3>
            {tenant.vat_number && (
              <p className="text-[10px] text-gray-500">الرقم الضريبي: {tenant.vat_number}</p>
            )}
            <p className="text-[11px] font-extrabold text-rose-700 mt-1">
              إشعار دائن ضريبي (فاتورة مرتجع)
            </p>
            <p className="font-mono font-bold text-rose-700 mt-0.5">{creditNote.credit_note_number}</p>
          </div>

          <div className="text-right space-y-1 border-b border-dashed border-gray-300 pb-2.5 text-[11px]">
            <div className="flex justify-between">
              <span>الفاتورة الأصلية:</span>
              <strong className="font-mono">#{creditNote.original_invoice_number}</strong>
            </div>
            <div className="flex justify-between">
              <span>التاريخ:</span>
              <span>{formatDateTime(creditNote.created_at)}</span>
            </div>
            <div className="flex justify-between">
              <span>بواسطة:</span>
              <strong>{creditNote.actor_name}</strong>
            </div>
            <div className="flex justify-between">
              <span>وسيلة الاسترداد:</span>
              <strong>{creditNote.refund_method === 'cash' ? '💵 نقدي' : '💳 شبكة'}</strong>
            </div>
            <div className="flex justify-between">
              <span>السبب:</span>
              <span>{creditNote.reason}</span>
            </div>
          </div>

          <table className="w-full text-right text-xs border-b border-dashed border-gray-300 pb-2">
            <thead>
              <tr className="text-[11px] text-gray-500 border-b border-gray-200">
                <th className="pb-1">الصنف المرتجع</th>
                <th className="pb-1 text-center">الكمية</th>
                <th className="pb-1 text-left">المبلغ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {(creditNote.items || []).map((i, idx) => (
                <tr key={`${i.item_key}_${idx}`}>
                  <td className="py-1 font-bold">{i.name_ar}</td>
                  <td className="py-1 text-center">{i.qty}</td>
                  <td className="py-1 text-left font-bold">
                    {fmt(roundMoney((Number(i.unit_price) || 0) * (Number(i.qty) || 0), dec))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="space-y-1 text-xs">
            {(Number(creditNote.discount_share) || 0) > 0 && (
              <div className="flex justify-between text-amber-700">
                <span>حصة الخصم من المرتجع:</span>
                <span>- {fmt(creditNote.discount_share)}</span>
              </div>
            )}
            <div className="flex justify-between text-gray-600">
              <span>صافي المرتجع:</span>
              <span>
                {fmt(
                  roundMoney(
                    Math.max(0, (Number(creditNote.total) || 0) - (Number(creditNote.vat_amount) || 0)),
                    dec
                  )
                )}
              </span>
            </div>
            <div className="flex justify-between text-gray-600">
              <span>الضريبة المستردة (VAT):</span>
              <span>{fmt(creditNote.vat_amount)}</span>
            </div>
            <div className="flex justify-between font-extrabold text-sm text-rose-700 pt-1 border-t border-gray-200">
              <span>إجمالي المبلغ المسترد:</span>
              <span>{fmt(creditNote.total)}</span>
            </div>
          </div>

          {qrDataUrl && (
            <div className="pt-2 flex flex-col items-center gap-1">
              <img
                src={qrDataUrl}
                alt="ZATCA Credit Note QR"
                className="w-28 h-28 rounded-lg border border-gray-200 p-1 bg-white"
              />
              <span className="text-[10px] text-gray-500 font-bold">
                رمز QR الضريبي (ZATCA TLV)
              </span>
            </div>
          )}

          <p className="text-[10px] text-gray-600">
            وثيقة إشعار دائن ZATCA Type 381 • حلويات POS SaaS
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              void import('../../services/escpos')
                .then(({ getEscPosConfig }) => {
                  if (!document.getElementById('printable-creditnote-area')) return;
                  const paperClass =
                    getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                  triggerElementPrint('printable-creditnote-area', paperClass);
                })
                .catch(() => {
                  if (document.getElementById('printable-creditnote-area')) {
                    triggerElementPrint('printable-creditnote-area', 'print-thermal-80');
                  }
                });
            }}
            className="btn btn-danger-solid btn-md"
          >
            🖨️ طباعة إشعار الدائن
          </button>
          <button type="button" onClick={onClose} className="btn btn-secondary btn-md">
            إغلاق
          </button>
        </div>
      </div>
    </Modal>
  );
}
