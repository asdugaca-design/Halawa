import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui';
import type { CurrencyCode } from '../../contracts/constants';
import type { HeldOrder, KdsTicket, TableTab } from '../../contracts/types';
import { formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { computeTableTabSubtotal } from '../../services/tableTabHelpers';

interface TablePickerModalProps {
  open: boolean;
  onClose: () => void;
  tableCount: number;
  selectedTable: string;
  heldOrders: HeldOrder[];
  tableTabs: TableTab[];
  activeKdsTickets: KdsTicket[];
  currencyCode: CurrencyCode;
  currencySymbol?: string;
  canSell?: boolean;
  onSelectTable: (tableNumber: string) => void;
  onRecallHeldOrder: (held: HeldOrder) => void;
  onOpenTableTab: (tab: TableTab) => void;
  onPrintPreCheck: (tab: TableTab) => void;
  onTransferTab: (tabId: string, targetTableNumber: string) => Promise<void>;
  onMergeTabs: (sourceTabId: string, targetTabId: string) => Promise<void>;
  onSplitTab?: (tab: TableTab) => void;
  onVoidTab: (tab: TableTab) => void;
}

function normTableNum(val: string | null | undefined): string {
  return String(val || '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, '');
}

function formatElapsedMinutes(openedAtIso: string): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(openedAtIso));
  if (Number.isNaN(diffMs)) return 'الآن';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'الآن';
  if (mins < 60) return `${mins} د`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}س ${rem}د` : `${hrs}س`;
}

export function TablePickerModal({
  open,
  onClose,
  tableCount,
  selectedTable,
  heldOrders,
  tableTabs,
  activeKdsTickets,
  currencyCode,
  currencySymbol,
  canSell = true,
  onSelectTable,
  onRecallHeldOrder,
  onOpenTableTab,
  onPrintPreCheck,
  onTransferTab,
  onMergeTabs,
  onSplitTab,
  onVoidTab,
}: TablePickerModalProps) {
  const [expandedTable, setExpandedTable] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<'none' | 'transfer' | 'merge'>('none');
  const [transferTarget, setTransferTarget] = useState<string>('');
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    if (!open) {
      setExpandedTable(null);
      setActionMode('none');
      setTransferTarget('');
      setMergeTargetId('');
      setBusyAction(false);
    }
  }, [open]);

  const dec = getCurrencyInfo(currencyCode).decimals;
  const fmt = (v: number) => formatMoney(v, currencyCode, currencySymbol);

  const safeCount = Math.max(1, Math.min(200, Number(tableCount) || 12));
  const baseTables = useMemo(
    () => Array.from({ length: safeCount }, (_, i) => String(i + 1)),
    [safeCount]
  );

  // Include any open tab whose table number falls outside 1..tableCount so no open check is ever hidden
  const tables = useMemo(() => {
    const known = new Set(baseTables);
    const extras: string[] = [];
    for (const tab of tableTabs) {
      const n = normTableNum(tab.table_number);
      if (n && !known.has(n)) {
        known.add(n);
        extras.push(n);
      }
    }
    return [...baseTables, ...extras];
  }, [baseTables, tableTabs]);

  const openTabByTable = useMemo(() => {
    const map = new Map<string, TableTab>();
    for (const tab of tableTabs) {
      const key = normTableNum(tab.table_number);
      if (key && !map.has(key)) map.set(key, tab);
    }
    return map;
  }, [tableTabs]);

  const totalOpenTabsValue = useMemo(
    () => tableTabs.reduce((sum, t) => sum + computeTableTabSubtotal(t.items || [], dec), 0),
    [tableTabs, dec]
  );

  const normSelected = normTableNum(selectedTable);
  const expandedTab = expandedTable ? openTabByTable.get(expandedTable) ?? null : null;
  const expandedHeldList = expandedTable
    ? heldOrders.filter(
        (h) => h.order_type === 'dine_in' && normTableNum(h.table_number) === expandedTable
      )
    : [];

  const freeTablesForTransfer = useMemo(
    () => tables.filter((t) => !openTabByTable.has(t)),
    [tables, openTabByTable]
  );

  const otherOpenTabsForMerge = useMemo(
    () => (expandedTab ? tableTabs.filter((t) => t.id !== expandedTab.id) : []),
    [tableTabs, expandedTab]
  );

  const handleCloseModal = () => {
    setExpandedTable(null);
    setActionMode('none');
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={handleCloseModal}
      title="🗺️ خريطة الطاولات والحسابات المفتوحة"
      subtitle="اختر طاولة فارغة لفتح طلب جديد، أو اضغط على طاولة مفتوحة للإضافة أو الطباعة أو السداد"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-3">
        {/* Live Summary Strip when tables have running checks */}
        {tableTabs.length > 0 && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-extrabold text-emerald-950">
              🍽️ الطاولات المفتوحة الآن: {tableTabs.length}
            </span>
            <span className="font-extrabold text-forest">
              إجمالي الحسابات الجارية: {fmt(totalOpenTabsValue)}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold justify-center bg-stoneBg py-2 px-3 rounded-xl border border-gray-200">
          <span className="text-emerald-700">🟢 فارغة</span>
          <span>•</span>
          <span className="text-forest">🍽️ حساب مفتوح</span>
          <span>•</span>
          <span className="text-blue-700">🔥 قيد التحضير</span>
          <span>•</span>
          <span className="text-amber-800">⏸️ طلب معلّق</span>
        </div>

        {/* Expanded Open Table Tab Action Panel */}
        {expandedTable && expandedTab && (
          <div className="bg-emerald-50/90 border border-forest/40 rounded-2xl p-3 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-xs font-black text-gray-900">
                  🍽️ طاولة {expandedTab.table_number} — حساب مفتوح
                  {expandedTab.rounds_count > 0 ? ` (جولة ${expandedTab.rounds_count})` : ''}
                </p>
                <p className="text-[11px] font-bold text-gray-600">
                  {(expandedTab.items || []).reduce((s, i) => s + i.qty, 0)} صنف • منذ{' '}
                  {formatElapsedMinutes(expandedTab.opened_at)}
                  {expandedTab.guests_count > 1 ? ` • 👥 ${expandedTab.guests_count}` : ''}
                  {expandedTab.customer_name ? ` • 👤 ${expandedTab.customer_name}` : ''}
                </p>
              </div>
              <span className="text-sm font-black text-forest shrink-0">
                {fmt(computeTableTabSubtotal(expandedTab.items || [], dec))}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!canSell}
                onClick={() => {
                  onOpenTableTab(expandedTab);
                  handleCloseModal();
                }}
                className="btn btn-primary btn-sm disabled:opacity-50"
              >
                <span>📝</span>
                <span>فتح الحساب (إضافة / سداد)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = expandedTab;
                  handleCloseModal();
                  onPrintPreCheck(target);
                }}
                className="btn btn-soft btn-sm"
              >
                <span>🧾</span>
                <span>شيك مبدئي</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-emerald-200/80">
              {onSplitTab &&
                (expandedTab.items || []).reduce((s, i) => s + i.qty, 0) >= 2 && (
                  <button
                    type="button"
                    disabled={!canSell || busyAction}
                    onClick={() => {
                      onSplitTab(expandedTab);
                      handleCloseModal();
                    }}
                    className="btn btn-secondary btn-sm !h-7 text-[11px]"
                  >
                    ✂️ تقسيم الحساب
                  </button>
                )}
              {freeTablesForTransfer.length > 0 && (
                <button
                  type="button"
                  disabled={!canSell || busyAction}
                  onClick={() => {
                    if (actionMode === 'transfer') {
                      setActionMode('none');
                    } else {
                      setTransferTarget(freeTablesForTransfer[0] || '');
                      setActionMode('transfer');
                    }
                  }}
                  className={`btn btn-sm !h-7 text-[11px] ${
                    actionMode === 'transfer' ? 'btn-accent' : 'btn-secondary'
                  }`}
                >
                  🔄 نقل طاولة
                </button>
              )}
              {otherOpenTabsForMerge.length > 0 && (
                <button
                  type="button"
                  disabled={!canSell || busyAction}
                  onClick={() => {
                    if (actionMode === 'merge') {
                      setActionMode('none');
                    } else {
                      setMergeTargetId(otherOpenTabsForMerge[0]?.id || '');
                      setActionMode('merge');
                    }
                  }}
                  className={`btn btn-sm !h-7 text-[11px] ${
                    actionMode === 'merge' ? 'btn-accent' : 'btn-secondary'
                  }`}
                >
                  🔗 دمج مع طاولة
                </button>
              )}
              <button
                type="button"
                disabled={!canSell || busyAction}
                onClick={() => {
                  const target = expandedTab;
                  handleCloseModal();
                  onVoidTab(target);
                }}
                className="btn btn-danger btn-sm !h-7 text-[11px] mr-auto"
              >
                🗑️ إلغاء الحساب
              </button>
            </div>

            {/* Inline Transfer Table Picker */}
            {actionMode === 'transfer' && freeTablesForTransfer.length > 0 && (
              <div className="bg-white rounded-xl p-2.5 border border-emerald-200 flex items-center gap-2 text-xs">
                <label htmlFor="table-transfer-target" className="font-bold text-gray-700 shrink-0">نقل إلى:</label>
                <select
                  id="table-transfer-target"
                  value={transferTarget}
                  onChange={(e) => setTransferTarget(e.target.value)}
                  className="flex-1 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                >
                  {freeTablesForTransfer.map((ft) => (
                    <option key={ft} value={ft}>
                      طاولة {ft} (متاحة)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!transferTarget || busyAction}
                  onClick={async () => {
                    if (!transferTarget) return;
                    setBusyAction(true);
                    try {
                      await onTransferTab(expandedTab.id, transferTarget);
                      setExpandedTable(transferTarget);
                      setActionMode('none');
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="btn btn-primary btn-sm !h-8"
                >
                  {busyAction ? '...' : 'تأكيد النقل'}
                </button>
              </div>
            )}

            {/* Inline Merge Tables Picker */}
            {actionMode === 'merge' && otherOpenTabsForMerge.length > 0 && (
              <div className="bg-white rounded-xl p-2.5 border border-emerald-200 flex items-center gap-2 text-xs">
                <label htmlFor="table-merge-target" className="font-bold text-gray-700 shrink-0">دمج داخل:</label>
                <select
                  id="table-merge-target"
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)}
                  className="flex-1 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                >
                  {otherOpenTabsForMerge.map((ot) => (
                    <option key={ot.id} value={ot.id}>
                      طاولة {ot.table_number} ({fmt(computeTableTabSubtotal(ot.items || [], dec))})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!mergeTargetId || busyAction}
                  onClick={async () => {
                    if (!mergeTargetId) return;
                    const dest = otherOpenTabsForMerge.find((o) => o.id === mergeTargetId);
                    setBusyAction(true);
                    try {
                      await onMergeTabs(expandedTab.id, mergeTargetId);
                      setExpandedTable(dest ? normTableNum(dest.table_number) : null);
                      setActionMode('none');
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="btn btn-primary btn-sm !h-8"
                >
                  {busyAction ? '...' : 'تأكيد الدمج'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Expanded Held Orders Panel (Preserved 100% for backward compatibility) */}
        {expandedTable && !expandedTab && expandedHeldList.length > 0 && (
          <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-extrabold text-amber-950">
                ⏸️ طاولة {expandedTable} — {expandedHeldList.length} طلب معلّق
              </p>
              <button
                type="button"
                onClick={() => {
                  onSelectTable(expandedTable);
                  handleCloseModal();
                }}
                className="btn btn-primary btn-sm !h-7 text-[11px]"
              >
                + طلب جديد على طاولة {expandedTable}
              </button>
            </div>
            <div className="space-y-1.5">
              {expandedHeldList.map((held, idx) => (
                <button
                  key={held.id}
                  type="button"
                  onClick={() => {
                    onRecallHeldOrder(held);
                    handleCloseModal();
                  }}
                  className="w-full text-right bg-white hover:bg-amber-100/60 border border-amber-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs font-bold"
                >
                  <span className="truncate">
                    ▶ استرجاع الطلب #{idx + 1} ({held.items.reduce((s, i) => s + i.qty, 0)} أصناف
                    {held.customer_name ? ` • ${held.customer_name}` : ''})
                  </span>
                  <span className="text-[10px] font-extrabold text-forest shrink-0">استرجاع</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Floor Tables Grid */}
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 max-h-[52vh] overflow-y-auto pr-1">
          {tables.map((tNum) => {
            const openTab = openTabByTable.get(tNum);
            const heldList = heldOrders.filter(
              (h) => h.order_type === 'dine_in' && normTableNum(h.table_number) === tNum
            );
            const inPrep = activeKdsTickets.some(
              (k) =>
                k.order_type === 'dine_in' &&
                normTableNum(k.table_number) === tNum &&
                k.status !== 'completed'
            );
            const isSelected = normSelected === tNum;

            const styleClass = openTab
              ? 'bg-emerald-50 border-forest/50 text-gray-900 hover:bg-emerald-100/80 shadow-xs'
              : heldList.length > 0
              ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
              : inPrep
              ? 'bg-blue-50 border-blue-300 text-blue-900 hover:bg-blue-100'
              : 'bg-white border-gray-200 text-gray-800 hover:border-forest hover:bg-emerald-50/40';

            const tabSubtotal = openTab ? computeTableTabSubtotal(openTab.items || [], dec) : 0;
            const tabItemsCount = openTab
              ? (openTab.items || []).reduce((s, i) => s + i.qty, 0)
              : 0;

            return (
              <button
                key={tNum}
                type="button"
                onClick={() => {
                  setActionMode('none');
                  if (openTab || heldList.length > 0) {
                    setExpandedTable((prev) => (prev === tNum ? null : tNum));
                  } else {
                    onSelectTable(tNum);
                    handleCloseModal();
                  }
                }}
                className={`p-2.5 rounded-2xl border text-center transition-colors space-y-0.5 ${styleClass} ${
                  isSelected || expandedTable === tNum ? 'ring-2 ring-forest' : ''
                }`}
              >
                <p className="text-xs font-extrabold">طاولة {tNum}</p>
                {openTab ? (
                  <>
                    <p className="text-[11px] font-black text-forest leading-tight">
                      {fmt(tabSubtotal)}
                    </p>
                    <p className="text-[10px] font-bold text-gray-600 leading-tight">
                      {tabItemsCount} صنف • {formatElapsedMinutes(openTab.opened_at)}
                    </p>
                  </>
                ) : (
                  <p className="text-[10px] font-bold mt-0.5">
                    {heldList.length > 1
                      ? `⏸️ ${heldList.length} معلق`
                      : heldList.length === 1
                      ? '⏸️ معلق'
                      : inPrep
                      ? '🔥 تحضير'
                      : '🟢 متاحة'}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
