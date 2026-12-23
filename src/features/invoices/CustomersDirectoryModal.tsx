import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Modal, PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { AccountStatementDocument } from '../../contracts/aiTypes';
import type {
  Branch,
  CreditNote,
  Customer,
  CustomerPayment,
  CustomerPaymentMethod,
  Order,
  Tenant,
} from '../../contracts/types';
import {
  countCustomerCustomPrices,
} from '../../services/b2bDistribution';
import {
  buildB2bPortalInviteWhatsAppText,
  buildB2bPortalUrl,
} from '../../services/b2bPortal';
import {
  buildCustomerCreditStatementDocument,
  computeCustomerBalanceSummary,
  doesPaymentBelongToCustomer,
  type CustomerBalanceSummary,
} from '../../services/creditLedger';
import {
  buildCreditReminderMessage,
  getTenantWhatsAppConfig,
  sendWhatsAppMessage,
} from '../../services/whatsappAutomation';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import {
  exportCsvFile,
  formatDateTime,
  getCustomerLoyaltyTier,
  normalizePhoneForWhatsApp,
  normalizePhoneKey,
  toLocalDateIso,
} from '../../services/formatters';
import {
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';
import { AccountStatementModal } from '../ai-assistant/AccountStatementModal';
import {
  AccountingVoucherModal,
  type AccountingVoucherData,
} from '../management/AccountingVoucherModal';
import { CustomerWalletModal } from '../menu/CustomerWalletModal';

interface CustomersDirectoryModalProps {
  open: boolean;
  onClose: () => void;
  inline?: boolean;
  orders: Order[];
  creditNotes?: CreditNote[];
  customers: Customer[];
  customerPayments?: CustomerPayment[];
  tenant: Tenant;
  branch?: Branch | null;
  onFilterByCustomer: (query: string) => void;
}

type DirectoryFilter = 'all' | 'wholesale_credit' | 'with_balance' | 'overdue';

interface MergedCustomerRow {
  key: string;
  customerRecord: Customer | null;
  name: string;
  phone: string;
  ordersCount: number;
  totalSpent: number;
  points: number;
  lastAt: string;
  customerType: 'retail' | 'wholesale';
  creditEnabled: boolean;
  summary: CustomerBalanceSummary;
}

const PAYMENT_METHOD_OPTIONS: Array<{ value: CustomerPaymentMethod; label: string }> = [
  { value: 'cash', label: '💵 نقدي (يُضاف للدرج)' },
  { value: 'card', label: '💳 شبكة / مدى' },
  { value: 'transfer', label: '🏦 تحويل بنكي' },
];

export function CustomersDirectoryModal({
  open,
  onClose,
  inline = false,
  orders,
  creditNotes = [],
  customers,
  customerPayments = [],
  tenant,
  branch,
  onFilterByCustomer,
}: CustomersDirectoryModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);

  const saveCustomer = useCatalogStore((s) => s.saveCustomer);
  const deleteCustomer = useCatalogStore((s) => s.deleteCustomer);
  const products = useCatalogStore((s) => s.products);
  const saveCustomerPayment = useFinanceStore((s) => s.saveCustomerPayment);
  const deleteCustomerPayment = useFinanceStore((s) => s.deleteCustomerPayment);

  const tableCaptionId = useId();
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filterMode, setFilterMode] = useState<DirectoryFilter>('all');
  const [page, setPage] = useState(1);

  // Inline Custom B2B Price List Editor state
  const [priceListCustomer, setPriceListCustomer] = useState<Customer | null>(null);
  const [draftCustomPrices, setDraftCustomPrices] = useState<Record<string, string>>({});
  const [savingPriceList, setSavingPriceList] = useState(false);

  const openPriceListEditor = (cust: Customer) => {
    setPriceListCustomer(cust);
    const initial: Record<string, string> = {};
    for (const p of products) {
      const existingVal = cust.custom_prices?.[p.id];
      initial[p.id] = existingVal && Number(existingVal) > 0 ? String(existingVal) : '';
    }
    setDraftCustomPrices(initial);
  };

  const applyBulkDiscountToPriceList = (pctOffWholesale: number) => {
    const next: Record<string, string> = {};
    for (const p of products) {
      const base = p.wholesale_price && p.wholesale_price > 0 ? p.wholesale_price : p.price;
      const discounted = roundMoney(base * (1 - pctOffWholesale / 100), dec);
      next[p.id] = discounted > 0 ? String(discounted) : '';
    }
    setDraftCustomPrices(next);
  };

  const handleSavePriceList = async (e: FormEvent) => {
    e.preventDefault();
    if (!priceListCustomer || savingPriceList) return;
    setSavingPriceList(true);
    try {
      const cleaned: Record<string, number> = {};
      for (const [pid, raw] of Object.entries(draftCustomPrices)) {
        const val = Number(raw);
        if (raw.trim() && Number.isFinite(val) && val > 0) {
          cleaned[pid] = roundMoney(val, dec);
        }
      }
      const res = await saveCustomer({
        id: priceListCustomer.id,
        tenantId: tenant.id,
        name: priceListCustomer.name,
        phone: priceListCustomer.phone,
        customer_type: priceListCustomer.customer_type || 'wholesale',
        credit_enabled: Boolean(priceListCustomer.credit_enabled),
        credit_limit: priceListCustomer.credit_limit ?? 0,
        payment_terms_days: priceListCustomer.payment_terms_days ?? 30,
        opening_balance: priceListCustomer.opening_balance ?? 0,
        vat_number: priceListCustomer.vat_number ?? '',
        notes: priceListCustomer.notes ?? '',
        custom_prices: cleaned,
        portal_pin: priceListCustomer.portal_pin ?? '',
        decimals: dec,
      });
      if (!res.ok) {
        showToast(res.error || 'تعذر حفظ قائمة الأسعار الخاصة', 'rose');
        return;
      }
      const count = Object.keys(cleaned).length;
      showToast(
        count > 0
          ? `⭐ تم حفظ ${count} سعر خاص للعميل «${priceListCustomer.name}» — تُطبّق تلقائياً في الكاشير وعروض الأسعار والتوزيع`
          : `✓ تم مسح الأسعار الخاصة للعميل «${priceListCustomer.name}» والعودة للسعر العام`,
        'forest'
      );
      setPriceListCustomer(null);
    } finally {
      setSavingPriceList(false);
    }
  };

  const [walletPreviewCustomer, setWalletPreviewCustomer] = useState<MergedCustomerRow | null>(null);
  const [statementDoc, setStatementDoc] = useState<AccountStatementDocument | null>(null);
  const [voucherData, setVoucherData] = useState<AccountingVoucherData | null>(null);

  // Add / Edit Customer Form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custType, setCustType] = useState<'retail' | 'wholesale'>('wholesale');
  const [custCreditEnabled, setCustCreditEnabled] = useState(true);
  const [custCreditLimit, setCustCreditLimit] = useState('0');
  const [custTermsDays, setCustTermsDays] = useState('15');
  const [custOpeningBalance, setCustOpeningBalance] = useState('0');
  const [custVatNumber, setCustVatNumber] = useState('');
  const [custPortalPin, setCustPortalPin] = useState('');
  const [custNotes, setCustNotes] = useState('');
  const [savingCustomer, setSavingCustomer] = useState(false);

  // Payment Collection Modal state
  const [paymentTargetRow, setPaymentTargetRow] = useState<MergedCustomerRow | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<CustomerPaymentMethod>('cash');
  const [payDate, setPayDate] = useState(toLocalDateIso());
  const [payNote, setPayNote] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [sendingBulkReminders, setSendingBulkReminders] = useState(false);

  const canSellCredit = isSuperAdmin || hasStaffPermission(activeStaff, 'canSellCredit');
  const canDeletePayments =
    isSuperAdmin || activeStaff?.role === 'owner' || activeStaff?.role === 'manager';

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setWalletPreviewCustomer(null);
    setStatementDoc(null);
    setFormOpen(false);
    setPaymentTargetRow(null);
    if (open) {
      setSearchInput('');
      setDebouncedQuery('');
      setFilterMode('all');
      setPage(1);
    }
  }, [open, tenant.id]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const todayIso = toLocalDateIso();

  const allMergedRows = useMemo(() => {
    const map = new Map<string, MergedCustomerRow>();
    const refundedByOrderId = new Map<string, number>();
    for (const cn of creditNotes) {
      refundedByOrderId.set(
        cn.original_order_id,
        roundMoney((refundedByOrderId.get(cn.original_order_id) || 0) + (Number(cn.total) || 0), dec)
      );
    }

    for (const c of customers) {
      const pKey = normalizePhoneKey(c.phone);
      const key = pKey ? `p:${pKey}` : `id:${c.id}`;
      const summary = computeCustomerBalanceSummary({
        customer: c,
        orders,
        creditNotes,
        payments: customerPayments,
        decimals: dec,
        todayIso,
      });
      map.set(key, {
        key,
        customerRecord: c,
        name: c.name || 'عميل مسجّل',
        phone: c.phone || '',
        ordersCount: c.visits_count || 0,
        totalSpent: roundMoney(c.total_spent || 0, dec),
        points: c.loyalty_points || 0,
        lastAt: c.last_order_at || c.created_at || '',
        customerType: c.customer_type === 'wholesale' ? 'wholesale' : 'retail',
        creditEnabled: Boolean(c.credit_enabled),
        summary,
      });
    }

    for (const ord of orders) {
      const name = String(ord.customer_name || '').trim();
      const phone = String(ord.customer_phone || '').trim();
      if (!name && !phone && !ord.customer_id) continue;

      if (ord.customer_id) {
        const linked = Array.from(map.values()).find((r) => r.customerRecord?.id === ord.customer_id);
        if (linked) continue;
      }

      const pKey = normalizePhoneKey(phone);
      const key = pKey ? `p:${pKey}` : `n:${name.toLowerCase()}`;
      const netOrdTotal = Math.max(
        0,
        roundMoney((Number(ord.total) || 0) - (refundedByOrderId.get(ord.id) || 0), dec)
      );
      const earnedForOrder = pKey ? Math.floor(netOrdTotal / 10) : 0;
      const existing = map.get(key);
      if (!existing) {
        const synthetic: Customer = {
          id: `order_cust_${key}`,
          tenant_id: tenant.id,
          name: name || 'عميل مسجّل',
          phone,
          loyalty_points: earnedForOrder,
          redeemed_points: 0,
          total_spent: netOrdTotal,
          visits_count: 1,
          last_order_at: ord.created_at,
          created_at: ord.created_at,
          customer_type: ord.pricing_tier === 'wholesale' ? 'wholesale' : 'retail',
          credit_enabled: ord.payment_method === 'credit',
        };
        const summary = computeCustomerBalanceSummary({
          customer: synthetic,
          orders,
          creditNotes,
          payments: customerPayments,
          decimals: dec,
          todayIso,
        });
        map.set(key, {
          key,
          customerRecord: null,
          name: synthetic.name,
          phone,
          ordersCount: 1,
          totalSpent: netOrdTotal,
          points: earnedForOrder,
          lastAt: ord.created_at,
          customerType: synthetic.customer_type || 'retail',
          creditEnabled: Boolean(synthetic.credit_enabled),
          summary,
        });
      } else if (!existing.customerRecord) {
        if (name && existing.name === 'عميل مسجّل') existing.name = name;
        existing.ordersCount += 1;
        existing.totalSpent = roundMoney(existing.totalSpent + netOrdTotal, dec);
        existing.points += earnedForOrder;
        if (ord.created_at > existing.lastAt) existing.lastAt = ord.created_at;
      }
    }

    return Array.from(map.values()).sort(
      (a, b) =>
        b.summary.currentBalance - a.summary.currentBalance ||
        b.totalSpent - a.totalSpent
    );
  }, [customers, orders, creditNotes, customerPayments, dec, todayIso, tenant.id]);

  const kpiStats = useMemo(() => {
    let wholesaleCount = 0;
    let totalReceivables = 0;
    let totalOverdue = 0;
    let totalCollected = 0;
    for (const r of allMergedRows) {
      if (r.customerType === 'wholesale' || r.creditEnabled) wholesaleCount += 1;
      totalReceivables = roundMoney(totalReceivables + r.summary.currentBalance, dec);
      totalOverdue = roundMoney(totalOverdue + r.summary.overdueAmount, dec);
      totalCollected = roundMoney(totalCollected + r.summary.totalCollected, dec);
    }
    return {
      totalCustomers: allMergedRows.length,
      wholesaleCount,
      totalReceivables,
      totalOverdue,
      totalCollected,
    };
  }, [allMergedRows, dec]);

  const filteredRows = useMemo(() => {
    const normQueryPhone = normalizePhoneKey(debouncedQuery);
    return allMergedRows.filter((r) => {
      if (filterMode === 'wholesale_credit' && r.customerType !== 'wholesale' && !r.creditEnabled) {
        return false;
      }
      if (filterMode === 'with_balance' && r.summary.currentBalance <= 0) {
        return false;
      }
      if (filterMode === 'overdue' && r.summary.overdueAmount <= 0) {
        return false;
      }
      if (!debouncedQuery) return true;
      if (r.name.toLowerCase().includes(debouncedQuery)) return true;
      if (r.phone.toLowerCase().includes(debouncedQuery)) return true;
      if (r.customerRecord?.vat_number?.toLowerCase().includes(debouncedQuery)) return true;
      if (normQueryPhone) {
        const rowPhoneKey = normalizePhoneKey(r.phone);
        if (rowPhoneKey && rowPhoneKey.includes(normQueryPhone)) return true;
      }
      return false;
    });
  }, [allMergedRows, filterMode, debouncedQuery]);

  const paged = filteredRows.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );

  const openCreateCustomerForm = () => {
    setEditingCustomerId(null);
    setCustName('');
    setCustPhone('');
    setCustType('wholesale');
    setCustCreditEnabled(true);
    setCustCreditLimit('0');
    setCustTermsDays('15');
    setCustOpeningBalance('0');
    setCustVatNumber('');
    setCustPortalPin('');
    setCustNotes('');
    setFormOpen(true);
  };

  const openEditCustomerForm = (row: MergedCustomerRow) => {
    const rec = row.customerRecord;
    setEditingCustomerId(rec?.id ?? null);
    setCustName(rec?.name || row.name);
    setCustPhone(rec?.phone || row.phone);
    setCustType(rec?.customer_type === 'wholesale' ? 'wholesale' : row.customerType);
    setCustCreditEnabled(Boolean(rec?.credit_enabled ?? row.creditEnabled));
    setCustCreditLimit(String(rec?.credit_limit ?? 0));
    setCustTermsDays(String(rec?.payment_terms_days ?? 15));
    setCustOpeningBalance(String(rec?.opening_balance ?? 0));
    setCustVatNumber(rec?.vat_number || '');
    setCustPortalPin(rec?.portal_pin || '');
    setCustNotes(rec?.notes || '');
    setFormOpen(true);
  };

  const handleSaveCustomerForm = async (e: FormEvent) => {
    e.preventDefault();
    if (savingCustomer) return;
    setSavingCustomer(true);
    try {
      const res = await saveCustomer({
        id: editingCustomerId || undefined,
        tenantId: tenant.id,
        name: custName,
        phone: custPhone,
        customer_type: custType,
        credit_enabled: custCreditEnabled,
        credit_limit: Number(custCreditLimit) || 0,
        payment_terms_days: Number(custTermsDays) || 0,
        opening_balance: Number(custOpeningBalance) || 0,
        vat_number: custVatNumber,
        portal_pin: custPortalPin,
        notes: custNotes,
        decimals: dec,
      });
      if (!res.ok) {
        showToast(res.error || 'تعذر حفظ بيانات العميل', 'amber');
        return;
      }
      await recordAuditEvent(
        'tenant_ops',
        activeStaff?.name || 'مالك النظام',
        `${editingCustomerId ? 'تحديث' : 'إضافة'} عميل ${custType === 'wholesale' ? 'جملة' : 'قطاعي'}: ${custName.trim()}${custCreditEnabled ? ' (آجل مفعّل)' : ''}`,
        tenant.id
      );
      showToast(
        editingCustomerId ? '✅ تم تحديث بيانات العميل بنجاح' : '✅ تم إضافة العميل بنجاح',
        'forest'
      );
      setFormOpen(false);
    } finally {
      setSavingCustomer(false);
    }
  };

  const openPaymentModal = (row: MergedCustomerRow) => {
    if (!canSellCredit) {
      showToast('🔒 تحصيل دفعات الآجل يتطلب صلاحية «البيع بالآجل وتحصيل الذمم».', 'amber');
      return;
    }
    if (!row.customerRecord) {
      showToast('ℹ️ يرجى حفظ بطاقة العميل أولاً لتسجيل تحصيلات الآجل عليه.', 'amber');
      openEditCustomerForm(row);
      return;
    }
    setPaymentTargetRow(row);
    setPayAmount(row.summary.currentBalance > 0 ? String(row.summary.currentBalance) : '');
    setPayMethod('cash');
    setPayDate(toLocalDateIso());
    setPayNote('');
  };

  const handleSavePayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!paymentTargetRow?.customerRecord || savingPayment) return;
    if (!branch) {
      showToast('⚠️ يرجى تحديد الفرع النشط أولاً', 'amber');
      return;
    }
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('⚠️ أدخل مبلغ تحصيل صحيح أكبر من صفر', 'amber');
      return;
    }
    setSavingPayment(true);
    try {
      const res = await saveCustomerPayment({
        tenantId: tenant.id,
        branchId: branch.id,
        customer: paymentTargetRow.customerRecord,
        amount: amt,
        method: payMethod,
        paymentDate: payDate,
        referenceNote: payNote,
        actorStaffId: activeStaff?.id ?? null,
        actorName: activeStaff?.name || 'مالك النظام',
        decimals: dec,
      });
      if (!res.ok) {
        showToast(res.error || 'تعذر تسجيل التحصيل', 'rose');
        return;
      }
      await recordAuditEvent(
        'tenant_ops',
        activeStaff?.name || 'مالك النظام',
        `تحصيل دفعة آجل ${fmt(amt)} من ${paymentTargetRow.name} (${payMethod})`,
        tenant.id
      );
      showToast(`✅ تم تسجيل سند قبض بمبلغ ${fmt(amt)} للعميل ${paymentTargetRow.name}`, 'forest');
      const prevBal = paymentTargetRow.summary.currentBalance;
      setVoucherData({
        type: 'receipt',
        voucherNumber: `RCV-${(res.payment?.id || Date.now().toString()).slice(0, 8).toUpperCase()}`,
        date: payDate,
        partyName: paymentTargetRow.name,
        partyPhone: paymentTargetRow.phone,
        partyVat: paymentTargetRow.customerRecord?.vat_number,
        amount: amt,
        method: payMethod,
        previousBalance: prevBal,
        newBalance: roundMoney(Math.max(0, prevBal - amt), dec),
        note: payNote,
        actorName: activeStaff?.name || 'مالك النظام',
      });
      setPaymentTargetRow(null);
    } finally {
      setSavingPayment(false);
    }
  };

  const handleOpenStatement = (row: MergedCustomerRow) => {
    const customerObj: Customer = row.customerRecord || {
      id: `temp_${row.key}`,
      tenant_id: tenant.id,
      name: row.name,
      phone: row.phone,
      loyalty_points: row.points,
      redeemed_points: 0,
      total_spent: row.totalSpent,
      visits_count: row.ordersCount,
      last_order_at: row.lastAt || null,
      created_at: row.lastAt || new Date().toISOString(),
      customer_type: row.customerType,
      credit_enabled: row.creditEnabled,
    };
    const doc = buildCustomerCreditStatementDocument({
      tenant,
      branchName: branch?.name || 'الفرع الرئيسي',
      customer: customerObj,
      orders,
      creditNotes,
      payments: customerPayments,
    });
    setStatementDoc(doc);
  };

  const handleDeleteCustomer = (row: MergedCustomerRow) => {
    if (!row.customerRecord) return;
    openConfirm({
      title: 'حذف عميل',
      message: `هل أنت متأكد من حذف العميل «${row.name}» من الدليل؟ (لا يمكن حذف عميل عليه رصيد آجل غير مسدد)`,
      danger: true,
      confirmLabel: 'حذف العميل',
      onConfirm: async () => {
        const res = await deleteCustomer(row.customerRecord!.id, tenant.id);
        if (!res.ok) {
          showToast(res.error || 'تعذر حذف العميل', 'rose');
          return;
        }
        showToast(`🗑️ تم حذف العميل «${row.name}»`, 'amber');
      },
    });
  };

  const handleExport = () => {
    if (filteredRows.length === 0) {
      showToast('⚠️ لا توجد بيانات عملاء للتصدير', 'amber');
      return;
    }
    const today = toLocalDateIso();
    exportCsvFile(
      `دليل-العملاء-والآجل-${today}.csv`,
      [
        'اسم العميل',
        'النوع',
        'رقم الجوال',
        'تفعيل الآجل',
        'الحد الائتماني',
        'الرصيد الافتتاحي',
        'إجمالي فواتير الآجل',
        'إجمالي التحصيلات',
        'الرصيد المستحق الحالي',
        'المتأخرات',
        'عدد الطلبات',
        'إجمالي الإنفاق',
        'نقاط الولاء',
        'آخر زيارة',
      ],
      filteredRows.map((c) => [
        c.name,
        c.customerType === 'wholesale' ? 'جملة / محل' : 'قطاعي',
        c.phone,
        c.creditEnabled ? 'مفعّل' : 'لا',
        formatAmountNumber(c.summary.creditLimit, tenant.currency_code),
        formatAmountNumber(c.summary.openingBalance, tenant.currency_code),
        formatAmountNumber(c.summary.totalCreditInvoiced, tenant.currency_code),
        formatAmountNumber(c.summary.totalCollected, tenant.currency_code),
        formatAmountNumber(c.summary.currentBalance, tenant.currency_code),
        formatAmountNumber(c.summary.overdueAmount, tenant.currency_code),
        c.ordersCount,
        formatAmountNumber(c.totalSpent, tenant.currency_code),
        c.points,
        c.lastAt ? formatDateTime(c.lastAt) : '--',
      ])
    );
    showToast(`✅ تم تصدير ${filteredRows.length} عميل إلى ملف CSV`, 'forest');
  };

  const targetCustomerPayments = useMemo(() => {
    if (!paymentTargetRow?.customerRecord) return [];
    return customerPayments
      .filter((p) => doesPaymentBelongToCustomer(p, paymentTargetRow.customerRecord!))
      .slice(0, 10);
  }, [paymentTargetRow, customerPayments]);

  if (!inline && !open) return null;

  const content = (
    <>
      <div className="space-y-3.5">
        {/* KPI Summary Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
            <span className="text-[11px] font-bold text-gray-500">إجمالي العملاء</span>
            <p className="text-base font-black text-gray-900 mt-0.5">{kpiStats.totalCustomers}</p>
            <span className="text-[10px] font-bold text-forest">
              منهم {kpiStats.wholesaleCount} جملة / آجل
            </span>
          </div>
          <div className="bg-amber-50 rounded-xl p-2.5 border border-amber-200">
            <span className="text-[11px] font-bold text-amber-900">إجمالي الذمم المستحقة</span>
            <p className="text-base font-black text-amber-950 mt-0.5">
              {fmt(kpiStats.totalReceivables)}
            </p>
            <span className="text-[10px] font-bold text-amber-800">آجل غير محصّل</span>
          </div>
          <div className="bg-rose-50 rounded-xl p-2.5 border border-rose-200">
            <span className="text-[11px] font-bold text-rose-800">مبالغ متأخرة السداد</span>
            <p className="text-base font-black text-rose-700 mt-0.5">{fmt(kpiStats.totalOverdue)}</p>
            <span className="text-[10px] font-bold text-rose-700">تجاوزت تاريخ الاستحقاق</span>
          </div>
          <div className="bg-emerald-50 rounded-xl p-2.5 border border-emerald-200">
            <span className="text-[11px] font-bold text-emerald-800">إجمالي التحصيلات</span>
            <p className="text-base font-black text-emerald-700 mt-0.5">
              {fmt(kpiStats.totalCollected)}
            </p>
            <span className="text-[10px] font-bold text-emerald-700">سندات قبض مسجّلة</span>
          </div>
        </div>

        {/* Search & Filter Controls */}
        <search>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[210px]">
              <label htmlFor="cust-dir-search" className="visually-hidden">
                ابحث باسم العميل أو الجوال أو الرقم الضريبي
              </label>
              <span
                aria-hidden="true"
                className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none"
              >
                🔍
              </span>
              <input
                id="cust-dir-search"
                name="customer_search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                autoCorrect="off"
                spellCheck={false}
                placeholder="ابحث باسم العميل أو رقم الجوال أو الرقم الضريبي..."
                className="w-full h-9 pr-9 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={openCreateCustomerForm}
                className="btn btn-primary btn-sm"
              >
                ➕ عميل جملة / آجل
              </button>
              <button
                type="button"
                onClick={async () => {
                  const url = buildB2bPortalUrl(tenant.slug);
                  try {
                    await navigator.clipboard.writeText(url);
                    showToast(`🔗 تم نسخ رابط بوابة طلبات الجملة: ${url}`, 'forest');
                  } catch {
                    showToast(`🔗 رابط بوابة طلبات الجملة: ${url}`, 'forest');
                  }
                }}
                className="btn btn-soft btn-sm"
                title="نسخ رابط بوابة طلبات عملاء الجملة (أسعار خاصة مخفية عن العامة)"
              >
                🔗 رابط بوابة الجملة
              </button>
              {allMergedRows.some((r) => r.summary.overdueAmount > 0 && r.phone) && (
                <button
                  type="button"
                  disabled={sendingBulkReminders}
                  onClick={async () => {
                    const overdueWithPhone = allMergedRows.filter(
                      (r) => r.summary.overdueAmount > 0 && r.phone
                    );
                    if (overdueWithPhone.length === 0) return;
                    const waCfg = getTenantWhatsAppConfig(tenant);
                    if (waCfg.provider === 'wa_me' || !waCfg.baseUrl) {
                      setFilterMode('overdue');
                      setPage(1);
                      const first = overdueWithPhone[0];
                      const targetCust: Customer = first.customerRecord || {
                        id: first.key,
                        tenant_id: tenant.id,
                        name: first.name,
                        phone: first.phone,
                        loyalty_points: first.points,
                        redeemed_points: 0,
                        total_spent: first.totalSpent,
                        visits_count: first.ordersCount,
                        last_order_at: first.lastAt || null,
                        created_at: first.lastAt || new Date().toISOString(),
                        customer_type: first.customerType,
                        credit_enabled: first.creditEnabled,
                      };
                      await sendWhatsAppMessage({
                        phone: first.phone,
                        text: buildCreditReminderMessage(targetCust, first.summary, tenant),
                        tenant,
                        allowFallbackToWaMe: true,
                      });
                      showToast(
                        `💬 تم فتح تذكير واتساب لـ ${first.name}. لتذكير الكل آلياً، فعّل Evolution API أو WAHA من تبويب أتمتة واتساب.`,
                        'forest'
                      );
                      return;
                    }
                    setSendingBulkReminders(true);
                    let sent = 0;
                    try {
                      for (const row of overdueWithPhone) {
                        const targetCust: Customer = row.customerRecord || {
                          id: row.key,
                          tenant_id: tenant.id,
                          name: row.name,
                          phone: row.phone,
                          loyalty_points: row.points,
                          redeemed_points: 0,
                          total_spent: row.totalSpent,
                          visits_count: row.ordersCount,
                          last_order_at: row.lastAt || null,
                          created_at: row.lastAt || new Date().toISOString(),
                          customer_type: row.customerType,
                          credit_enabled: row.creditEnabled,
                        };
                        const res = await sendWhatsAppMessage({
                          phone: row.phone,
                          text: buildCreditReminderMessage(targetCust, row.summary, tenant),
                          tenant,
                          configOverride: waCfg,
                          allowFallbackToWaMe: false,
                        });
                        if (res.ok) sent++;
                      }
                      showToast(
                        `💬 تم إرسال تذكير السداد الآلي لـ ${sent} من أصل ${overdueWithPhone.length} عميل متأخر`,
                        sent > 0 ? 'forest' : 'amber'
                      );
                    } finally {
                      setSendingBulkReminders(false);
                    }
                  }}
                  className="btn btn-accent btn-sm"
                  title="إرسال تذكير سداد بالواتساب لعملاء الآجل المتأخرين"
                >
                  {sendingBulkReminders ? '⏳ جاري الإرسال...' : '💬 تذكير المتأخرين'}
                </button>
              )}
              <button type="button" onClick={handleExport} className="btn btn-secondary btn-sm">
                ⬇️ تصدير Excel
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {(
              [
                ['all', `الكل (${allMergedRows.length})`],
                ['wholesale_credit', `🏪 جملة / آجل (${kpiStats.wholesaleCount})`],
                ['with_balance', '💰 عليهم رصيد'],
                ['overdue', '⚠️ متأخرين'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                aria-pressed={filterMode === val}
                onClick={() => {
                  setFilterMode(val);
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full text-[11px] font-extrabold border transition-colors ${
                  filterMode === val
                    ? 'bg-forest text-white border-forest'
                    : 'bg-stoneBg text-gray-700 border-gray-200 hover:border-forest'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </search>

        {/* Scrollable Semantic Data Table */}
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={tableCaptionId}
          className="overflow-x-auto border border-gray-200 rounded-2xl"
        >
          <table className="w-full text-right border-collapse text-xs sm:text-sm">
            <caption id={tableCaptionId} className="visually-hidden">
              جدول عملاء الجملة والآجل والولاء وأرصدتهم المستحقة
            </caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-2.5 px-3.5">العميل / الجوال</th>
                <th scope="col" className="py-2.5 px-3">الطلبات والإنفاق</th>
                <th scope="col" className="py-2.5 px-3">الرصيد الآجل المستحق</th>
                <th scope="col" className="py-2.5 px-3.5 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {paged.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-gray-500 font-bold text-xs">
                    لا توجد بيانات عملاء مطابقة للتصفية الحالية
                  </td>
                </tr>
              ) : (
                paged.map((c) => {
                  const tier = getCustomerLoyaltyTier(c.points);
                  const waPhone = normalizePhoneForWhatsApp(c.phone, tenant.currency_code);
                  const hasCreditActivity =
                    c.creditEnabled ||
                    c.summary.currentBalance > 0 ||
                    c.summary.totalCreditInvoiced > 0 ||
                    c.summary.openingBalance > 0;

                  return (
                    <tr key={c.key} className="hover:bg-stoneBg/60">
                      <th scope="row" className="py-2.5 px-3.5 font-normal text-right">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-extrabold text-gray-900">
                            {c.customerType === 'wholesale' ? '🏪' : '👤'} {c.name}
                          </span>
                          {c.customerType === 'wholesale' && (
                            <span className="px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-extrabold">
                              جملة
                            </span>
                          )}
                          {c.creditEnabled && (
                            <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                              📋 آجل
                            </span>
                          )}
                          {countCustomerCustomPrices(c.customerRecord) > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-extrabold">
                              ⭐ {countCustomerCustomPrices(c.customerRecord)} سعر خاص
                            </span>
                          )}
                          {c.customerRecord?.portal_pin && (
                            <span className="px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-extrabold">
                              🔐 PIN
                            </span>
                          )}
                          {c.phone && (
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${tier.badgeClass}`}
                            >
                              {tier.label}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-gray-500 mt-0.5" dir="ltr">
                          {c.phone ? `📱 ${c.phone}` : 'بدون جوال'} •{' '}
                          <span className="text-amber-700 font-extrabold">🏆 {c.points} نقطة</span>
                          {c.customerRecord?.payment_terms_days
                            ? ` • مهلة ${c.customerRecord.payment_terms_days} يوم`
                            : ''}
                        </p>
                      </th>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <p className="font-extrabold text-forest">{fmt(c.totalSpent)}</p>
                        <p className="text-[11px] text-gray-500">
                          {c.ordersCount} طلب{c.lastAt ? ` • ${formatDateTime(c.lastAt)}` : ''}
                        </p>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {hasCreditActivity ? (
                          <div className="space-y-0.5">
                            <p
                              className={`font-black text-sm ${
                                c.summary.currentBalance > 0
                                  ? c.summary.overdueAmount > 0 || c.summary.status === 'over_limit'
                                    ? 'text-rose-700'
                                    : 'text-amber-800'
                                  : 'text-emerald-700'
                              }`}
                            >
                              {c.summary.currentBalance > 0
                                ? fmt(c.summary.currentBalance)
                                : '✓ مسدد (0)'}
                            </p>
                            {c.summary.overdueAmount > 0 && (
                              <span className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-extrabold">
                                ⚠️ متأخر: {fmt(c.summary.overdueAmount)}
                              </span>
                            )}
                            {c.summary.creditLimit > 0 && (
                              <p className="text-[10px] text-gray-500 font-bold">
                                الحد: {fmt(c.summary.creditLimit)}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-gray-400 font-semibold">نقدي / فوري</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3.5 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          {canSellCredit && (c.creditEnabled || c.summary.currentBalance > 0) && (
                            <button
                              type="button"
                              onClick={() => openPaymentModal(c)}
                              className="btn btn-primary btn-sm"
                              aria-label={`تحصيل دفعة من ${c.name}`}
                            >
                              💵 تحصيل
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenStatement(c)}
                            className="btn btn-soft btn-sm"
                            aria-label={`كشف حساب ${c.name}`}
                          >
                            📑 كشف حساب
                          </button>
                          {c.customerRecord && (
                            <button
                              type="button"
                              onClick={() => openPriceListEditor(c.customerRecord!)}
                              className="btn btn-secondary btn-sm"
                              title="تحديد أسعار خاصة متفق عليها لهذا العميل / المحل"
                              aria-label={`أسعار خاصة لـ ${c.name}`}
                            >
                              ⭐ أسعار خاصة
                            </button>
                          )}
                          {c.customerRecord && (c.customerType === 'wholesale' || c.creditEnabled) && (
                            <button
                              type="button"
                              onClick={async () => {
                                const portalUrl = buildB2bPortalUrl(tenant.slug);
                                const text = buildB2bPortalInviteWhatsAppText({
                                  customerName: c.name,
                                  customerPhone: c.phone,
                                  portalPin: c.customerRecord?.portal_pin || undefined,
                                  tenantName: tenant.name_ar,
                                  portalUrl,
                                });
                                if (c.phone) {
                                  const res = await sendWhatsAppMessage({
                                    phone: c.phone,
                                    text,
                                    tenant,
                                    allowFallbackToWaMe: true,
                                  });
                                  if (res.ok && res.via !== 'wa_me') {
                                    showToast(`🔗 تم إرسال دعوة بوابة الجملة لـ ${c.name} عبر واتساب`, 'forest');
                                  } else if (res.error) {
                                    showToast(`ℹ️ ${res.error}`, 'amber');
                                  }
                                } else {
                                  try {
                                    await navigator.clipboard.writeText(portalUrl);
                                    showToast(`🔗 تم نسخ رابط بوابة الجملة: ${portalUrl}`, 'forest');
                                  } catch {
                                    showToast(`🔗 رابط البوابة: ${portalUrl}`, 'forest');
                                  }
                                }
                              }}
                              className="btn btn-soft btn-sm"
                              title="إرسال رابط بوابة طلبات الجملة الخاص بهذا المحل عبر واتساب"
                              aria-label={`دعوة ${c.name} لبوابة الجملة`}
                            >
                              🔗 دعوة للبوابة
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditCustomerForm(c)}
                            className="btn btn-secondary btn-icon-sm"
                            title="تعديل بيانات العميل والآجل"
                            aria-label={`تعديل ${c.name}`}
                          >
                            ✏️
                          </button>
                          {hasCreditActivity ? (
                            <button
                              type="button"
                              onClick={async () => {
                                const targetCustomer: Customer = c.customerRecord || {
                                  id: c.key,
                                  tenant_id: tenant.id,
                                  name: c.name,
                                  phone: c.phone,
                                  loyalty_points: c.points,
                                  redeemed_points: 0,
                                  total_spent: c.totalSpent,
                                  visits_count: c.ordersCount,
                                  last_order_at: c.lastAt || null,
                                  created_at: c.lastAt || new Date().toISOString(),
                                  customer_type: c.customerType,
                                  credit_enabled: c.creditEnabled,
                                };
                                const text = buildCreditReminderMessage(
                                  targetCustomer,
                                  c.summary,
                                  tenant
                                );
                                const res = await sendWhatsAppMessage({
                                  phone: c.phone,
                                  text,
                                  tenant,
                                  allowFallbackToWaMe: true,
                                });
                                if (res.ok && res.via !== 'wa_me') {
                                  showToast(`💬 تم إرسال تذكير السداد لـ ${c.name} آلياً عبر واتساب`, 'forest');
                                } else if (res.error) {
                                  showToast(`ℹ️ ${res.error}`, 'amber');
                                }
                              }}
                              className="btn btn-secondary btn-icon-sm"
                              title="إرسال تذكير السداد وكشف الحساب بالواتساب"
                              aria-label={`إرسال كشف حساب ${c.name} واتساب`}
                            >
                              💬
                            </button>
                          ) : waPhone ? (
                            <a
                              href={`https://wa.me/${waPhone}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secondary btn-icon-sm"
                              title="تواصل واتساب"
                              aria-label={`تواصل واتساب مع ${c.name}`}
                            >
                              💬
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => {
                              onFilterByCustomer(c.phone || c.name);
                              onClose();
                            }}
                            className="btn btn-secondary btn-icon-sm"
                            title="عرض فواتير العميل"
                            aria-label={`فواتير ${c.name}`}
                          >
                            🧾
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                !isSuperAdmin &&
                                !hasSubscriptionFeature(tenant, planMatrix, 'walletPass')
                              ) {
                                openFeatureLockedModal('walletPass');
                                return;
                              }
                              setWalletPreviewCustomer(c);
                            }}
                            className="btn btn-secondary btn-icon-sm"
                            title="بطاقة الولاء"
                            aria-label={`بطاقة ولاء ${c.name}`}
                          >
                            💳
                          </button>
                          {c.customerRecord && (
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomer(c)}
                              className="btn btn-danger btn-icon-sm"
                              title="حذف العميل"
                              aria-label={`حذف ${c.name}`}
                            >
                              🗑️
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          <PaginationBar page={page} totalItems={filteredRows.length} onPageChange={setPage} />
        </div>
      </div>

      {/* Inline Custom B2B Price List Editor */}
      {priceListCustomer && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <div>
              <h2 className="text-base font-extrabold text-gray-900">
                ⭐ قائمة الأسعار الخاصة المتفق عليها — {priceListCustomer.name}
              </h2>
              <p className="text-xs text-gray-500">
                تُطبّق هذه الأسعار تلقائياً بمجرد اختيار العميل في الكاشير أو عروض الأسعار أو خطوط التوزيع (اترك الحقل فارغاً لاستخدام سعر الجملة العام)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => applyBulkDiscountToPriceList(5)}
                className="btn btn-soft btn-sm"
              >
                ⚡ خصم 5% عن الجملة
              </button>
              <button
                type="button"
                onClick={() => applyBulkDiscountToPriceList(10)}
                className="btn btn-soft btn-sm"
              >
                ⚡ خصم 10% عن الجملة
              </button>
              <button
                type="button"
                onClick={() => setDraftCustomPrices({})}
                className="btn btn-ghost btn-sm"
              >
                مسح الكل
              </button>
              <button
                type="button"
                onClick={() => setPriceListCustomer(null)}
                className="btn btn-secondary btn-sm"
              >
                ← إغلاق
              </button>
            </div>
          </div>

          <form onSubmit={handleSavePriceList} className="space-y-3 text-xs">
            <div className="overflow-x-auto border border-gray-200 rounded-xl">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                    <th scope="col" className="py-2.5 px-3">الصنف</th>
                    <th scope="col" className="py-2.5 px-3">سعر القطاعي</th>
                    <th scope="col" className="py-2.5 px-3">سعر الجملة العام</th>
                    <th scope="col" className="py-2.5 px-3">السعر الخاص للعميل ({tenant.currency_symbol})</th>
                    <th scope="col" className="py-2.5 px-3">المقارنة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {products.map((p) => {
                    const wsBase = p.wholesale_price && p.wholesale_price > 0 ? p.wholesale_price : p.price;
                    const rawVal = draftCustomPrices[p.id] ?? '';
                    const numVal = Number(rawVal);
                    const hasCustom = rawVal.trim() !== '' && Number.isFinite(numVal) && numVal > 0;
                    const diff = hasCustom ? roundMoney(numVal - wsBase, dec) : 0;
                    return (
                      <tr key={p.id} className={hasCustom ? 'bg-emerald-50/40' : 'hover:bg-stoneBg/50'}>
                        <th scope="row" className="py-2 px-3 font-extrabold text-gray-900 text-right">
                          {p.emoji} {p.name_ar}
                        </th>
                        <td className="py-2 px-3 text-gray-600 font-bold">{fmt(p.price)}</td>
                        <td className="py-2 px-3 text-forest font-bold">
                          {p.wholesale_price && p.wholesale_price > 0 ? fmt(p.wholesale_price) : '—'}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            dir="ltr"
                            aria-label={`السعر الخاص لصنف ${p.name_ar}`}
                            value={rawVal}
                            onChange={(e) =>
                              setDraftCustomPrices((prev) => ({ ...prev, [p.id]: e.target.value }))
                            }
                            placeholder={String(wsBase)}
                            className="w-32 h-8 px-2.5 bg-white border border-gray-300 rounded-lg font-extrabold text-forest text-center"
                          />
                        </td>
                        <td className="py-2 px-3 font-bold">
                          {hasCustom ? (
                            <span className={diff < 0 ? 'text-emerald-700' : diff > 0 ? 'text-amber-700' : 'text-gray-600'}>
                              ⭐ خاص ({diff < 0 ? `${fmt(diff)}` : diff > 0 ? `+${fmt(diff)}` : 'مساوٍ للجملة'})
                            </span>
                          ) : (
                            <span className="text-gray-400">يستخدم سعر الجملة العام</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center gap-2">
              <button type="submit" disabled={savingPriceList} className="btn btn-primary btn-md flex-1">
                {savingPriceList ? '⏳ جاري الحفظ...' : `✅ حفظ قائمة الأسعار الخاصة لـ ${priceListCustomer.name}`}
              </button>
              <button
                type="button"
                onClick={() => setPriceListCustomer(null)}
                className="btn btn-ghost btn-md"
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Wholesale & Credit Customer Inline Card */}
      {formOpen && (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <h2 className="text-base font-extrabold text-gray-900">
            {editingCustomerId ? '✏️ تعديل بطاقة العميل وحد الآجل' : '➕ إضافة عميل جملة / آجل جديد'}
          </h2>
          <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
            ← إغلاق النموذج
          </button>
        </div>
        <form onSubmit={handleSaveCustomerForm} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="cust-form-name" className="block text-xs font-bold text-gray-700 mb-1">
                اسم العميل أو المحل *
              </label>
              <input
                id="cust-form-name"
                name="name"
                type="text"
                required
                autoComplete="organization"
                value={custName}
                onChange={(e) => setCustName(e.target.value)}
                placeholder="مثال: بقالة الأندلس / محل الذواقة"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>
            <div>
              <label htmlFor="cust-form-phone" className="block text-xs font-bold text-gray-700 mb-1">
                رقم الجوال *
              </label>
              <input
                id="cust-form-phone"
                name="phone"
                type="tel"
                required
                dir="ltr"
                inputMode="tel"
                autoComplete="tel"
                value={custPhone}
                onChange={(e) => setCustPhone(e.target.value)}
                placeholder="05XXXXXXXX"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-mono font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>
          </div>

          <fieldset className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2.5">
            <legend className="text-xs font-extrabold text-gray-800 px-1">
              تصنيف العميل وشروط البيع بالآجل
            </legend>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <label
                className={`flex items-center gap-2 p-2.5 rounded-xl border cursor-pointer font-bold ${
                  custType === 'wholesale'
                    ? 'bg-indigo-50 border-indigo-400 text-indigo-950'
                    : 'bg-white border-gray-200 text-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="customer_type"
                  value="wholesale"
                  checked={custType === 'wholesale'}
                  onChange={() => setCustType('wholesale')}
                  className="accent-forest"
                />
                <span>🏪 محل جملة (أسعار الجملة)</span>
              </label>
              <label
                className={`flex items-center gap-2 p-2.5 rounded-xl border cursor-pointer font-bold ${
                  custType === 'retail'
                    ? 'bg-forest-soft border-forest text-forest'
                    : 'bg-white border-gray-200 text-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="customer_type"
                  value="retail"
                  checked={custType === 'retail'}
                  onChange={() => setCustType('retail')}
                  className="accent-forest"
                />
                <span>🛍️ عميل قطاعي</span>
              </label>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                id="cust-form-credit-enabled"
                name="credit_enabled"
                type="checkbox"
                checked={custCreditEnabled}
                onChange={(e) => setCustCreditEnabled(e.target.checked)}
                className="w-4 h-4 accent-forest rounded"
              />
              <label
                htmlFor="cust-form-credit-enabled"
                className="text-xs font-extrabold text-gray-800 cursor-pointer"
              >
                📋 السماح بالبيع بالآجل (ذمم) لهذا العميل في شاشة الكاشير
              </label>
            </div>

            {custCreditEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div>
                  <label
                    htmlFor="cust-form-credit-limit"
                    className="block text-[11px] font-bold text-gray-700 mb-1"
                  >
                    الحد الائتماني ({tenant.currency_symbol})
                  </label>
                  <input
                    id="cust-form-credit-limit"
                    name="credit_limit"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    inputMode="decimal"
                    aria-describedby="cust-credit-limit-hint"
                    value={custCreditLimit}
                    onChange={(e) => setCustCreditLimit(e.target.value)}
                    className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
                  />
                  <span id="cust-credit-limit-hint" className="text-[10px] text-gray-500">
                    0 = حد مفتوح
                  </span>
                </div>
                <div>
                  <label
                    htmlFor="cust-form-terms"
                    className="block text-[11px] font-bold text-gray-700 mb-1"
                  >
                    مهلة السداد (أيام)
                  </label>
                  <input
                    id="cust-form-terms"
                    name="payment_terms_days"
                    type="number"
                    min="0"
                    max="365"
                    step="1"
                    dir="ltr"
                    inputMode="numeric"
                    value={custTermsDays}
                    onChange={(e) => setCustTermsDays(e.target.value)}
                    className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cust-form-opening"
                    className="block text-[11px] font-bold text-gray-700 mb-1"
                  >
                    رصيد افتتاحي منقول
                  </label>
                  <input
                    id="cust-form-opening"
                    name="opening_balance"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    inputMode="decimal"
                    value={custOpeningBalance}
                    onChange={(e) => setCustOpeningBalance(e.target.value)}
                    className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
                  />
                </div>
              </div>
            )}
          </fieldset>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="cust-form-vat" className="block text-xs font-bold text-gray-700 mb-1">
                الرقم الضريبي للعميل (اختياري)
              </label>
              <input
                id="cust-form-vat"
                name="vat_number"
                type="text"
                dir="ltr"
                autoCorrect="off"
                spellCheck={false}
                value={custVatNumber}
                onChange={(e) => setCustVatNumber(e.target.value)}
                placeholder="3XXXXXXXXXXXXXX"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>
            <div>
              <label htmlFor="cust-form-portal-pin" className="block text-xs font-bold text-gray-700 mb-1">
                🔐 رمز بوابة الجملة (PIN اختياري)
              </label>
              <input
                id="cust-form-portal-pin"
                name="portal_pin"
                type="text"
                dir="ltr"
                inputMode="numeric"
                maxLength={8}
                pattern="\d*"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby="cust-portal-pin-hint"
                value={custPortalPin}
                onChange={(e) => setCustPortalPin(e.target.value.replace(/[^\d٠-٩]/g, '').slice(0, 8))}
                placeholder="مثال: 1234"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
              <span id="cust-portal-pin-hint" className="text-[10px] text-gray-500">
                اتركه فارغاً للدخول بالجوال فقط
              </span>
            </div>
            <div>
              <label htmlFor="cust-form-notes" className="block text-xs font-bold text-gray-700 mb-1">
                ملاحظات التوصيل / الاتفاق
              </label>
              <input
                id="cust-form-notes"
                name="notes"
                type="text"
                value={custNotes}
                onChange={(e) => setCustNotes(e.target.value)}
                placeholder="مثال: سداد كل خميس..."
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button type="submit" disabled={savingCustomer} className="btn btn-primary btn-md flex-1">
              {savingCustomer ? '⏳ جاري الحفظ...' : '💾 حفظ بطاقة العميل'}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="btn btn-ghost btn-md"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
      )}

      {/* Collect Credit Payment Inline Card */}
      {paymentTargetRow && (
      <div className="bg-white rounded-2xl border-2 border-emerald-400/50 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <h2 className="text-base font-extrabold text-gray-900">
            💵 تحصيل دفعة آجل — {paymentTargetRow.name}
          </h2>
          <button type="button" onClick={() => setPaymentTargetRow(null)} className="btn btn-secondary btn-sm">
            ← إغلاق
          </button>
        </div>
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 flex items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-bold text-amber-900">الرصيد المستحق الحالي على العميل:</p>
                <p className="text-lg font-black text-amber-950">
                  {fmt(paymentTargetRow.summary.currentBalance)}
                </p>
              </div>
              {paymentTargetRow.summary.currentBalance > 0 && (
                <button
                  type="button"
                  onClick={() => setPayAmount(String(paymentTargetRow.summary.currentBalance))}
                  className="btn btn-secondary btn-sm shrink-0"
                >
                  ✓ سداد كامل الرصيد
                </button>
              )}
            </div>

            <form onSubmit={handleSavePayment} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="credit-pay-amount"
                    className="block text-xs font-bold text-gray-700 mb-1"
                  >
                    المبلغ المحصّل ({tenant.currency_symbol}) *
                  </label>
                  <input
                    id="credit-pay-amount"
                    name="amount"
                    type="number"
                    required
                    min="0.01"
                    step="any"
                    dir="ltr"
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="w-full h-10 px-3 bg-white border-2 border-forest rounded-xl text-base font-black text-forest focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="credit-pay-date"
                    className="block text-xs font-bold text-gray-700 mb-1"
                  >
                    تاريخ السداد *
                  </label>
                  <input
                    id="credit-pay-date"
                    name="payment_date"
                    type="date"
                    required
                    dir="ltr"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
                  />
                </div>
              </div>

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-bold text-gray-700">طريقة التحصيل *</legend>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  {PAYMENT_METHOD_OPTIONS.map((opt) => (
                    <label
                      key={opt.value}
                      className={`flex items-center gap-2 p-2.5 rounded-xl border cursor-pointer font-bold ${
                        payMethod === opt.value
                          ? 'bg-forest-soft border-forest text-forest'
                          : 'bg-stoneBg border-gray-200 text-gray-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="collection_method"
                        value={opt.value}
                        checked={payMethod === opt.value}
                        onChange={() => setPayMethod(opt.value)}
                        className="accent-forest"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <label
                  htmlFor="credit-pay-note"
                  className="block text-xs font-bold text-gray-700 mb-1"
                >
                  رقم المرجع / ملاحظة السند
                </label>
                <input
                  id="credit-pay-note"
                  name="reference_note"
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="مثال: حوالة الراجحي #4491 أو دفعة نقدية..."
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={savingPayment}
                  className="btn btn-primary btn-md flex-1"
                >
                  {savingPayment ? '⏳ جاري التسجيل...' : '✅ اعتماد سند القبض وتحديث الرصيد'}
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentTargetRow(null)}
                  className="btn btn-ghost btn-md"
                >
                  إغلاق
                </button>
              </div>
            </form>

            {targetCustomerPayments.length > 0 && (
              <div className="pt-2 border-t border-gray-200 space-y-1.5">
                <h3 className="text-xs font-extrabold text-gray-700">
                  آخر التحصيلات المسجّلة لهذا العميل:
                </h3>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {targetCustomerPayments.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 bg-stoneBg rounded-xl px-3 py-2 text-[11px] border border-gray-200"
                    >
                      <div className="min-w-0">
                        <span className="font-black text-emerald-700">{fmt(p.amount)}</span>
                        <span className="text-gray-600 mx-1.5">
                          ({p.method === 'cash' ? 'نقدي' : p.method === 'transfer' ? 'تحويل' : 'شبكة'})
                        </span>
                        <span className="text-gray-500">{p.payment_date}</span>
                        {p.reference_note && (
                          <p className="text-[10px] text-gray-500 truncate">{p.reference_note}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setVoucherData({
                              type: 'receipt',
                              voucherNumber: `RCV-${p.id.slice(0, 8).toUpperCase()}`,
                              date: p.payment_date,
                              partyName: paymentTargetRow.name,
                              partyPhone: paymentTargetRow.phone,
                              partyVat: paymentTargetRow.customerRecord?.vat_number,
                              amount: p.amount,
                              method: p.method,
                              note: p.reference_note,
                              actorName: p.actor_name,
                            })
                          }
                          className="btn btn-soft btn-icon-sm"
                          title="طباعة سند القبض"
                          aria-label={`طباعة سند قبض ${fmt(p.amount)}`}
                        >
                          🖨️
                        </button>
                      {canDeletePayments && (
                        <button
                          type="button"
                          onClick={() =>
                            openConfirm({
                              title: 'حذف سند تحصيل',
                              message: `هل تريد حذف سند التحصيل بمبلغ ${fmt(p.amount)}؟ سيعود المبلغ لرصيد العميل المستحق.`,
                              danger: true,
                              confirmLabel: 'حذف السند',
                              onConfirm: async () => {
                                await deleteCustomerPayment(p.id, tenant.id);
                                showToast('🗑️ تم حذف سند التحصيل', 'amber');
                              },
                            })
                          }
                          className="btn btn-danger btn-icon-sm shrink-0"
                          aria-label={`حذف سند تحصيل ${fmt(p.amount)}`}
                        >
                          🗑️
                        </button>
                      )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
      </div>
      )}

      {/* Printable Account Statement Modal (A4 + 80mm + CSV) */}
      <AccountStatementModal
        open={Boolean(statementDoc)}
        onClose={() => setStatementDoc(null)}
        statement={statementDoc}
      />

      <AccountingVoucherModal
        open={Boolean(voucherData)}
        onClose={() => setVoucherData(null)}
        tenant={tenant}
        branchName={branch?.name}
        voucher={voucherData}
      />

      {walletPreviewCustomer && (
        <CustomerWalletModal
          open={Boolean(walletPreviewCustomer)}
          onClose={() => setWalletPreviewCustomer(null)}
          tenant={tenant}
          initialName={walletPreviewCustomer.name}
          initialPhone={walletPreviewCustomer.phone}
          overridePoints={walletPreviewCustomer.points}
          overrideVisits={walletPreviewCustomer.ordersCount}
          onNotify={(msg) => showToast(msg, 'forest')}
        />
      )}
    </>
  );

  if (inline) {
    return (
      <div className="space-y-4">
        <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-gray-900 flex items-center gap-2">
              <span>🏪</span>
              <span>دليل العملاء والبيع بالجملة وحسابات الآجل</span>
            </h1>
            <p className="text-xs text-gray-500">
              إدارة عملاء المحلات والآجل، حدود الائتمان، تسجيل التحصيلات، وكشوف الحسابات والولاء
            </p>
          </div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-gray-200">{content}</div>
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="🏪 دليل العملاء والبيع بالجملة وحسابات الآجل"
      subtitle="إدارة عملاء المحلات والآجل، حدود الائتمان، تسجيل التحصيلات، وكشوف الحسابات والولاء"
      maxWidthClass="max-w-4xl"
    >
      {content}
    </Modal>
  );
}
