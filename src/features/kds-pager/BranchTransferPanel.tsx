import { useMemo, useState, type FormEvent } from 'react';
import type { Branch, RawMaterial, StaffMember, StockTransfer, Tenant } from '../../contracts/types';
import { toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

interface BranchTransferPanelProps {
  tenant: Tenant;
  activeBranch: Branch;
  branches: Branch[];
  staff: StaffMember | null;
  rawMaterials: RawMaterial[];
  stockTransfers: StockTransfer[];
  canManage: boolean;
}

interface DraftTransferRow {
  key: string;
  source_material_id: string;
  qty: string;
}

export function BranchTransferPanel({
  tenant,
  activeBranch,
  branches,
  staff,
  rawMaterials,
  stockTransfers,
  canManage,
}: BranchTransferPanelProps) {
  const commitStockTransfer = useFinanceStore((s) => s.commitStockTransfer);
  const showToast = useUiStore((s) => s.showToast);

  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const otherBranches = useMemo(
    () => branches.filter((b) => b.id !== activeBranch.id && b.active),
    [branches, activeBranch.id]
  );

  const [formOpen, setFormOpen] = useState(false);
  const [toBranchId, setToBranchId] = useState(otherBranches[0]?.id || '');
  const [transferDate, setTransferDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<DraftTransferRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [previewTransfer, setPreviewTransfer] = useState<StockTransfer | null>(null);

  const openNewTransfer = () => {
    if (otherBranches.length === 0) {
      showToast('ℹ️ أضف فرعاً أو معرضاً آخر من صفحة الإعدادات والفروع لتتمكن من التحويل بين الفروع.', 'amber');
      return;
    }
    setToBranchId(otherBranches[0].id);
    setTransferDate(todayIso);
    setNotes('');
    setRows(
      rawMaterials.length > 0
        ? [{ key: `${Date.now()}`, source_material_id: rawMaterials[0].id, qty: '1' }]
        : []
    );
    setPreviewTransfer(null);
    setFormOpen(true);
  };

  const handleCommit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canManage) return;
    const targetBranch = branches.find((b) => b.id === toBranchId);
    if (!targetBranch) {
      showToast('⚠️ اختر الفرع المستلم أولاً.', 'amber');
      return;
    }
    const items = rows
      .filter((r) => r.source_material_id && (Number(r.qty) || 0) > 0)
      .map((r) => ({ source_material_id: r.source_material_id, qty: Number(r.qty) }));
    if (items.length === 0) {
      showToast('⚠️ أضف مادة خام واحدة على الأقل بكمية صحيحة.', 'amber');
      return;
    }
    setSaving(true);
    try {
      const tr = await commitStockTransfer({
        tenantId: tenant.id,
        fromBranchId: activeBranch.id,
        fromBranchName: activeBranch.name,
        toBranchId: targetBranch.id,
        toBranchName: targetBranch.name,
        transferDate,
        items,
        notes,
        actorName: staff?.name || 'الإدارة',
        decimals: dec,
      });
      setFormOpen(false);
      setPreviewTransfer(tr);
      showToast(
        `🔁 تم اعتماد التحويل ${tr.transfer_number} من «${activeBranch.name}» إلى «${targetBranch.name}» (${tr.items.length} أصناف)`,
        'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اعتماد التحويل المخزني', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
            🔁 تحويل المخزون بين المعمل والفروع
          </h2>
          <p className="text-xs text-gray-500">
            حوّل الخامات أو مستلزمات المعرض من «{activeBranch.name}» إلى أي فرع آخر مع خصم وإضافة تلقائية وإنشاء المادة بالفرع المستلم عند الحاجة
          </p>
        </div>
        {canManage && (
          <button type="button" onClick={openNewTransfer} className="btn btn-primary btn-md">
            ➕ إذن تحويل مخزني جديد
          </button>
        )}
      </div>

      {otherBranches.length === 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-950 font-bold">
          ℹ️ لديك حالياً فرع واحد فقط ({activeBranch.name}). متى ما أضفت فرعاً أو معرض بيع ثانٍ من «الإعدادات والفروع»، ستتمكن من تحويل المخزون بين المعمل والمعرض بضغطة زر هنا.
        </div>
      )}

      {formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h3 className="text-base font-extrabold text-gray-900">
              🔁 إذن تحويل صادر من: {activeBranch.name}
            </h3>
            <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
              ← إغلاق
            </button>
          </div>

          <form onSubmit={handleCommit} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="trf-to-branch" className="font-bold text-gray-700 block mb-1">
                  الفرع / المعرض المستلم: *
                </label>
                <select
                  id="trf-to-branch"
                  required
                  value={toBranchId}
                  onChange={(e) => setToBranchId(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  {otherBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      🏪 {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="trf-date" className="font-bold text-gray-700 block mb-1">
                  تاريخ التحويل:
                </label>
                <input
                  id="trf-date"
                  type="date"
                  required
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>

            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-gray-800">المواد الخام المحوّلة:</span>
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) => [
                      ...prev,
                      {
                        key: `${Date.now()}_${prev.length}`,
                        source_material_id: rawMaterials[0]?.id || '',
                        qty: '1',
                      },
                    ])
                  }
                  className="btn btn-soft btn-sm"
                >
                  + إضافة مادة
                </button>
              </div>

              {rows.map((r) => {
                const mat = rawMaterials.find((m) => m.id === r.source_material_id);
                const lineVal = mat
                  ? roundMoney((Number(r.qty) || 0) * (Number(mat.unit_cost) || 0), dec)
                  : 0;
                return (
                  <div
                    key={r.key}
                    className="bg-white rounded-xl p-2.5 border border-gray-200 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                  >
                    <select
                      aria-label="المادة المحوّلة"
                      value={r.source_material_id}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((x) =>
                            x.key === r.key ? { ...x, source_material_id: e.target.value } : x
                          )
                        )
                      }
                      className="sm:col-span-6 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                    >
                      {rawMaterials.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} — المتاح: {m.current_stock} {m.unit}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0.001"
                      step="any"
                      dir="ltr"
                      aria-label="الكمية المحولة"
                      value={r.qty}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((x) => (x.key === r.key ? { ...x, qty: e.target.value } : x))
                        )
                      }
                      className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-extrabold text-forest"
                    />
                    <div className="sm:col-span-3 text-center font-bold text-gray-700">
                      {mat?.unit || ''} • {fmt(lineVal)}
                    </div>
                    <button
                      type="button"
                      onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                      className="sm:col-span-1 btn btn-danger btn-icon-sm !w-full !h-9"
                      aria-label="حذف السطر"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>

            <input
              type="text"
              aria-label="ملاحظات التحويل"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="ملاحظات (مثال: توريد خامات فرع الشمال الأسبوعي)..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />

            <div className="flex items-center gap-2">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving ? '⏳ جاري التحويل...' : '✅ اعتماد التحويل المخزني وطباعة الإذن'}
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Transfer Slip */}
      {previewTransfer && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h3 className="text-base font-extrabold text-gray-900">
              🖨️ إذن تحويل مخزني {previewTransfer.transfer_number}
            </h3>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('transfer-slip-print', 'print-a4')}
                className="btn btn-primary btn-sm"
              >
                🖨️ طباعة A4
              </button>
              <button type="button" onClick={() => setPreviewTransfer(null)} className="btn btn-ghost btn-sm">
                إغلاق
              </button>
            </div>
          </div>

          <div id="transfer-slip-print" className="space-y-3 text-xs p-3" dir="rtl">
            <div className="flex justify-between border-b border-gray-200 pb-2">
              <div>
                <h4 className="text-base font-black text-forest">{tenant.name_ar}</h4>
                <p className="font-bold text-gray-700">
                  من: {previewTransfer.from_branch_name} ← إلى: {previewTransfer.to_branch_name}
                </p>
              </div>
              <div className="text-left font-mono">
                <p className="font-black">{previewTransfer.transfer_number}</p>
                <p>{previewTransfer.transfer_date}</p>
              </div>
            </div>

            <table className="w-full text-right border-collapse border border-gray-200">
              <thead>
                <tr className="bg-stoneBg font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-2 px-3">المادة الخام</th>
                  <th scope="col" className="py-2 px-2 text-center">الكمية المحوّلة</th>
                  <th scope="col" className="py-2 px-2 text-center">الوحدة</th>
                  <th scope="col" className="py-2 px-3">القيمة التقديرية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {previewTransfer.items.map((it, idx) => (
                  <tr key={`${it.source_material_id}_${idx}`}>
                    <td className="py-1.5 px-3 font-bold">{it.material_name}</td>
                    <td className="py-1.5 px-2 text-center font-black text-forest">{it.qty}</td>
                    <td className="py-1.5 px-2 text-center">{it.unit}</td>
                    <td className="py-1.5 px-3 font-bold">{fmt(it.line_value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="grid grid-cols-2 gap-6 pt-5 border-t border-dashed border-gray-300 text-center font-bold text-gray-600">
              <div>
                <p>توقيع المُرسِل ({previewTransfer.from_branch_name})</p>
                <p className="mt-5 border-t border-gray-300 pt-1">{previewTransfer.actor_name}</p>
              </div>
              <div>
                <p>توقيع المُستلِم ({previewTransfer.to_branch_name})</p>
                <p className="mt-5 border-t border-gray-300 pt-1">الاسم والتوقيع</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transfers Archive */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <caption className="visually-hidden">سجل التحويلات المخزنية بين الفروع</caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">رقم الإذن</th>
                <th scope="col" className="py-3 px-3">التاريخ</th>
                <th scope="col" className="py-3 px-3">من فرع</th>
                <th scope="col" className="py-3 px-3">إلى فرع</th>
                <th scope="col" className="py-3 px-3 text-center">الأصناف</th>
                <th scope="col" className="py-3 px-3">القيمة</th>
                <th scope="col" className="py-3 px-4 text-center">طباعة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {stockTransfers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-500 font-bold">
                    لا توجد تحويلات مخزنية بين الفروع بعد.
                  </td>
                </tr>
              ) : (
                stockTransfers.map((tr) => (
                  <tr key={tr.id} className="hover:bg-stoneBg/50">
                    <th scope="row" className="py-3 px-4 font-mono font-extrabold text-forest text-right">
                      {tr.transfer_number}
                    </th>
                    <td className="py-3 px-3 font-mono">{tr.transfer_date}</td>
                    <td className="py-3 px-3 font-bold">{tr.from_branch_name}</td>
                    <td className="py-3 px-3 font-bold text-forest">{tr.to_branch_name}</td>
                    <td className="py-3 px-3 text-center font-bold">{tr.items.length}</td>
                    <td className="py-3 px-3 font-extrabold">{fmt(tr.total_value)}</td>
                    <td className="py-3 px-4 text-center">
                      <button
                        type="button"
                        onClick={() => setPreviewTransfer(tr)}
                        className="btn btn-soft btn-sm"
                      >
                        🖨️ إذن التحويل
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
