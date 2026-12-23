import { useState } from 'react';
import { Modal } from '../../components/ui';
import type { AccountStatementDocument } from '../../contracts/aiTypes';
import { exportCsvFile, formatDateTime, triggerElementPrint } from '../../services/formatters';
import { formatAmountNumber } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface AccountStatementModalProps {
  open: boolean;
  onClose: () => void;
  statement: AccountStatementDocument | null;
}

export function AccountStatementModal({
  open,
  onClose,
  statement,
}: AccountStatementModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const [printMode, setPrintMode] = useState<'print-a4' | 'print-thermal-80'>('print-a4');
  const [sendingWa, setSendingWa] = useState(false);

  if (!statement) return null;

  const isTable = statement.kind === 'table';
  const fmtVal = (v: number | null | undefined) =>
    v == null ? '—' : formatAmountNumber(v, statement.currencyCode);

  const handleExportCsv = () => {
    exportCsvFile(statement.csvFilename, statement.csvHeaders, statement.csvRows);
    showToast('📥 تم تصدير كشف الحساب بصيغة CSV بنجاح', 'forest');
  };

  const handleShareWhatsApp = async () => {
    if (!activeTenant || sendingWa) return;
    setSendingWa(true);
    try {
      const summaryLines = statement.metrics.map((m) => `• ${m.label}: *${m.value}*`).join('\n');
      const text = [
        `*${statement.tenantName}*`,
        `📑 *${statement.title}*`,
        ...(statement.subjectName ? [`صاحب الحساب: *${statement.subjectName}*`] : []),
        `الفترة: ${statement.periodLabel}`,
        '━━━━━━━━━━━━',
        summaryLines,
      ].join('\n');
      const res = await sendWhatsAppMessage({
        phone: statement.subjectPhone || '',
        text,
        tenant: activeTenant,
        allowFallbackToWaMe: true,
      });
      if (res.ok && res.via !== 'wa_me') {
        showToast('💬 تم إرسال كشف الحساب تلقائياً عبر واتساب', 'forest');
      } else if (res.error) {
        showToast(`ℹ️ ${res.error}`, 'amber');
      }
    } finally {
      setSendingWa(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`📑 ${statement.title}`}
      subtitle={`${statement.subtitle} • ${statement.periodLabel}`}
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4">
        {/* Print & Export Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-stoneBg rounded-2xl p-2.5 border border-gray-200">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-bold text-gray-600">مقاس الطباعة:</span>
            <div className="segmented-group">
              <button
                type="button"
                onClick={() => setPrintMode('print-a4')}
                className={`segmented-item ${printMode === 'print-a4' ? 'is-active' : ''}`}
              >
                A4 رسمي
              </button>
              <button
                type="button"
                onClick={() => setPrintMode('print-thermal-80')}
                className={`segmented-item ${printMode === 'print-thermal-80' ? 'is-active' : ''}`}
              >
                حراري 80mm
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTenant && (
              <button
                type="button"
                disabled={sendingWa}
                onClick={() => void handleShareWhatsApp()}
                className="btn btn-soft btn-sm"
              >
                {sendingWa ? '⏳ جاري...' : '💬 إرسال واتساب'}
              </button>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              className="btn btn-secondary btn-sm"
            >
              📥 تصدير CSV
            </button>
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-ai-statement', printMode)}
              className="btn btn-primary btn-sm"
            >
              🖨️ طباعة كشف الحساب
            </button>
          </div>
        </div>

        {/* Printable Statement Document */}
        <div
          id="printable-ai-statement"
          className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 space-y-4 text-right text-gray-900"
        >
          <div className="border-b border-dashed border-gray-300 pb-3 flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <h3 className="font-extrabold text-base sm:text-lg text-forest">
                {statement.tenantName}
              </h3>
              <p className="text-xs font-bold text-gray-600">{statement.branchName}</p>
              <p className="text-sm font-black text-gray-900 pt-1">{statement.title}</p>
              <p className="text-[11px] text-gray-500 font-semibold">{statement.subtitle}</p>
            </div>
            <div className="text-[11px] text-gray-600 space-y-0.5 text-right sm:text-left">
              <p>
                <span className="font-bold">الفترة:</span> {statement.periodLabel}
              </p>
              <p>
                <span className="font-bold">تاريخ الإصدار:</span>{' '}
                {formatDateTime(statement.generatedAt)}
              </p>
              {statement.subjectName && (
                <p>
                  <span className="font-bold">صاحب الحساب:</span> {statement.subjectName}
                </p>
              )}
              {statement.subjectPhone && (
                <p dir="ltr" className="font-mono font-bold text-gray-800">
                  {statement.subjectPhone}
                </p>
              )}
              {statement.subjectMeta && (
                <p className="font-semibold text-forest">{statement.subjectMeta}</p>
              )}
            </div>
          </div>

          {/* Summary KPI Grid */}
          <div className={`grid grid-cols-2 gap-2.5 ${statement.metrics.length === 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            {statement.metrics.map((m, idx) => {
              const toneClass =
                m.tone === 'positive'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : m.tone === 'negative'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : m.tone === 'accent'
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-stoneBg border-gray-200 text-gray-900';
              return (
                <div key={idx} className={`rounded-xl border p-2.5 ${toneClass}`}>
                  <p className="text-[10px] font-bold opacity-80">{m.label}</p>
                  <p className="text-xs sm:text-sm font-black mt-0.5">{m.value}</p>
                </div>
              );
            })}
          </div>

          {/* Ledger Table */}
          {statement.rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-gray-300 p-6 text-center text-xs font-bold text-gray-500">
              لا توجد حركات مسجّلة خلال هذه الفترة.
            </div>
          ) : (
            <div className="overflow-x-auto border border-gray-200 rounded-xl">
              <table className="w-full text-right text-[11px] sm:text-xs border-collapse">
                <caption className="visually-hidden">
                  جدول تفاصيل حركات {statement.title}
                </caption>
                <thead>
                  <tr className="bg-stoneBg border-b border-gray-200 text-gray-700 font-extrabold">
                    <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                      {isTable ? '#' : 'التاريخ'}
                    </th>
                    <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                      {isTable ? 'الكمية' : 'المرجع'}
                    </th>
                    <th scope="col" className="px-2.5 py-2">
                      {isTable ? 'الصنف' : 'البيان'}
                    </th>
                    <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                      {isTable
                        ? 'سعر الوحدة'
                        : statement.kind === 'customer'
                          ? 'فاتورة / مدين'
                          : statement.kind === 'supplier'
                            ? 'قيمة الفاتورة'
                            : 'مدين (صرف)'}
                    </th>
                    {!isTable && (
                      <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                        {statement.kind === 'customer'
                          ? 'تحصيل / مرتجع'
                          : statement.kind === 'supplier'
                            ? 'دفعة مسددة'
                            : 'دائن (إيراد)'}
                      </th>
                    )}
                    <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                      {isTable ? 'الإجمالي' : 'الرصيد'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {statement.rows.map((row, idx) => (
                    <tr key={`${row.ref}_${idx}`} className="hover:bg-stoneBg/60">
                      <td className="px-2.5 py-2 whitespace-nowrap text-gray-600">{row.date}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-mono font-bold text-gray-800">
                        {row.ref}
                      </td>
                      <td className="px-2.5 py-2 font-semibold text-gray-800">{row.description}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-bold text-gray-900">
                        {fmtVal(row.debit)}
                      </td>
                      {!isTable && (
                        <td className="px-2.5 py-2 whitespace-nowrap font-bold text-emerald-700">
                          {fmtVal(row.credit)}
                        </td>
                      )}
                      <td className="px-2.5 py-2 whitespace-nowrap font-extrabold text-forest">
                        {fmtVal(row.balance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-[10px] text-center text-gray-500 pt-2 border-t border-dashed border-gray-200">
            كشف حساب رسمي — حلويات POS ({statement.currencySymbol})
          </p>
        </div>
      </div>
    </Modal>
  );
}
