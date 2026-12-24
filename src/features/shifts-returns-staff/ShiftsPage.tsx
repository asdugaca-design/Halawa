import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { CreditNote, Order, Shift } from '../../contracts/types';
import {
  canManageStaffAccounts,
  hasStaffPermission,
  hasSubscriptionFeature,
  isOwnerOrSuperAdmin,
} from '../../services/entitlements';
import { exportCsvFile, formatDateTime, toLocalDateIso } from '../../services/formatters';
import {
  computeShiftMetrics,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  getOrderReturnSummary,
  roundMoney,
} from '../../services/mathEngine';
import { isFeatureOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useFinanceStore } from '../../stores/financeStore';
import { selectActiveOpenShift, useOpsStore } from '../../stores/opsStore';
import { useUiStore } from '../../stores/uiStore';
import { useWords } from '../../stores/viewLevel';
import { StaffPinModal } from '../auth/StaffPinModal';
import { SupervisorPinModal } from '../auth/SupervisorPinModal';
import { AttendancePanel } from './AttendancePanel';
import { CashMovementModal } from './CashMovementModal';
import { CloseShiftModal } from './CloseShiftModal';
import { CreditNoteModal } from './CreditNoteModal';
import { DailyClosePanel } from './DailyClosePanel';
import { OpenShiftModal } from './OpenShiftModal';
import { ReturnModal } from './ReturnModal';
import { StaffManagerPanel } from './StaffManagerPanel';
import { StaffPayrollPanel } from './StaffPayrollPanel';
import { ZReportModal } from './ZReportModal';

type SubTab = 'daily' | 'shifts' | 'returns' | 'staff' | 'attendance' | 'payroll';

export function ShiftsPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const staffList = useAuthStore((s) => s.staffList);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const posLocked = useAuthStore((s) => s.posLocked);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const shifts = useOpsStore((s) => s.shifts);
  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const tableTabs = useOpsStore((s) => s.tableTabs);
  const loadOps = useOpsStore((s) => s.loadOps);
  const openShift = useOpsStore((s) => s.openShift);
  const addCashMovement = useOpsStore((s) => s.addCashMovement);
  const deleteCashMovement = useOpsStore((s) => s.deleteCashMovement);
  const closeShift = useOpsStore((s) => s.closeShift);
  const submitCreditNote = useOpsStore((s) => s.submitCreditNote);

  const customerPayments = useFinanceStore((s) => s.customerPayments);
  const payrollEntries = useFinanceStore((s) => s.payrollEntries);
  const loadFinance = useFinanceStore((s) => s.loadFinance);

  const w = useWords();
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const canManageStaffEarly = canManageStaffAccounts(isSuperAdmin, activeStaff);
  const hasShiftsReturnsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'shiftsReturns');
  const canManagePayroll =
    isSuperAdmin || canManageStaffEarly || hasStaffPermission(activeStaff, 'canManageExpenses');
  const requestedTab = searchParams.get('tab');
  const initialTab: SubTab =
    requestedTab === 'attendance'
      ? 'attendance'
      : requestedTab === 'payroll' && canManagePayroll
      ? 'payroll'
      : !hasShiftsReturnsFeature && canManageStaffEarly
        ? 'staff'
        : requestedTab === 'staff' && canManageStaffEarly
          ? 'staff'
          : requestedTab === 'returns'
            ? 'returns'
            : requestedTab === 'daily'
              ? 'daily'
              : 'shifts';

  const [selectedTab, setTab] = useState<SubTab>(initialTab);
  const attendanceOn = isFeatureOn(activeTenant, 'attendance');
  const payrollOn = isFeatureOn(activeTenant, 'payroll');
  const tab: SubTab =
    (selectedTab === 'attendance' && !attendanceOn) || (selectedTab === 'payroll' && !payrollOn)
      ? !hasShiftsReturnsFeature && canManageStaffEarly
        ? 'staff'
        : 'shifts'
      : selectedTab;
  const [shiftsPage, setShiftsPage] = useState(1);
  const [returnsPage, setReturnsPage] = useState(1);

  useEffect(() => {
    const qTab = searchParams.get('tab');
    if (qTab === 'attendance') {
      setTab('attendance');
      return;
    }
    if (!hasShiftsReturnsFeature && canManageStaffEarly) {
      setTab('staff');
      if (qTab !== 'staff') {
        setSearchParams({ tab: 'staff' }, { replace: true });
      }
      return;
    }
    if (qTab === 'payroll' && canManagePayroll) {
      setTab('payroll');
    } else if (qTab === 'staff' && canManageStaffEarly) {
      setTab('staff');
    } else if (qTab === 'returns' && hasShiftsReturnsFeature) {
      setTab('returns');
    } else if (qTab === 'returns' && !hasShiftsReturnsFeature) {
      openFeatureLockedModal('shiftsReturns');
      setTab(canManageStaffEarly ? 'staff' : 'shifts');
    } else if (qTab === 'staff' && !canManageStaffEarly) {
      setTab('shifts');
      setSearchParams({}, { replace: true });
    } else if (qTab === 'daily') {
      setTab('daily');
    } else if (!qTab || qTab === 'shifts') {
      setTab('shifts');
    }
  }, [searchParams, canManageStaffEarly, hasShiftsReturnsFeature, setSearchParams, openFeatureLockedModal]);

  useEffect(() => {
    if (tab === 'staff' && !canManageStaffEarly) {
      setTab('shifts');
    }
  }, [tab, canManageStaffEarly]);

  const handleSelectTab = (next: SubTab) => {
    if ((next === 'daily' || next === 'shifts' || next === 'returns') && !hasShiftsReturnsFeature) {
      openFeatureLockedModal('shiftsReturns');
      return;
    }
    setTab(next);
    setSearchParams(next === 'shifts' ? {} : { tab: next }, { replace: true });
  };

  const [openShiftOpen, setOpenShiftOpen] = useState(false);
  const [cashMoveOpen, setCashMoveOpen] = useState(false);
  const [closeShiftOpen, setCloseShiftOpen] = useState(false);
  const [opsReady, setOpsReady] = useState(false);
  const [sellAfterOpening, setSellAfterOpening] = useState(false);
  const [zReportShift, setZReportShift] = useState<Shift | null>(null);
  const [staffSwitchOpen, setStaffSwitchOpen] = useState(false);

  const [selectedOrderIdForReturn, setSelectedOrderIdForReturn] = useState('');
  const [returnTargetOrder, setReturnTargetOrder] = useState<Order | null>(null);
  const [pendingSupReturnOrder, setPendingSupReturnOrder] = useState<Order | null>(null);
  const [previewCreditNote, setPreviewCreditNote] = useState<CreditNote | null>(null);

  useEffect(() => {
    setShiftsPage(1);
    setReturnsPage(1);
    setOpenShiftOpen(false);
    setCashMoveOpen(false);
    setCloseShiftOpen(false);
    setZReportShift(null);
    setStaffSwitchOpen(false);
    setSelectedOrderIdForReturn('');
    setReturnTargetOrder(null);
    setPendingSupReturnOrder(null);
    setPreviewCreditNote(null);
    setOpsReady(false);
    let current = true;
    if (activeTenant && !posLocked) {
      void Promise.all([
        loadOps(activeTenant.id, activeBranch?.id ?? null),
        loadFinance(activeTenant.id, activeBranch?.id ?? null),
      ]).then(() => current && setOpsReady(true));
    }
    return () => {
      current = false;
    };
  }, [activeTenant?.id, activeBranch?.id, activeStaff?.id, posLocked, loadOps, loadFinance]);

  const activeOpenShift = useMemo(
    () => selectActiveOpenShift(shifts, activeBranch?.id ?? null),
    [shifts, activeBranch?.id]
  );

  const returnableOrders = useMemo(
    () =>
      orders.filter((o) => !getOrderReturnSummary(o, creditNotes).isFullyReturned),
    [orders, creditNotes]
  );

  useEffect(() => {
    if (returnableOrders.length === 0) {
      if (selectedOrderIdForReturn) setSelectedOrderIdForReturn('');
      return;
    }
    const stillValid = returnableOrders.some((o) => o.id === selectedOrderIdForReturn);
    if (!stillValid) {
      setSelectedOrderIdForReturn(returnableOrders[0].id);
    }
  }, [returnableOrders, selectedOrderIdForReturn]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;
  const varianceTolerance = Math.pow(10, -dec) / 2;

  const openMetrics = useMemo(
    () =>
      activeOpenShift
        ? computeShiftMetrics(activeOpenShift, orders, creditNotes, dec, customerPayments)
        : null,
    [activeOpenShift, orders, creditNotes, dec, customerPayments]
  );

  // The start screen links straight to opening or closing. Closing waits for the sales, so the expected cash is right.
  const requestedAction = searchParams.get('action');
  useEffect(() => {
    if (!requestedAction || !opsReady) return;
    if (hasShiftsReturnsFeature && (isSuperAdmin || hasStaffPermission(activeStaff, 'canManageShift'))) {
      if (requestedAction === 'close' && activeOpenShift) setCloseShiftOpen(true);
      if (requestedAction === 'open' && !activeOpenShift) {
        setSellAfterOpening(true);
        setOpenShiftOpen(true);
      }
    }
    setSearchParams({}, { replace: true });
  }, [requestedAction, opsReady, activeOpenShift, activeStaff, isSuperAdmin, hasShiftsReturnsFeature, setSearchParams]);

  const financeExpenses = useFinanceStore((s) => s.expenses);
  const financePurchases = useFinanceStore((s) => s.purchases);
  const dailyRefresh = useMemo(
    () => ({ shifts, orders, creditNotes, customerPayments, financeExpenses, financePurchases }),
    [shifts, orders, creditNotes, customerPayments, financeExpenses, financePurchases]
  );

  if (!activeTenant || !activeBranch || !activeStaff) return null;

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const canManageShift =
    hasShiftsReturnsFeature && (isSuperAdmin || hasStaffPermission(activeStaff, 'canManageShift'));
  const canRefund =
    hasShiftsReturnsFeature && (isSuperAdmin || hasStaffPermission(activeStaff, 'canRefund'));
  const canManageStaff = canManageStaffAccounts(isSuperAdmin, activeStaff);

  const netVarianceSum = roundMoney(
    shifts
      .filter((s) => s.status === 'closed')
      .reduce((sum, s) => sum + (Number(s.variance) || 0), 0),
    dec
  );

  const totalReturnsAmt = roundMoney(
    creditNotes.reduce((s, r) => s + (Number(r.total) || 0), 0),
    dec
  );
  const totalReturnsVat = roundMoney(
    creditNotes.reduce((s, r) => s + (Number(r.vat_amount) || 0), 0),
    dec
  );

  const pagedShifts = shifts.slice(
    (shiftsPage - 1) * TABLE_PAGINATION_SIZE,
    shiftsPage * TABLE_PAGINATION_SIZE
  );
  const pagedCreditNotes = creditNotes.slice(
    (returnsPage - 1) * TABLE_PAGINATION_SIZE,
    returnsPage * TABLE_PAGINATION_SIZE
  );

  const handleTriggerReturn = (ord: Order | undefined) => {
    if (!hasShiftsReturnsFeature) {
      openFeatureLockedModal('shiftsReturns');
      return;
    }
    if (!ord) {
      showToast('⚠️ اختر فاتورة قابلة للإرجاع أولاً', 'amber');
      return;
    }
    if (canRefund) {
      setReturnTargetOrder(ord);
    } else {
      setPendingSupReturnOrder(ord);
    }
  };

  const handleExportShifts = () => {
    if (shifts.length === 0) {
      showToast('⚠️ لا توجد ورديات للتصدير حالياً', 'amber');
      return;
    }
    const today = toLocalDateIso();
    exportCsvFile(
      `تقرير-الورديات-${today}.csv`,
      [
        'رقم الوردية',
        'الحالة',
        'فتح بواسطة',
        'وقت الفتح',
        'وقت الإغلاق',
        'العهدة الافتتاحية',
        'مبيعات نقدي',
        'مبيعات شبكة',
        'مبيعات آجل',
        'تحصيلات آجل نقدي',
        'مرتجعات',
        'المتوقع بالدرج',
        'الجرد الفعلي',
        'العجز / الزيادة',
      ],
      shifts.map((s) => {
        const m = computeShiftMetrics(s, orders, creditNotes, dec, customerPayments);
        return [
          s.shift_number,
          s.status === 'open' ? 'مفتوحة' : 'مغلقة',
          s.opened_by_name,
          formatDateTime(s.opened_at),
          s.closed_at ? formatDateTime(s.closed_at) : '--',
          formatAmountNumber(m.opening_cash, activeTenant.currency_code),
          formatAmountNumber(m.cash_sales, activeTenant.currency_code),
          formatAmountNumber(m.card_sales, activeTenant.currency_code),
          formatAmountNumber(m.credit_sales || 0, activeTenant.currency_code),
          formatAmountNumber(m.credit_cash_collections || 0, activeTenant.currency_code),
          formatAmountNumber(m.cash_refunds + m.card_refunds + (m.credit_refunds || 0), activeTenant.currency_code),
          formatAmountNumber(m.expected_cash, activeTenant.currency_code),
          s.actual_cash !== null ? formatAmountNumber(s.actual_cash, activeTenant.currency_code) : '--',
          s.variance !== null ? formatAmountNumber(s.variance, activeTenant.currency_code) : '--',
        ];
      })
    );
    showToast(`✅ تم تصدير ${shifts.length} وردية إلى ملف CSV`, 'forest');
  };

  const handleExportReturns = () => {
    if (creditNotes.length === 0) {
      showToast('⚠️ لا توجد مرتجعات للتصدير حالياً', 'amber');
      return;
    }
    const today = toLocalDateIso();
    exportCsvFile(
      `سجل-المرتجعات-${today}.csv`,
      ['رقم الإشعار', 'الفاتورة الأصلية', 'التاريخ', 'الموظف', 'السبب', 'الوسيلة', 'الضريبة المستردة', 'إجمالي المرتجع'],
      creditNotes.map((c) => [
        c.credit_note_number,
        c.original_invoice_number,
        formatDateTime(c.created_at),
        c.actor_name,
        c.reason,
        c.refund_method === 'cash' ? 'نقدي' : 'شبكة',
        formatAmountNumber(c.vat_amount, activeTenant.currency_code),
        formatAmountNumber(c.total, activeTenant.currency_code),
      ])
    );
    showToast(`✅ تم تصدير ${creditNotes.length} إشعار دائن`, 'forest');
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            🔐 الورديات وصندوق الكاشير والصلاحيات والمرتجعات
          </h1>
          <p className="text-xs text-gray-500">
            {w('shiftsHint')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setStaffSwitchOpen(true)}
            className="btn btn-secondary btn-md"
          >
            <span>🔑</span>
            <span>تبديل الموظف (PIN)</span>
          </button>

          {activeOpenShift ? (
            canManageShift && (
              <button
                type="button"
                data-tour="shift-button"
                onClick={() => setCloseShiftOpen(true)}
                className="btn btn-danger btn-md"
              >
                <span>🔒</span>
                <span>{w('closeShift')}</span>
              </button>
            )
          ) : (
            canManageShift && (
              <button
                type="button"
                data-tour="shift-button"
                onClick={() => setOpenShiftOpen(true)}
                className="btn btn-primary btn-md"
              >
                <span>🟢</span>
                <span>فتح وردية جديدة</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div data-tour="shift-tabs" className="segmented-group overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => handleSelectTab('shifts')}
          className={`segmented-item ${tab === 'shifts' ? 'is-active' : ''}`}
        >
          {hasShiftsReturnsFeature
            ? '💵 الورديات وصندوق الكاشير'
            : '🔒 الورديات وصندوق الكاشير'}
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('daily')}
          className={`segmented-item ${tab === 'daily' ? 'is-active' : ''}`}
        >
          {hasShiftsReturnsFeature ? '✅ قفل اليوم' : '🔒 قفل اليوم'}
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('returns')}
          className={`segmented-item ${tab === 'returns' ? 'is-active' : ''}`}
        >
          {hasShiftsReturnsFeature
            ? `↩️ ${w('returnsTab')} (${creditNotes.length})`
            : `🔒 ${w('returnsTab')}`}
        </button>
        {canManageStaff && (
          <button
            type="button"
            onClick={() => handleSelectTab('staff')}
            className={`segmented-item ${tab === 'staff' ? 'is-active' : ''}`}
          >
            👥 حسابات الموظفين والصلاحيات
          </button>
        )}
        {attendanceOn && (
          <button
            type="button"
            onClick={() => handleSelectTab('attendance')}
            className={`segmented-item ${tab === 'attendance' ? 'is-active' : ''}`}
          >
            🕒 الحضور والانصراف
          </button>
        )}
        {canManagePayroll && payrollOn && (
          <button
            type="button"
            onClick={() => handleSelectTab('payroll')}
            className={`segmented-item ${tab === 'payroll' ? 'is-active' : ''}`}
          >
            💼 الرواتب والسلف
          </button>
        )}
      </div>

      {/* Daily close: records vs counted cash vs card terminal */}
      {tab === 'daily' && hasShiftsReturnsFeature && (
        <DailyClosePanel
          tenant={activeTenant}
          branch={activeBranch}
          staffName={activeStaff.name}
          canClose={canManageShift}
          canReopen={isSuperAdmin || activeStaff.role === 'owner'}
          refreshToken={dailyRefresh}
          onCloseShift={() => setCloseShiftOpen(true)}
        />
      )}

      {/* TAB 1: Shifts & Cash Drawer */}
      {tab === 'shifts' && hasShiftsReturnsFeature && (
        <div className="space-y-5">
          {/* Active Shift Panel */}
          <div className="bg-white rounded-2xl p-5 border border-gray-200">
            {activeOpenShift && openMetrics ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-extrabold">
                        🟢 وردية مفتوحة
                      </span>
                      <span className="font-mono font-extrabold text-forest text-sm">
                        {activeOpenShift.shift_number}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500">
                      فُتحت بواسطة <strong>{activeOpenShift.opened_by_name}</strong>{' '}في{' '}
                      <span dir="ltr" className="inline-block">
                        {formatDateTime(activeOpenShift.opened_at)}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setZReportShift(activeOpenShift)}
                      className="btn btn-secondary btn-sm"
                    >
                      📊 معاينة {w('shiftReport')}
                    </button>
                    {canManageShift && (
                      <button
                        type="button"
                        onClick={() => setCashMoveOpen(true)}
                        className="btn btn-soft btn-sm"
                      >
                        💵 إيداع / سحب صندوق
                      </button>
                    )}
                    {canManageShift && (
                      <button
                        type="button"
                        onClick={() => setCloseShiftOpen(true)}
                        className="btn btn-danger btn-sm"
                      >
                        🔒 إغلاق الوردية وجرد
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                  <div className="bg-stoneBg rounded-xl p-3 border border-gray-200">
                    <span className="text-gray-600 font-bold">{w('openingCash')}</span>
                    <p className="text-sm font-extrabold text-gray-900 mt-1">
                      {fmt(openMetrics.opening_cash)}
                    </p>
                  </div>
                  <div className="bg-emerald-50/70 rounded-xl p-3 border border-emerald-200">
                    <span className="text-emerald-800 font-bold">مبيعات نقدي</span>
                    <p className="text-sm font-extrabold text-emerald-700 mt-1">
                      {fmt(openMetrics.cash_sales)}
                    </p>
                  </div>
                  <div className="bg-blue-50/70 rounded-xl p-3 border border-blue-200">
                    <span className="text-blue-800 font-bold">مبيعات شبكة / مدى</span>
                    <p className="text-sm font-extrabold text-blue-700 mt-1">
                      {fmt(openMetrics.card_sales)}
                    </p>
                    {(openMetrics.app_sales || 0) > 0 && (
                      <p className="text-[11px] font-bold text-blue-800">منها {fmt(openMetrics.app_sales || 0)} من تطبيقات التوصيل</p>
                    )}
                  </div>
                  <div className="bg-rose-50/70 rounded-xl p-3 border border-rose-200">
                    <span className="text-rose-800 font-bold">مرتجعات الوردية</span>
                    <p className="text-sm font-extrabold text-rose-700 mt-1">
                      {fmt(openMetrics.cash_refunds + openMetrics.card_refunds + (openMetrics.credit_refunds || 0))}
                    </p>
                  </div>
                  <div className="bg-stoneBg rounded-xl p-3 border border-gray-200">
                    <span className="text-gray-600 font-bold">حركات الصندوق (+/-)</span>
                    <p className="text-sm font-extrabold text-gray-800 mt-1">
                      +{fmt(openMetrics.total_cash_in)} / -{fmt(openMetrics.total_cash_out)}
                    </p>
                  </div>
                  <div className="bg-forest-soft rounded-xl p-3 border border-forest/20">
                    <span className="text-forest font-bold">النقد المتوقع بالدرج</span>
                    <p className="text-sm font-extrabold text-forest mt-1">
                      {fmt(openMetrics.expected_cash)}
                    </p>
                  </div>
                </div>

                {(activeOpenShift.cash_movements || []).length > 0 && (
                  <div className="pt-2">
                    <h4 className="text-xs font-extrabold text-gray-700 mb-2">
                      💵 حركات الصندوق اليدوية في هذه الوردية:
                    </h4>
                    <div className="space-y-1.5">
                      {activeOpenShift.cash_movements.map((mv) => (
                        <div
                          key={mv.id}
                          className="bg-stoneBg rounded-xl px-3 py-2 border border-gray-200 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                                mv.type === 'in'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-700'
                              }`}
                            >
                              {mv.type === 'in' ? '+ إيداع' : '- سحب'}
                            </span>
                            <strong className="text-gray-900">{fmt(mv.amount)}</strong>
                            <span className="text-gray-600 truncate">— {mv.reason}</span>
                            <span className="text-[10px] text-gray-600">({mv.actor_name})</span>
                          </div>
                          {canManageShift && (isSuperAdmin || activeStaff.role === 'owner' || activeStaff.role === 'manager') && (
                            <button
                              type="button"
                              onClick={() =>
                                openConfirm({
                                  title: 'حذف حركة صندوق',
                                  message: `هل تريد حذف حركة (${mv.type === 'in' ? 'إيداع' : 'سحب'}: ${fmt(mv.amount)})؟`,
                                  danger: true,
                                  confirmLabel: 'حذف',
                                  onConfirm: async () => {
                                    try {
                                      const res = await deleteCashMovement({
                                        shiftId: activeOpenShift.id,
                                        movementId: mv.id,
                                        currencyCode: activeTenant.currency_code,
                                      });
                                      if (!res.ok) {
                                        showToast(res.error || 'تعذر حذف حركة الصندوق', 'rose');
                                        return;
                                      }
                                      await recordAuditEvent(
                                        'tenant_ops',
                                        activeStaff.name,
                                        `حذف حركة صندوق (${mv.type === 'in' ? 'إيداع' : 'سحب'} ${fmt(mv.amount)}) من الوردية ${activeOpenShift.shift_number}`,
                                        activeTenant.id
                                      );
                                      showToast('🗑️ تم حذف حركة الصندوق', 'amber');
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error ? err.message : 'تعذر حذف حركة الصندوق',
                                        'rose'
                                      );
                                    }
                                  },
                                })
                              }
                              className="btn btn-danger btn-icon-sm"
                              title="حذف الحركة (للمشرف أو المالك)"
                            >
                              🗑️
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-6 space-y-3">
                <p className="text-sm font-extrabold text-gray-800">
                  🔴 لا توجد وردية مفتوحة في فرع {activeBranch.name} حالياً
                </p>
                <p className="text-xs text-gray-500">
                  {w('shiftsStart')}
                </p>
                {canManageShift ? (
                  <button
                    type="button"
                    onClick={() => setOpenShiftOpen(true)}
                    className="btn btn-primary btn-md"
                  >
                    🟢 فتح وردية جديدة الآن
                  </button>
                ) : (
                  <p className="text-xs font-bold text-amber-700">
                    🔒 صلاحية فتح الوردية مخصصة للمشرف أو المالك
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Shifts Z-Reports Archive Table */}
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-extrabold text-base text-gray-900">
                  📜 سجل الورديات وتقارير إغلاق الصندوق
                </h3>
                <p className="text-xs text-gray-500">
                  يُحفظ سجل كل وردية مع {w('openingCash')}، المبيعات النقدية والشبكة، المرتجعات، والعجز أو الزيادة
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-extrabold px-3 py-1.5 rounded-xl bg-stoneBg text-gray-700 border border-gray-200">
                  صافي الفروقات: {netVarianceSum > 0 ? `+${fmt(netVarianceSum)}` : fmt(netVarianceSum)}
                </span>
                <button
                  type="button"
                  onClick={handleExportShifts}
                  className="btn btn-soft btn-sm"
                >
                  ⬇️ تصدير إكسل
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                    <th className="py-3 px-4">رقم الوردية</th>
                    <th className="py-3 px-3">الكاشير / الفتح والإغلاق</th>
                    <th className="py-3 px-3">{w('openingCash')}</th>
                    <th className="py-3 px-3">مبيعات كاش / مدى</th>
                    <th className="py-3 px-3">المتوقع بالصندوق</th>
                    <th className="py-3 px-3">الجرد الفعلي</th>
                    <th className="py-3 px-3 text-center">العجز / الزيادة</th>
                    <th className="py-3 px-4 text-center">تقرير الإغلاق</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                  {pagedShifts.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-gray-600 font-bold">
                        لا توجد ورديات مسجلة حتى الآن
                      </td>
                    </tr>
                  ) : (
                    pagedShifts.map((sh) => {
                      const m = computeShiftMetrics(sh, orders, creditNotes, dec, customerPayments);
                      const diff = sh.status === 'closed' ? sh.variance ?? 0 : null;
                      return (
                        <tr key={sh.id} className="hover:bg-stoneBg/60">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="font-mono font-extrabold text-forest">
                              {sh.shift_number}
                            </span>
                            <span
                              className={`mr-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                                sh.status === 'open'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-gray-100 text-gray-600'
                              }`}
                            >
                              {sh.status === 'open' ? 'مفتوحة' : 'مغلقة'}
                            </span>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap text-xs">
                            <p className="font-bold text-gray-800">{sh.opened_by_name}</p>
                            <p className="text-[10px] text-gray-500">{formatDateTime(sh.opened_at)}</p>
                          </td>
                          <td className="py-3 px-3 font-bold whitespace-nowrap">{fmt(m.opening_cash)}</td>
                          <td className="py-3 px-3 whitespace-nowrap text-xs">
                            <p className="font-bold text-emerald-700">💵 {fmt(m.cash_sales)}</p>
                            <p className="text-[11px] text-blue-700">💳 {fmt(m.card_sales)}</p>
                            {(m.credit_sales || 0) > 0 && (
                              <p className="text-[11px] text-amber-800 font-bold">
                                📋 {fmt(m.credit_sales || 0)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-3 font-extrabold text-gray-900 whitespace-nowrap">
                            {fmt(m.expected_cash)}
                          </td>
                          <td className="py-3 px-3 font-extrabold text-forest whitespace-nowrap">
                            {sh.status === 'closed' && sh.actual_cash !== null ? fmt(sh.actual_cash) : '--'}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            {diff === null ? (
                              <span className="text-xs text-gray-400">مفتوحة</span>
                            ) : Math.abs(diff) < varianceTolerance ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-extrabold">
                                ✓ مطابق
                              </span>
                            ) : diff < 0 ? (
                              <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 text-[11px] font-extrabold">
                                عجز {fmt(diff)}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 text-[11px] font-extrabold">
                                +{fmt(diff)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setZReportShift(sh)}
                              className="btn btn-soft btn-sm"
                            >
                              📊 عرض
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              page={shiftsPage}
              totalItems={shifts.length}
              onPageChange={setShiftsPage}
            />
          </div>
        </div>
      )}

      {/* TAB 2: Returns & Credit Notes */}
      {tab === 'returns' && hasShiftsReturnsFeature && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="bg-white rounded-2xl p-4 border border-gray-200">
              <span className="text-xs font-bold text-gray-500">إجمالي المرتجعات (شامل الضريبة)</span>
              <p className="text-xl font-extrabold text-rose-600 mt-1">{fmt(totalReturnsAmt)}</p>
              <p className="text-[11px] text-gray-600 mt-0.5">عددها {creditNotes.length}</p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-gray-200">
              <span className="text-xs font-bold text-gray-500">ضريبة المرتجعات المستردة</span>
              <p className="text-xl font-extrabold text-blue-700 mt-1">{fmt(totalReturnsVat)}</p>
              <p className="text-[11px] text-gray-600 mt-0.5">تُخصم آلياً من ضريبة المخرجات بالإدارة</p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-col justify-between gap-2">
              <label htmlFor="return-order-select" className="text-xs font-bold text-gray-600">
                إصدار مرتجع جديد لفاتورة
              </label>
              <div className="flex items-center gap-2">
                <select
                  id="return-order-select"
                  value={selectedOrderIdForReturn}
                  onChange={(e) => setSelectedOrderIdForReturn(e.target.value)}
                  className="flex-1 h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
                >
                  {returnableOrders.length === 0 ? (
                    <option value="">لا توجد فواتير قابلة للإرجاع</option>
                  ) : (
                    returnableOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        #{o.invoice_number} — {fmt(o.total)}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  disabled={returnableOrders.length === 0}
                  onClick={() => {
                    const ord = returnableOrders.find((o) => o.id === selectedOrderIdForReturn);
                    handleTriggerReturn(ord);
                  }}
                  className="btn btn-danger-solid btn-sm"
                >
                  ↩️ مرتجع
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-extrabold text-base text-gray-900">
                  🧾 {w('returnsLog')}
                </h3>
                <p className="text-xs text-gray-500">
                  {w('returnsLogHint')}
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportReturns}
                className="btn btn-soft btn-sm"
              >
                ⬇️ تصدير Excel
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                    <th className="py-3 px-4">{w('returnNumber')}</th>
                    <th className="py-3 px-3">الفاتورة الأصلية</th>
                    <th className="py-3 px-3">التاريخ والموظف</th>
                    <th className="py-3 px-3">السبب</th>
                    <th className="py-3 px-3">الاسترداد</th>
                    <th className="py-3 px-3">ضريبة مستردة</th>
                    <th className="py-3 px-3">إجمالي المرتجع</th>
                    <th className="py-3 px-4 text-center">{w('returnPaper')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                  {pagedCreditNotes.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-gray-600 font-bold">
                        {w('returnsEmpty')}
                      </td>
                    </tr>
                  ) : (
                    pagedCreditNotes.map((cn) => (
                      <tr key={cn.id} className="hover:bg-stoneBg/60">
                        <td className="py-3 px-4 font-mono font-extrabold text-rose-700 whitespace-nowrap">
                          {cn.credit_note_number}
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-gray-700 whitespace-nowrap">
                          #{cn.original_invoice_number}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-xs">
                          <p className="font-bold text-gray-800">{cn.actor_name}</p>
                          <p className="text-[10px] text-gray-500">{formatDateTime(cn.created_at)}</p>
                        </td>
                        <td className="py-3 px-3 text-xs text-gray-700">{cn.reason}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-xs font-bold">
                          {cn.refund_method === 'cash' ? '💵 نقدي' : '💳 شبكة'}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-bold text-blue-700">
                          {fmt(cn.vat_amount)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-extrabold text-rose-700">
                          -{fmt(cn.total)}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setPreviewCreditNote(cn)}
                            className="btn btn-soft btn-sm"
                          >
                            🧾 عرض
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              page={returnsPage}
              totalItems={creditNotes.length}
              onPageChange={setReturnsPage}
            />
          </div>
        </div>
      )}

      {/* TAB 3: Staff Manager Panel */}
      {tab === 'staff' && canManageStaff && <StaffManagerPanel />}

      {tab === 'attendance' && (
        <AttendancePanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          staffList={staffList}
          payrollEntries={payrollEntries}
          canManage={canManagePayroll}
          canEditSettings={isOwnerOrSuperAdmin(isSuperAdmin, activeStaff)}
        />
      )}

      {/* TAB 4: Staff Payroll & Cash Advances */}
      {tab === 'payroll' && canManagePayroll && (
        <StaffPayrollPanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          staffList={staffList}
          payrollEntries={payrollEntries}
          canManage={canManagePayroll}
        />
      )}

      {/* Modals */}
      <OpenShiftModal
        open={openShiftOpen}
        onClose={() => {
          setOpenShiftOpen(false);
          setSellAfterOpening(false);
        }}
        staffName={activeStaff.name}
        currencyCode={activeTenant.currency_code}
        currencySymbol={activeTenant.currency_symbol}
        onSubmit={async ({ openingCash, notes }) => {
          try {
            const res = await openShift({
              tenantId: activeTenant.id,
              branchId: activeBranch.id,
              staffId: activeStaff.id,
              staffName: activeStaff.name,
              openingCash,
              notes,
              currencyCode: activeTenant.currency_code,
            });
            if (!res.ok) {
              showToast(res.error || 'تعذر فتح الوردية', 'rose');
              return false;
            }
            showToast(`🟢 تم فتح الوردية ${res.shift?.shift_number}`, 'forest');
            if (sellAfterOpening) navigate('/pos');
            return true;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر فتح الوردية', 'rose');
            return false;
          }
        }}
      />

      <CashMovementModal
        open={cashMoveOpen}
        onClose={() => setCashMoveOpen(false)}
        currencyCode={activeTenant.currency_code}
        currencySymbol={activeTenant.currency_symbol}
        requireSupervisorOnCashOut={activeStaff.role === 'cashier' && !isSuperAdmin}
        onSubmit={async ({ type, amount, reason, approvedBy }) => {
          if (!activeOpenShift) return false;
          try {
            const res = await addCashMovement({
              shiftId: activeOpenShift.id,
              type,
              amount,
              reason,
              actorName: activeStaff.name,
              currencyCode: activeTenant.currency_code,
            });
            if (!res.ok) {
              showToast(res.error || 'تعذر تسجيل الحركة', 'rose');
              return false;
            }
            if (approvedBy) {
              await recordAuditEvent(
                'pin_override',
                approvedBy,
                `تفويض سحب نقدي ${fmt(amount)} من الوردية ${activeOpenShift.shift_number} (${reason})`,
                activeTenant.id
              );
            }
            showToast(
              type === 'in'
                ? `✅ تم إيداع ${fmt(amount)} في الدرج`
                : `✅ تم تسجيل سحب ${fmt(amount)} من الدرج`,
              'forest'
            );
            return true;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر تسجيل الحركة', 'rose');
            return false;
          }
        }}
      />

      <CloseShiftModal
        open={closeShiftOpen}
        onClose={() => setCloseShiftOpen(false)}
        shift={activeOpenShift}
        metrics={openMetrics}
        openTableTabs={tableTabs}
        currencyCode={activeTenant.currency_code}
        currencySymbol={activeTenant.currency_symbol}
        onSubmit={async ({ actualCash, notes }) => {
          if (!activeOpenShift) return false;
          try {
            const res = await closeShift({
              shiftId: activeOpenShift.id,
              actualCash,
              notes,
              staffId: activeStaff.id,
              staffName: activeStaff.name,
              currencyCode: activeTenant.currency_code,
            });
            if (res.ok && res.shift) {
              showToast(`🔒 تم إغلاق الوردية ${res.shift.shift_number}`, 'forest');
              setZReportShift(res.shift);
              return true;
            }
            showToast(res.error || 'تعذر إغلاق الوردية', 'rose');
            return false;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر إغلاق الوردية', 'rose');
            return false;
          }
        }}
      />

      <ZReportModal
        open={Boolean(zReportShift)}
        onClose={() => setZReportShift(null)}
        shift={zReportShift}
        orders={orders}
        creditNotes={creditNotes}
        customerPayments={customerPayments}
        tenant={activeTenant}
      />

      <ReturnModal
        open={Boolean(returnTargetOrder)}
        onClose={() => setReturnTargetOrder(null)}
        order={returnTargetOrder}
        creditNotes={creditNotes}
        tenant={activeTenant}
        onSubmit={async ({ order, draftItems, refundMethod, reason, restockBom }) => {
          try {
            const res = await submitCreditNote({
              tenant: activeTenant,
              branch: activeBranch,
              order,
              draftItems,
              refundMethod,
              reason,
              restockBom,
              actorStaffId: activeStaff.id,
              actorName: activeStaff.name,
              allowTenantSync: isSuperAdmin || activeStaff.role === 'owner',
              onTenantZatcaUpdated: (updatedTenant) => {
                useAuthStore.setState((prev) => ({
                  activeTenant:
                    prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
                }));
              },
            });
            if (res.ok && res.creditNote) {
              await reloadPlanMatrixAndTenants();
              await recordAuditEvent(
                'refund',
                activeStaff.name,
                `إصدار إشعار دائن ${res.creditNote.credit_note_number} للفاتورة ${order.invoice_number}`,
                activeTenant.id
              );
              showToast(`↩️ ${w('returnDone')} ${res.creditNote.credit_note_number}`, 'forest');
              setPreviewCreditNote(res.creditNote);
              return true;
            }
            showToast(res.error || 'تعذر إصدار المرتجع', 'rose');
            return false;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر إصدار المرتجع', 'rose');
            return false;
          }
        }}
      />

      <CreditNoteModal
        open={Boolean(previewCreditNote)}
        onClose={() => setPreviewCreditNote(null)}
        creditNote={previewCreditNote}
        tenant={activeTenant}
      />

      <SupervisorPinModal
        open={Boolean(pendingSupReturnOrder)}
        title="موافقة المشرف لإصدار مرتجع"
        actionDescription={
          pendingSupReturnOrder
            ? `إصدار مرتجع للفاتورة #${pendingSupReturnOrder.invoice_number}`
            : ''
        }
        onVerified={async (supName) => {
          const ord = pendingSupReturnOrder;
          setPendingSupReturnOrder(null);
          await recordAuditEvent(
            'pin_override',
            supName,
            `تفويض مرتجع للفاتورة #${ord?.invoice_number || ''}`,
            activeTenant.id
          );
          if (ord) setReturnTargetOrder(ord);
        }}
        onCancel={() => setPendingSupReturnOrder(null)}
      />

      <StaffPinModal open={staffSwitchOpen} onClose={() => setStaffSwitchOpen(false)} />
    </div>
  );
}

export default ShiftsPage;
