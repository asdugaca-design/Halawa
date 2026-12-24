import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Modal, PaginationBar } from '../../components/ui';
import type { AccountStatementDocument } from '../../contracts/aiTypes';
import { TABLE_PAGINATION_SIZE, type VatMode } from '../../contracts/constants';
import type { Purchase, PurchaseItem, Supplier } from '../../contracts/types';
import { db } from '../../db/dexie';
import { addDaysIso } from '../../services/creditLedger';
import { generateUuidV4 } from '../../services/crypto';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import {
  detectBomCostDrift,
  type BomCostDriftItem,
} from '../../services/financialAnalysis';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import {
  calculateTaxBreakdown,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import {
  AUTO_CREATE_MATERIAL_VALUE,
  evaluatePurchaseItemPriceAlert,
  normalizeArabicCoreTokens,
  normalizeArabicTextForMatch,
  type EnrichedOcrInvoice,
} from '../../services/purchaseOcr';
import {
  buildSupplierPaymentWhatsAppText,
  buildSupplierStatementDocument,
  buildSupplierStatementWhatsAppText,
  computeSupplierBalanceSummary,
  getEffectivePurchaseDueDate,
} from '../../services/supplierLedger';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { SMART_PO_DRAFT_STORAGE_KEY } from '../../services/bakeryIntelligence';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';
import { AccountStatementModal } from '../ai-assistant/AccountStatementModal';
import {
  AccountingVoucherModal,
  type AccountingVoucherData,
} from '../management/AccountingVoucherModal';
import { PurchaseOcrModal } from './PurchaseOcrModal';

const PURCHASE_CATEGORIES = [
  'مواد خام ومكونات',
  'أصناف جاهزة للبيع',
  'تغليف ومستهلكات',
  'معدات وأدوات',
  'أخرى',
];

const STANDARD_PURCHASE_UNITS = [
  'كجم',
  'جم',
  'لتر',
  'مل',
  'كيس',
  'طبق',
  'علبة',
  'عبوة',
  'كرتون',
  'حبة',
  'حزمة',
  'شوال',
  'صينية',
  'درزن',
  'جالون',
];

interface DraftPurchaseItem extends PurchaseItem {
  _rowKey: string;
  qty_input?: string;
  unit_cost_input?: string;
  auto_create_material?: boolean;
}

export function PurchasesPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);

  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const products = useCatalogStore((s) => s.products);
  const productRecipes = useCatalogStore((s) => s.productRecipes);
  const refreshBoxes = useCatalogStore((s) => s.refreshBoxes);
  const updateProductPriceOrCost = useCatalogStore((s) => s.updateProductPriceOrCost);
  const catalogLoadedKey = useCatalogStore((s) => s.loadedKey);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);

  const suppliers = useFinanceStore((s) => s.suppliers);
  const purchases = useFinanceStore((s) => s.purchases);
  const loadFinance = useFinanceStore((s) => s.loadFinance);
  const saveSupplier = useFinanceStore((s) => s.saveSupplier);
  const deleteSupplier = useFinanceStore((s) => s.deleteSupplier);
  const savePurchase = useFinanceStore((s) => s.savePurchase);
  const addPurchasePayment = useFinanceStore((s) => s.addPurchasePayment);
  const recordSupplierBulkPayment = useFinanceStore((s) => s.recordSupplierBulkPayment);
  const deletePurchasePayment = useFinanceStore((s) => s.deletePurchasePayment);
  const deletePurchase = useFinanceStore((s) => s.deletePurchase);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);
  const [searchParams, setSearchParams] = useSearchParams();

  const todayIso = toLocalDateIso();

  const [tab, setTab] = useState<'invoices' | 'suppliers' | 'new-purchase'>('invoices');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [supplierIdFilter, setSupplierIdFilter] = useState<string | null>(null);
  const [catFilter, setCatFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [savingPurchase, setSavingPurchase] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);

  // OCR Modal & Cost Drift
  const [ocrModalOpen, setOcrModalOpen] = useState(false);
  const [costDriftItems, setCostDriftItems] = useState<BomCostDriftItem[]>([]);
  const [applyingDrift, setApplyingDrift] = useState(false);
  const [pDate, setPDate] = useState(todayIso);
  const [pDueDate, setPDueDate] = useState('');
  const [pSupplierId, setPSupplierId] = useState('');
  const [pCategory, setPCategory] = useState(PURCHASE_CATEGORIES[0]);
  const [pVatMode, setPVatMode] = useState<VatMode>('exclusive');
  const [pVatRate, setPVatRate] = useState('15');
  const [pPaidAmt, setPPaidAmt] = useState('');
  const [pPayMethod, setPPayMethod] = useState<'cash' | 'transfer' | 'card'>('transfer');
  const [pNotes, setPNotes] = useState('');
  const [pItems, setPItems] = useState<DraftPurchaseItem[]>([]);

  // Supplier Modal
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [editingSup, setEditingSup] = useState<Supplier | null>(null);
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supVat, setSupVat] = useState('');
  const [supOpeningBalance, setSupOpeningBalance] = useState('0');
  const [supTermsDays, setSupTermsDays] = useState('0');
  const [supCreditLimit, setSupCreditLimit] = useState('0');
  const [supNotes, setSupNotes] = useState('');
  const [savingSup, setSavingSup] = useState(false);

  // Supplier Account Statement & Bulk FIFO Payment Voucher Modals
  const [statementDoc, setStatementDoc] = useState<AccountStatementDocument | null>(null);
  const [voucherData, setVoucherData] = useState<AccountingVoucherData | null>(null);
  const [bulkPaySupplier, setBulkPaySupplier] = useState<Supplier | null>(null);
  const [bulkPayAmount, setBulkPayAmount] = useState('');
  const [bulkPayMethod, setBulkPayMethod] = useState<'cash' | 'transfer' | 'card'>('transfer');
  const [bulkPayDate, setBulkPayDate] = useState(todayIso);
  const [bulkPayNote, setBulkPayNote] = useState('');
  const [savingBulkPay, setSavingBulkPay] = useState(false);

  // Settle Payment & Detail Preview Modals
  const [payingPurchase, setPayingPurchase] = useState<Purchase | null>(null);
  const [installmentAmt, setInstallmentAmt] = useState('');
  const [installmentMethod, setInstallmentMethod] = useState<'cash' | 'transfer' | 'card'>('transfer');
  const [installmentNote, setInstallmentNote] = useState('');
  const [previewPurchase, setPreviewPurchase] = useState<Purchase | null>(null);

  useEffect(() => {
    setPage(1);
    setSupplierIdFilter(null);
    setStatusFilter('ALL');
    setCatFilter('ALL');
    setSearchInput('');
    setDebouncedQuery('');
    setTab('invoices');
    setOcrModalOpen(false);
    setSupModalOpen(false);
    setEditingSup(null);
    setPayingPurchase(null);
    setPreviewPurchase(null);
    if (!activeTenant) return;
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    void loadFinance(activeTenant.id, activeBranch?.id ?? null);
  }, [activeTenant?.id, activeBranch?.id, loadCatalog, loadFinance]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const qStatus = searchParams.get('status');
    if (
      qStatus === 'unpaid' ||
      qStatus === 'partial' ||
      qStatus === 'paid' ||
      qStatus === 'due'
    ) {
      setTab('invoices');
      setStatusFilter(qStatus);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const hasBomFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'inventoryBom');
  const hasAiFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'aiAssistant');
  const canManageCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');
  const expectedCatalogKey = activeTenant
    ? `${activeTenant.id}:${activeBranch?.id ?? 'all'}`
    : null;

  useEffect(() => {
    const autofill = searchParams.get('autofill');
    if ((autofill !== 'low-stock' && autofill !== 'smart-po') || !activeTenant) return;
    if (!hasBomFeature) {
      setSearchParams({}, { replace: true });
      return;
    }
    if (catalogLoadedKey !== expectedCatalogKey) return;
    const curInfo = getCurrencyInfo(activeTenant.currency_code);
    const curDec = curInfo.decimals;

    if (autofill === 'smart-po') {
      try {
        const rawDraft = sessionStorage.getItem(SMART_PO_DRAFT_STORAGE_KEY);
        if (rawDraft) {
          sessionStorage.removeItem(SMART_PO_DRAFT_STORAGE_KEY);
          const parsed = JSON.parse(rawDraft) as {
            targetDateIso?: string;
            supplierId?: string;
            items?: Array<{
              materialId: string;
              name: string;
              unit: string;
              qty: number;
              unit_cost: number;
            }>;
          };
          const draftItems: DraftPurchaseItem[] = (parsed.items || [])
            .filter((i) => Number(i.qty) > 0)
            .map((i) => {
              const q = roundMoney(Math.max(0.001, Number(i.qty) || 1), 3);
              const c = roundMoney(Math.max(0, Number(i.unit_cost) || 0), 3);
              return {
                _rowKey: generateUuidV4(),
                name: i.name,
                unit: i.unit || 'كجم',
                qty: q,
                qty_input: String(q),
                unit_cost: c,
                unit_cost_input: String(c),
                line_total: roundMoney(q * c, curDec),
                linked_material_id: i.materialId || null,
                linked_product_id: null,
                update_product_cost: false,
              };
            });
          if (draftItems.length > 0) {
            setPDate(todayIso);
            setPSupplierId(parsed.supplierId || suppliers[0]?.id || '');
            setPCategory(PURCHASE_CATEGORIES[0]);
            setPVatMode(activeTenant.vat_mode === 'none' ? 'none' : 'exclusive');
            setPVatRate(String(activeTenant.vat_rate ?? curInfo.defaultVat ?? 15));
            setPPaidAmt('');
            setPPayMethod('transfer');
            setPNotes(
              `طلب توريد خامات تلقائي لتغطية حجوزات وإنتاج ${parsed.targetDateIso || todayIso}`
            );
            setPItems(draftItems);
            setTab('new-purchase');
            setSearchParams({}, { replace: true });
            return;
          }
        }
      } catch {
        // Fallback cleanly to clearing param
      }
      setSearchParams({}, { replace: true });
      return;
    }

    if (rawMaterials.length === 0) {
      setSearchParams({}, { replace: true });
      return;
    }
    const lowMats = rawMaterials.filter((m) => Number(m.current_stock) <= Number(m.min_threshold));
    const itemsToFill: DraftPurchaseItem[] = (lowMats.length > 0 ? lowMats : rawMaterials.slice(0, 1)).map(
      (m) => {
        const restockQty = Math.max(1, roundMoney(m.min_threshold * 2 - m.current_stock, 3));
        const uCost = Math.max(0, Number(m.unit_cost) || 0);
        return {
          _rowKey: generateUuidV4(),
          name: m.name,
          unit: m.unit,
          qty: restockQty,
          qty_input: String(restockQty),
          unit_cost: uCost,
          unit_cost_input: String(uCost),
          line_total: roundMoney(restockQty * uCost, curDec),
          linked_material_id: m.id,
          linked_product_id: null,
          update_product_cost: false,
        };
      }
    );
    setPDate(todayIso);
    setPSupplierId(suppliers[0]?.id || '');
    setPCategory(PURCHASE_CATEGORIES[0]);
    setPVatMode(activeTenant.vat_mode === 'none' ? 'none' : 'exclusive');
    setPVatRate(String(activeTenant.vat_rate ?? curInfo.defaultVat ?? 15));
    setPPaidAmt('');
    setPPayMethod('transfer');
    setPNotes('توريد نواقص المواد الخام تلقائياً');
    setPItems(itemsToFill);
    setTab('new-purchase');
    setSearchParams({}, { replace: true });
  }, [
    searchParams,
    rawMaterials,
    suppliers,
    activeTenant,
    todayIso,
    setSearchParams,
    hasBomFeature,
    catalogLoadedKey,
    expectedCatalogKey,
  ]);

  const filteredPurchases = useMemo(() => {
    return purchases.filter((p) => {
      if (supplierIdFilter && p.supplier_id !== supplierIdFilter) return false;
      if (statusFilter === 'due') {
        if ((Number(p.remaining_amount) || 0) <= 0) return false;
      } else if (statusFilter !== 'ALL' && p.payment_status !== statusFilter) {
        return false;
      }
      if (catFilter !== 'ALL' && p.category !== catFilter) return false;
      if (!debouncedQuery) return true;
      return `${p.reference_number} ${p.supplier_name} ${p.notes}`
        .toLowerCase()
        .includes(debouncedQuery);
    });
  }, [purchases, supplierIdFilter, statusFilter, catFilter, debouncedQuery]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;
  const minCurrencyStep = dec === 0 ? 1 : Number((1 / Math.pow(10, dec)).toFixed(dec));

  const kpis = useMemo(() => {
    let total = 0;
    let vat = 0;
    let paid = 0;
    let rem = 0;
    let dueCount = 0;
    for (const p of purchases) {
      total = roundMoney(total + p.total, dec);
      vat = roundMoney(vat + p.vat_amount, dec);
      paid = roundMoney(paid + p.paid_amount, dec);
      rem = roundMoney(rem + p.remaining_amount, dec);
      if (p.remaining_amount > 0) dueCount += 1;
    }
    const openingTotal = roundMoney(
      suppliers.reduce((acc, s) => acc + Math.max(0, Number(s.opening_balance) || 0), 0),
      dec
    );
    return { total, vat, paid, rem: roundMoney(rem + openingTotal, dec), dueCount };
  }, [purchases, suppliers, dec]);

  if (!activeTenant || !activeBranch || (!activeStaff && !isSuperAdmin)) return null;

  const actorStaffName = activeStaff?.name || 'مالك النظام';
  const currInfo = getCurrencyInfo(activeTenant.currency_code);
  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const handleOpenOcrModal = () => {
    if (!hasAiFeature) {
      openFeatureLockedModal('aiAssistant');
      return;
    }
    setOcrModalOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleApplyOcrInvoice = async (
    ocr: EnrichedOcrInvoice,
    options?: { autoCreateSupplier: boolean; autoCreateMaterials?: boolean }
  ) => {
    let resolvedSupplierId = ocr.matched_supplier_id || '';
    let supplierAutoCreated = false;
    const enableAutoMaterials = hasBomFeature && options?.autoCreateMaterials !== false;

    if (!resolvedSupplierId && options?.autoCreateSupplier && ocr.supplier_name.trim()) {
      try {
        const createdSup = await saveSupplier({
          tenantId: activeTenant.id,
          name: ocr.supplier_name.trim(),
          phone: ocr.supplier_phone || '',
          vat_number: ocr.supplier_vat_number || '',
          notes: 'أُضيف تلقائياً عبر تصوير فاتورة المشتريات',
        });
        resolvedSupplierId = createdSup.id;
        supplierAutoCreated = true;
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'تعذر إضافة المورد الجديد تلقائياً — يمكنك إضافته يدوياً',
          'amber'
        );
      }
    }

    setPDate(ocr.purchase_date || todayIso);
    setPSupplierId(resolvedSupplierId);
    setPCategory(PURCHASE_CATEGORIES[0]);
    setPVatMode(ocr.vat_mode);
    setPVatRate(String(ocr.vat_mode === 'none' ? 0 : ocr.vat_rate || currInfo.defaultVat || 15));
    setPPaidAmt('');
    setPPayMethod('transfer');
    const noteParts = [
      ocr.invoice_number ? `فاتورة مورد #${ocr.invoice_number}` : '',
      !resolvedSupplierId && ocr.supplier_name ? `المورد: ${ocr.supplier_name}` : '',
      ocr.notes || '',
    ].filter(Boolean);
    setPNotes(noteParts.join(' • ') || 'مستخرجة عبر تصوير الفاتورة بالكاميرا');
    setPItems(
      ocr.items.map((it) => {
        const matchedMatId = hasBomFeature ? it.matched_material_id : null;
        return {
          _rowKey: generateUuidV4(),
          name: it.name,
          unit: it.unit || 'حبة',
          qty: it.qty,
          qty_input: String(it.qty),
          unit_cost: it.unit_cost,
          unit_cost_input: String(it.unit_cost),
          line_total: roundMoney(it.qty * it.unit_cost, dec),
          linked_material_id: matchedMatId,
          linked_product_id: null,
          update_product_cost: false,
          auto_create_material: Boolean(!matchedMatId && enableAutoMaterials),
        };
      })
    );
    const ocrSup = suppliers.find((s) => s.id === resolvedSupplierId);
    setPDueDate(
      ocrSup && (ocrSup.payment_terms_days || 0) > 0
        ? addDaysIso(ocr.purchase_date || todayIso, ocrSup.payment_terms_days || 0)
        : ''
    );
    setTab('new-purchase');
    const queuedNewCount = enableAutoMaterials ? ocr.unmatchedItemNames.length : 0;
    const newItemsSummary =
      queuedNewCount > 0
        ? ` (+${queuedNewCount} صنف جديد سيُضاف تلقائياً للمخزون: ${ocr.unmatchedItemNames.join('، ')})`
        : '';
    showToast(
      supplierAutoCreated
        ? `🤝 تمت إضافة المورد «${ocr.supplier_name}» وتعبئة ${ocr.items.length} بند${newItemsSummary}`
        : `✨ تم تعبئة ${ocr.items.length} بند من الفاتورة${newItemsSummary} — راجعها واضغط اعتماد`,
      'forest'
    );
  };

  const toFriendlyPurchaseUnitAndCost = (unit: string, unitCost: number) => {
    const clean = (unit || '').trim().toLowerCase();
    const safeCost = Math.max(0, Number(unitCost) || 0);
    if (clean === 'جم' || clean === 'جرام' || clean === 'غرام' || clean === 'g') {
      return { unit: 'كجم', cost: roundMoney(safeCost * 1000, dec) };
    }
    if (clean === 'مل' || clean === 'ملل' || clean === 'ml') {
      return { unit: 'لتر', cost: roundMoney(safeCost * 1000, dec) };
    }
    return { unit: unit || 'كجم', cost: roundMoney(safeCost, dec) };
  };

  const openNewPurchaseModal = () => {
    const firstSup = suppliers[0] || null;
    const firstMat = hasBomFeature ? rawMaterials[0] : undefined;
    const friendly = firstMat
      ? toFriendlyPurchaseUnitAndCost(firstMat.unit, firstMat.unit_cost)
      : { unit: 'كجم', cost: 0 };
    setPDate(todayIso);
    setPSupplierId(firstSup?.id || '');
    setPDueDate(
      firstSup && (firstSup.payment_terms_days || 0) > 0
        ? addDaysIso(todayIso, firstSup.payment_terms_days || 0)
        : ''
    );
    setPCategory(PURCHASE_CATEGORIES[0]);
    setPVatMode(activeTenant.vat_mode === 'none' ? 'none' : 'exclusive');
    setPVatRate(String(activeTenant.vat_rate ?? currInfo.defaultVat ?? 15));
    setPPaidAmt('');
    setPPayMethod('transfer');
    setPNotes('');
    setPItems([
      {
        _rowKey: generateUuidV4(),
        name: firstMat?.name || '',
        unit: friendly.unit,
        qty: 1,
        qty_input: '1',
        unit_cost: friendly.cost,
        unit_cost_input: friendly.cost > 0 ? String(friendly.cost) : '',
        line_total: friendly.cost,
        linked_material_id: firstMat?.id || null,
        linked_product_id: null,
        update_product_cost: false,
      },
    ]);
    setTab('new-purchase');
  };

  const safeDraftVatRate =
    pVatMode === 'none'
      ? 0
      : Math.max(0, Math.min(30, Number.isFinite(Number(pVatRate)) ? Number(pVatRate) : 0));
  const draftItemsSum = roundMoney(
    pItems.reduce(
      (s, it) =>
        s +
        roundMoney(
          roundMoney(Math.max(0, Number(it.qty) || 0), 3) *
            roundMoney(Math.max(0, Number(it.unit_cost) || 0), 3),
          dec
        ),
      0
    ),
    dec
  );
  const draftTax = calculateTaxBreakdown(draftItemsSum, pVatMode, safeDraftVatRate, dec);

  const handleSavePurchase = async (e: FormEvent) => {
    e.preventDefault();
    if (savingPurchase) return;
    if (pItems.length === 0) {
      showToast('⚠️ أضف بنداً واحداً على الأقل قبل اعتماد فاتورة المشتريات.', 'amber');
      return;
    }

    const sanitizedItems: Array<PurchaseItem & { auto_create_material?: boolean }> = [];
    for (const it of pItems) {
      const q = Number(it.qty_input ?? it.qty);
      const c = Number(it.unit_cost_input ?? it.unit_cost);
      if (!it.name.trim()) {
        showToast('⚠️ أدخل اسم جميع بنود الفاتورة.', 'amber');
        return;
      }
      if (!Number.isFinite(q) || q <= 0 || q > 1_000_000) {
        showToast(`⚠️ كمية البند «${it.name}» غير صحيحة.`, 'amber');
        return;
      }
      if (!Number.isFinite(c) || c < 0 || c > 10_000_000) {
        showToast(`⚠️ سعر وحدة البند «${it.name}» غير صحيح.`, 'amber');
        return;
      }
      const cleanQty = roundMoney(q, 3);
      const cleanUnitCost = roundMoney(c, 3);
      const linkedMatId = hasBomFeature ? it.linked_material_id : null;
      sanitizedItems.push({
        name: it.name.trim(),
        unit: it.unit || 'وحدة',
        qty: cleanQty,
        unit_cost: cleanUnitCost,
        line_total: roundMoney(cleanQty * cleanUnitCost, dec),
        linked_material_id: linkedMatId,
        linked_product_id: canManageCatalog ? it.linked_product_id : null,
        update_product_cost: Boolean(canManageCatalog && it.linked_product_id && it.update_product_cost),
        auto_create_material: Boolean(hasBomFeature && !linkedMatId && it.auto_create_material),
      });
    }

    const sanitizedSum = roundMoney(
      sanitizedItems.reduce((s, it) => s + it.line_total, 0),
      dec
    );
    const sanitizedTax = calculateTaxBreakdown(sanitizedSum, pVatMode, safeDraftVatRate, dec);
    if (
      !Number.isFinite(sanitizedSum) ||
      !Number.isFinite(sanitizedTax.grandTotal) ||
      sanitizedSum > 999_999_999 ||
      sanitizedTax.grandTotal > 999_999_999
    ) {
      showToast('⚠️ إجمالي الفاتورة يتجاوز الحد الأقصى المسموح به (999,999,999).', 'amber');
      return;
    }
    const trimmedPaid = pPaidAmt.trim();
    const initialPaid = trimmedPaid === '' ? sanitizedTax.grandTotal : Number(trimmedPaid);
    if (!Number.isFinite(initialPaid) || initialPaid < 0) {
      showToast('⚠️ أدخل مبلغاً مدفوعاً صحيحاً (أو اتركه فارغاً للسداد الكامل).', 'amber');
      return;
    }

    setSavingPurchase(true);
    try {
      const sup = suppliers.find((s) => s.id === pSupplierId) || null;
      const existingMatKeys = new Set(
        rawMaterials.map(
          (m) => normalizeArabicCoreTokens(m.name).join(' ') || normalizeArabicTextForMatch(m.name)
        )
      );
      const expectedAutoCreatedNames: string[] = [];
      const seenNewKeys = new Set<string>();
      for (const si of sanitizedItems) {
        if (si.auto_create_material && !si.linked_material_id && si.name.trim()) {
          const k =
            normalizeArabicCoreTokens(si.name).join(' ') || normalizeArabicTextForMatch(si.name);
          if (k && !existingMatKeys.has(k) && !seenNewKeys.has(k)) {
            seenNewKeys.add(k);
            expectedAutoCreatedNames.push(si.name.trim());
          }
        }
      }

      const pur = await savePurchase({
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        purchaseDate: pDate,
        dueDate: pDueDate || null,
        supplierId: sup?.id || null,
        supplierName: sup?.name || 'مورد نقدي',
        category: pCategory,
        vatMode: pVatMode,
        vatRate: safeDraftVatRate,
        items: sanitizedItems,
        initialPaidAmount: initialPaid,
        paymentMethod: pPayMethod,
        notes: pNotes,
        actorName: actorStaffName,
        decimals: dec,
      });
      setTab('invoices');
      showToast(
        expectedAutoCreatedNames.length > 0
          ? `🛒 تم اعتماد الفاتورة ${pur.reference_number} وإضافة ${expectedAutoCreatedNames.length} صنف جديد للمخزون تلقائياً (${expectedAutoCreatedNames.join('، ')})`
          : `🛒 تم اعتماد فاتورة المشتريات ${pur.reference_number}`,
        'forest'
      );

      // Detect BOM cost drift on products using any updated raw material from this purchase
      const affectedMaterialIds = pur.items
        .map((it) => it.linked_material_id)
        .filter((id): id is string => Boolean(id));
      await refreshBoxes(activeTenant.id);
      if (affectedMaterialIds.length > 0 && productRecipes.length > 0) {
        const freshMats = await db.raw_materials
          .where('tenant_id')
          .equals(activeTenant.id)
          .toArray();
        const drifts = detectBomCostDrift({
          products,
          productRecipes,
          rawMaterials: freshMats,
          onlyMaterialIds: affectedMaterialIds,
          decimals: dec,
        });
        if (drifts.length > 0) {
          setCostDriftItems(drifts);
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اعتماد فاتورة المشتريات', 'rose');
    } finally {
      setSavingPurchase(false);
    }
  };

  const openSupModal = (sup: Supplier | null = null) => {
    setEditingSup(sup);
    if (sup) {
      setSupName(sup.name);
      setSupPhone(sup.phone);
      setSupVat(sup.vat_number);
      setSupOpeningBalance(String(sup.opening_balance ?? 0));
      setSupTermsDays(String(sup.payment_terms_days ?? 0));
      setSupCreditLimit(String(sup.credit_limit ?? 0));
      setSupNotes(sup.notes);
    } else {
      setSupName('');
      setSupPhone('');
      setSupVat('');
      setSupOpeningBalance('0');
      setSupTermsDays('0');
      setSupCreditLimit('0');
      setSupNotes('');
    }
    setSupModalOpen(true);
  };

  const handleSaveSup = async (e: FormEvent) => {
    e.preventDefault();
    if (savingSup || !supName.trim()) return;
    setSavingSup(true);
    try {
      await saveSupplier({
        id: editingSup?.id,
        tenantId: activeTenant.id,
        name: supName,
        phone: supPhone,
        vat_number: supVat,
        opening_balance: Number(supOpeningBalance) || 0,
        payment_terms_days: Number(supTermsDays) || 0,
        credit_limit: Number(supCreditLimit) || 0,
        notes: supNotes,
      });
      setSupModalOpen(false);
      showToast('✅ تم حفظ بيانات المورد', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ بيانات المورد', 'rose');
    } finally {
      setSavingSup(false);
    }
  };

  const pagedPurchases = filteredPurchases.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            🛒 إدارة المشتريات والموردين والذمم الآجلة
          </h1>
          <p className="text-xs text-gray-500">
            تسجيل فواتير التوريد وتغذية مخزون المواد الخام آلياً ومتابعة ضريبة المدخلات (Input VAT)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (filteredPurchases.length === 0) return;
              exportCsvFile(
                `المشتريات-${todayIso}.csv`,
                ['رقم الفاتورة', 'التاريخ', 'المورد', 'التصنيف', 'قبل الضريبة', 'الضريبة', 'الإجمالي', 'المدفوع', 'المتبقي'],
                filteredPurchases.map((p) => [
                  p.reference_number,
                  p.purchase_date,
                  p.supplier_name,
                  p.category,
                  formatAmountNumber(p.subtotal, activeTenant.currency_code),
                  formatAmountNumber(p.vat_amount, activeTenant.currency_code),
                  formatAmountNumber(p.total, activeTenant.currency_code),
                  formatAmountNumber(p.paid_amount, activeTenant.currency_code),
                  formatAmountNumber(p.remaining_amount, activeTenant.currency_code),
                ])
              );
              showToast(`✅ تم تصدير ${filteredPurchases.length} فاتورة مشتريات`, 'forest');
            }}
            className="btn btn-secondary btn-md"
          >
            ⬇️ تصدير إكسل
          </button>
          <button type="button" onClick={() => openSupModal(null)} className="btn btn-secondary btn-md">
            🤝 + مورد جديد
          </button>
          <button
            type="button"
            onClick={handleOpenOcrModal}
            className={`btn btn-md ${hasAiFeature ? 'btn-accent' : 'btn-secondary'}`}
            title={
              hasAiFeature
                ? 'صوّر فاتورة المشتريات لاستخراج البنود تلقائياً بالذكاء الاصطناعي'
                : 'ماسح الفواتير الذكي متاح في باقة المؤسسات (Enterprise)'
            }
          >
            {hasAiFeature ? '📷 تصوير فاتورة مشتريات' : '🔒 تصوير فاتورة بالذكاء الاصطناعي'}
          </button>
          <button type="button" onClick={openNewPurchaseModal} className="btn btn-primary btn-md">
            ➕ فاتورة مشتريات جديدة
          </button>
        </div>
      </div>

      {/* AI Vision Purchase Invoice Scanner (Inline Full-Width Workspace) */}
      <PurchaseOcrModal
        open={ocrModalOpen}
        onClose={() => setOcrModalOpen(false)}
        tenant={activeTenant}
        rawMaterials={rawMaterials}
        suppliers={suppliers}
        purchases={purchases}
        hasBomFeature={hasBomFeature}
        inline
        onApplyInvoice={handleApplyOcrInvoice}
      />

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">إجمالي المشتريات</span>
          <p className="text-xl font-extrabold text-gray-900 mt-1">{fmt(kpis.total)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">من {purchases.length} فاتورة</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">ضريبة المشتريات القابلة للخصم</span>
          <p className="text-xl font-extrabold text-blue-700 mt-1">{fmt(kpis.vat)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">تُخصم من ضريبة المخرجات بالإقرار</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">المدفوع للموردين</span>
          <p className="text-xl font-extrabold text-emerald-700 mt-1">{fmt(kpis.paid)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">المبالغ المسددة فعلياً</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">الذمم الآجلة المتبقية</span>
          <p className="text-xl font-extrabold text-amber-700 mt-1">{fmt(kpis.rem)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">{kpis.dueCount} فواتير مستحقة</p>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="segmented-group overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setTab('invoices')}
          className={`segmented-item ${tab === 'invoices' ? 'is-active' : ''}`}
        >
          🧾 سجل فواتير المشتريات
        </button>
        <button
          type="button"
          onClick={() => setTab('suppliers')}
          className={`segmented-item ${tab === 'suppliers' ? 'is-active' : ''}`}
        >
          🤝 الموردون والذمم الآجلة ({suppliers.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (pItems.length === 0) {
              openNewPurchaseModal();
            } else {
              setTab('new-purchase');
            }
          }}
          className={`segmented-item ${tab === 'new-purchase' ? 'is-active' : ''}`}
        >
          🛒 فاتورة مشتريات جديدة
        </button>
      </div>

      {/* TAB 1: Purchases Table */}
      {tab === 'invoices' && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <span className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none">
                🔍
              </span>
              <input
                id="pur-search-inp"
                name="purchase_search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ابحث برقم الفاتورة أو المورد..."
                className="w-full h-9 pr-9 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {supplierIdFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setSupplierIdFilter(null);
                    setPage(1);
                  }}
                  className="btn btn-soft btn-sm"
                >
                  🤝 المورد: {suppliers.find((s) => s.id === supplierIdFilter)?.name || 'محدد'} ✕
                </button>
              )}
              <select name="purchases_page_select_1"
                aria-label="تصفية المشتريات حسب حالة السداد"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">كل حالات السداد</option>
                <option value="due">⚠️ كل المستحق (آجل + جزئي)</option>
                <option value="paid">✓ مدفوع</option>
                <option value="partial">⏳ جزئي</option>
                <option value="unpaid">📌 آجل</option>
              </select>
              <select name="purchases_page_select_2"
                aria-label="تصفية المشتريات حسب التصنيف"
                value={catFilter}
                onChange={(e) => {
                  setCatFilter(e.target.value);
                  setPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">كل التصنيفات</option>
                {PURCHASE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">رقم الفاتورة</th>
                  <th className="py-3 px-3">التاريخ</th>
                  <th className="py-3 px-3">المورد</th>
                  <th className="py-3 px-3">التصنيف</th>
                  <th className="py-3 px-3">الإجمالي</th>
                  <th className="py-3 px-3">المدفوع</th>
                  <th className="py-3 px-3">المتبقي</th>
                  <th className="py-3 px-3 text-center">الحالة</th>
                  <th className="py-3 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {pagedPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-gray-600 font-bold">
                      لا توجد فواتير مشتريات مطابقة
                    </td>
                  </tr>
                ) : (
                  pagedPurchases.map((pur) => {
                    const linkedSup = pur.supplier_id
                      ? suppliers.find((s) => s.id === pur.supplier_id)
                      : null;
                    const effDue = getEffectivePurchaseDueDate(pur, linkedSup);
                    const isOverdue = Boolean(
                      effDue && effDue < todayIso && (Number(pur.remaining_amount) || 0) > 0
                    );
                    return (
                    <tr key={pur.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 font-mono font-extrabold text-forest whitespace-nowrap">
                        {pur.reference_number}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs text-gray-600 whitespace-nowrap">
                        <div>{pur.purchase_date}</div>
                        {effDue && (
                          <div className={`text-[10px] font-sans font-bold ${isOverdue ? 'text-rose-700' : 'text-gray-500'}`}>
                            {isOverdue ? `⚠️ متأخرة (${effDue})` : `استحقاق: ${effDue}`}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-bold text-gray-900">{pur.supplier_name}</td>
                      <td className="py-3 px-3 text-xs text-gray-500">{pur.category}</td>
                      <td className="py-3 px-3 font-extrabold text-gray-900 whitespace-nowrap">
                        {fmt(pur.total)}
                      </td>
                      <td className="py-3 px-3 font-bold text-emerald-700 whitespace-nowrap">
                        {fmt(pur.paid_amount)}
                      </td>
                      <td className="py-3 px-3 font-bold text-amber-700 whitespace-nowrap">
                        {fmt(pur.remaining_amount)}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            pur.payment_status === 'paid'
                              ? 'bg-emerald-50 text-emerald-700'
                              : pur.payment_status === 'partial'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {pur.payment_status === 'paid'
                            ? '✓ مدفوع'
                            : pur.payment_status === 'partial'
                            ? '⏳ جزئي'
                            : '📌 آجل'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => setPreviewPurchase(pur)}
                            className="btn btn-soft btn-sm"
                          >
                            عرض
                          </button>
                          {pur.remaining_amount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setPayingPurchase(pur);
                                setInstallmentAmt(String(pur.remaining_amount));
                                setInstallmentNote('');
                              }}
                              className="btn btn-accent btn-sm"
                            >
                              💵 سداد
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف فاتورة المشتريات',
                                message: `هل تريد حذف الفاتورة ${pur.reference_number}؟ سيتم عكس كميات المواد الخام المرتبطة بالمخزون تلقائياً.`,
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    await deletePurchase(pur.id, activeTenant.id, actorStaffName);
                                    showToast('🗑️ تم حذف الفاتورة وعكس أثرها المخزني', 'amber');
                                  } catch (err) {
                                    showToast(
                                      err instanceof Error ? err.message : 'تعذر حذف فاتورة المشتريات',
                                      'rose'
                                    );
                                  }
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar page={page} totalItems={filteredPurchases.length} onPageChange={setPage} />
        </div>
      )}

      {/* TAB 2: Suppliers Directory */}
      {tab === 'suppliers' && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">اسم المورد</th>
                  <th className="py-3 px-3">الجوال / الضريبي / المهلة</th>
                  <th className="py-3 px-3 text-center">الفواتير</th>
                  <th className="py-3 px-3">افتتاحي</th>
                  <th className="py-3 px-3">المشتريات</th>
                  <th className="py-3 px-3">المدفوع</th>
                  <th className="py-3 px-3">المستحق الحالي</th>
                  <th className="py-3 px-4 text-center">إجراءات المحاسبة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {suppliers.map((s) => {
                  const summary = computeSupplierBalanceSummary({
                    supplier: s,
                    purchases,
                    decimals: dec,
                    todayIso,
                  });
                  return (
                    <tr key={s.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 font-extrabold text-gray-900">
                        <div>{s.name}</div>
                        {summary.overdueAmount > 0 && (
                          <span className="inline-block mt-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                            ⚠️ متأخر: {fmt(summary.overdueAmount)} ({summary.overdueInvoicesCount})
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-xs font-mono text-gray-500">
                        <div>{s.phone || '-'}</div>
                        <div className="text-[10px] font-sans">
                          {s.vat_number ? `ضريبي: ${s.vat_number}` : ''}
                          {summary.paymentTermsDays > 0 ? ` • مهلة ${summary.paymentTermsDays} يوم` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center font-bold">{summary.totalInvoicesCount}</td>
                      <td className="py-3 px-3 font-semibold text-gray-600">
                        {summary.openingBalance > 0 ? fmt(summary.openingBalance) : '—'}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-gray-900">{fmt(summary.totalInvoiced)}</td>
                      <td className="py-3 px-3 font-bold text-emerald-700">{fmt(summary.totalPaid)}</td>
                      <td className={`py-3 px-3 font-extrabold ${summary.currentBalance > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {fmt(summary.currentBalance)}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => {
                              const doc = buildSupplierStatementDocument({
                                supplier: s,
                                purchases,
                                tenant: activeTenant,
                                branchName: activeBranch?.name || '',
                              });
                              setStatementDoc(doc);
                            }}
                            className="btn btn-soft btn-sm"
                            title="عرض وطباعة كشف حساب المورد (A4 / 80mm / CSV)"
                          >
                            📑 كشف حساب
                          </button>
                          {summary.openInvoicesCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setBulkPaySupplier(s);
                                setBulkPayAmount(String(summary.currentBalance));
                                setBulkPayDate(todayIso);
                                setBulkPayNote('');
                              }}
                              className="btn btn-primary btn-sm"
                              title="سند صرف عام يُوزّع تلقائياً على أقدم فواتير المورد"
                            >
                              💵 سند صرف
                            </button>
                          )}
                          {s.phone && (
                            <button
                              type="button"
                              onClick={async () => {
                                const text = buildSupplierStatementWhatsAppText({
                                  supplier: s,
                                  summary,
                                  tenant: activeTenant,
                                });
                                const res = await sendWhatsAppMessage({
                                  phone: s.phone,
                                  text,
                                  tenant: activeTenant,
                                  allowFallbackToWaMe: true,
                                });
                                if (res.ok && res.via !== 'wa_me') {
                                  showToast(`💬 تم إرسال ملخص الحساب للمورد ${s.name} عبر واتساب`, 'forest');
                                }
                              }}
                              className="btn btn-secondary btn-sm"
                              title="إرسال ملخص كشف الحساب للمورد عبر واتساب"
                            >
                              💬
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setTab('invoices');
                              setSupplierIdFilter(s.id);
                              setSearchInput('');
                              setDebouncedQuery('');
                              setPage(1);
                            }}
                            className="btn btn-secondary btn-sm"
                          >
                            🧾 فواتيره
                          </button>
                          <button
                            type="button"
                            onClick={() => openSupModal(s)}
                            className="btn btn-secondary btn-sm"
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف مورد',
                                message: `هل تريد حذف «${s.name}»؟`,
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    const res = await deleteSupplier(s.id, activeTenant.id);
                                    if (!res.ok) {
                                      showToast(res.error || 'تعذر حذف المورد', 'rose');
                                      return;
                                    }
                                    if (supplierIdFilter === s.id) setSupplierIdFilter(null);
                                    showToast('🗑️ تم حذف المورد', 'amber');
                                  } catch (err) {
                                    showToast(
                                      err instanceof Error ? err.message : 'تعذر حذف المورد',
                                      'rose'
                                    );
                                  }
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Full-Page Inline New Purchase Invoice Workspace */}
      {tab === 'new-purchase' && (
        <div className="bg-white rounded-2xl border border-gray-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
                🛒 تسجيل فاتورة مشتريات / توريد جديدة
              </h2>
              <p className="text-xs text-gray-500">
                أضف بنود التوريد، حدّد الكمية والوحدة والسعر، واربطها مباشرةً بمخزون المواد الخام في المعمل
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab('invoices')}
              className="btn btn-secondary btn-sm"
            >
              ← العودة لسجل المشتريات
            </button>
          </div>
        <form onSubmit={handleSavePurchase} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label htmlFor="pur-sup-sel" className="font-bold text-gray-700 block mb-1">المورد:</label>
              <select
                id="pur-sup-sel"
                value={pSupplierId}
                onChange={(e) => {
                  const nextSupId = e.target.value;
                  setPSupplierId(nextSupId);
                  const chosen = suppliers.find((s) => s.id === nextSupId);
                  if (chosen && (chosen.payment_terms_days || 0) > 0) {
                    setPDueDate(addDaysIso(pDate, chosen.payment_terms_days || 0));
                  }
                }}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              >
                <option value="">مورد مباشر</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pur-date-inp" className="font-bold text-gray-700 block mb-1">التاريخ:</label>
              <input
                id="pur-date-inp"
                type="date"
                required
                value={pDate}
                onChange={(e) => setPDate(e.target.value)}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            <div>
              <label htmlFor="pur-due-date-inp" className="font-bold text-gray-700 block mb-1">الاستحقاق (للآجل):</label>
              <input
                id="pur-due-date-inp"
                type="date"
                value={pDueDate}
                onChange={(e) => setPDueDate(e.target.value)}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            <div>
              <label htmlFor="pur-cat-sel" className="font-bold text-gray-700 block mb-1">التصنيف:</label>
              <select
                id="pur-cat-sel"
                value={pCategory}
                onChange={(e) => setPCategory(e.target.value)}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              >
                {PURCHASE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pur-vat-mode-sel" className="font-bold text-gray-700 block mb-1">نظام الضريبة:</label>
              <div className="flex items-center gap-1.5">
                <select
                  id="pur-vat-mode-sel"
                  value={pVatMode}
                  onChange={(e) => setPVatMode(e.target.value as VatMode)}
                  className="flex-1 h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="exclusive">تُضاف ({safeDraftVatRate}%)</option>
                  <option value="inclusive">مشمولة ({safeDraftVatRate}%)</option>
                  <option value="none">بدون ضريبة</option>
                </select>
                {pVatMode !== 'none' && (
                  <input name="purchases_page_number_3"
                    type="number"
                    min="0"
                    max="30"
                    step="0.5"
                    dir="ltr"
                    value={pVatRate}
                    onChange={(e) => setPVatRate(e.target.value)}
                    title="نسبة ضريبة المشتريات %"
                    aria-label="نسبة ضريبة المشتريات"
                    className="w-16 h-9 px-1.5 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-center text-forest"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-extrabold text-gray-800">بنود الفاتورة وربط المخزون:</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleOpenOcrModal}
                  className="btn btn-secondary btn-sm"
                >
                  {hasAiFeature ? '📷 مسح صورة فاتورة' : '🔒 مسح AI'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPItems((prev) => [
                      ...prev,
                      {
                        _rowKey: generateUuidV4(),
                        name: '',
                        unit: 'كجم',
                        qty: 1,
                        qty_input: '1',
                        unit_cost: 0,
                        unit_cost_input: '',
                        line_total: 0,
                        linked_material_id: null,
                        linked_product_id: null,
                        update_product_cost: false,
                      },
                    ])
                  }
                  className="btn btn-soft btn-sm"
                >
                  + بند جديد
                </button>
              </div>
            </div>

            <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-2 text-[11px] font-extrabold text-gray-600">
              <span className="col-span-4">اسم الصنف / المادة الخام</span>
              <span className="col-span-2 text-center">الكمية</span>
              <span className="col-span-2 text-center">الوحدة</span>
              <span className="col-span-2 text-center">سعر الوحدة</span>
              <span className="col-span-1 text-center">الإجمالي</span>
              <span className="col-span-1 text-center">حذف</span>
            </div>

            {pItems.map((it) => {
              const priceAlert = evaluatePurchaseItemPriceAlert({
                name: it.name,
                unit: it.unit,
                unitCost: it.unit_cost,
                linkedMaterialId: it.linked_material_id,
                purchases,
                rawMaterials,
                decimals: dec,
              });
              return (
              <div
                key={it._rowKey}
                className={`bg-white rounded-xl p-2.5 border space-y-2 ${
                  priceAlert.status === 'increase' ? 'border-rose-300 bg-rose-50/30' : 'border-gray-200'
                }`}
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input name="purchases_page_text_4"
                    type="text"
                    required
                    value={it.name}
                    onChange={(e) =>
                      setPItems((prev) =>
                        prev.map((x) => (x._rowKey === it._rowKey ? { ...x, name: e.target.value } : x))
                      )
                    }
                    placeholder="اسم الصنف المورّد (مثال: فستق حلبي)"
                    className="sm:col-span-4 h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                  />
                  <input name="purchases_page_number_5"
                    type="number"
                    required
                    min="0.001"
                    step="any"
                    dir="ltr"
                    aria-label="الكمية"
                    value={it.qty_input ?? String(it.qty)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = Number(raw);
                      setPItems((prev) =>
                        prev.map((x) => {
                          if (x._rowKey !== it._rowKey) return x;
                          const q = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
                          return {
                            ...x,
                            qty_input: raw,
                            qty: q,
                            line_total: roundMoney(q * x.unit_cost, dec),
                          };
                        })
                      );
                    }}
                    placeholder="الكمية"
                    className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                  />
                  <select
                    name="purchases_page_unit"
                    aria-label="وحدة الشراء"
                    value={it.unit}
                    onChange={(e) =>
                      setPItems((prev) =>
                        prev.map((x) => (x._rowKey === it._rowKey ? { ...x, unit: e.target.value } : x))
                      )
                    }
                    className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold text-center"
                  >
                    {(!STANDARD_PURCHASE_UNITS.includes(it.unit) && it.unit.trim()
                      ? [it.unit, ...STANDARD_PURCHASE_UNITS]
                      : STANDARD_PURCHASE_UNITS
                    ).map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                  <input name="purchases_page_number_6"
                    type="number"
                    required
                    min="0"
                    step="any"
                    dir="ltr"
                    aria-label="سعر الوحدة"
                    value={it.unit_cost_input ?? String(it.unit_cost)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = Number(raw);
                      setPItems((prev) =>
                        prev.map((x) => {
                          if (x._rowKey !== it._rowKey) return x;
                          const c = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
                          return {
                            ...x,
                            unit_cost_input: raw,
                            unit_cost: c,
                            line_total: roundMoney(x.qty * c, dec),
                          };
                        })
                      );
                    }}
                    placeholder="سعر الوحدة"
                    className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-extrabold text-forest"
                  />
                  <div className="sm:col-span-1 text-center font-extrabold text-gray-800 whitespace-nowrap">
                    {fmt(roundMoney((Number(it.qty) || 0) * (Number(it.unit_cost) || 0), dec))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPItems((prev) => prev.filter((x) => x._rowKey !== it._rowKey))}
                    className="sm:col-span-1 btn btn-danger btn-icon-sm !w-full !h-9"
                  >
                    ✕
                  </button>
                </div>

                {(hasBomFeature || canManageCatalog) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {hasBomFeature && (
                      <select name="purchases_page_select_7"
                        aria-label="ربط البند بمادة خام لزيادة المخزون"
                        value={
                          it.linked_material_id
                            ? it.linked_material_id
                            : it.auto_create_material
                              ? AUTO_CREATE_MATERIAL_VALUE
                              : ''
                        }
                        onChange={(e) => {
                          const rawVal = e.target.value;
                          if (rawVal === AUTO_CREATE_MATERIAL_VALUE) {
                            setPItems((prev) =>
                              prev.map((x) =>
                                x._rowKey === it._rowKey
                                  ? { ...x, linked_material_id: null, auto_create_material: true }
                                  : x
                              )
                            );
                            return;
                          }
                          const matId = rawVal || null;
                          const mat = rawMaterials.find((m) => m.id === matId);
                          const friendly = mat
                            ? toFriendlyPurchaseUnitAndCost(mat.unit, mat.unit_cost)
                            : null;
                          setPItems((prev) =>
                            prev.map((x) =>
                              x._rowKey === it._rowKey
                                ? {
                                    ...x,
                                    linked_material_id: matId,
                                    auto_create_material: false,
                                    name: mat ? mat.name : x.name,
                                    unit: friendly ? friendly.unit : x.unit,
                                    unit_cost: friendly && x.unit_cost <= 0 ? friendly.cost : x.unit_cost,
                                    unit_cost_input:
                                      friendly && x.unit_cost <= 0
                                        ? String(friendly.cost)
                                        : x.unit_cost_input,
                                  }
                                : x
                            )
                          );
                        }}
                        className={`h-8 px-2 border rounded-lg text-[11px] font-bold ${
                          !it.linked_material_id && it.auto_create_material
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-stoneBg border-gray-200'
                        }`}
                      >
                        <option value={AUTO_CREATE_MATERIAL_VALUE}>
                          ✨ إضافة «{it.name.trim() || 'هذا الصنف'}» كمادة خام جديدة تلقائياً بالمخزون
                        </option>
                        <option value="">-- لا تربط بمادة خام --</option>
                        {rawMaterials.map((m) => (
                          <option key={m.id} value={m.id}>
                            📦 زيادة مخزون: {m.name} ({m.unit})
                          </option>
                        ))}
                      </select>
                    )}

                    {canManageCatalog && (
                      <select name="purchases_page_select_8"
                        aria-label="تحديث تكلفة صنف بيع (اختياري)"
                        value={it.linked_product_id || ''}
                        onChange={(e) => {
                          const pid = e.target.value || null;
                          setPItems((prev) =>
                            prev.map((x) =>
                              x._rowKey === it._rowKey
                                ? { ...x, linked_product_id: pid, update_product_cost: Boolean(pid) }
                                : x
                            )
                          );
                        }}
                        className="h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-[11px] font-bold"
                      >
                        <option value="">-- تحديث تكلفة صنف بيع (اختياري) --</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            🧁 {p.name_ar}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {hasBomFeature && !it.linked_material_id && it.auto_create_material && (
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[10px] font-extrabold text-emerald-900 flex items-center justify-between gap-2">
                    <span>
                      ✨ صنف جديد غير مسجّل — سيُضاف تلقائياً إلى مخزون المواد الخام بكمية ({it.qty} {it.unit}) عند اعتماد الفاتورة
                    </span>
                  </div>
                )}

                {priceAlert.status === 'increase' && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-2 py-1 text-[10px] font-extrabold text-rose-800 flex flex-wrap items-center justify-between gap-1">
                    <span>
                      ⚠️ تنبيه ارتفاع سعر (+{priceAlert.changePct}%): السعر السابق كان{' '}
                      {fmt(priceAlert.previousUnitCost || 0)}
                      {priceAlert.previousDate ? ` (${priceAlert.previousDate})` : ''}
                    </span>
                    <span>الزيادة: +{fmt(priceAlert.diffAmount)}</span>
                  </div>
                )}
                {priceAlert.status === 'decrease' && (
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2 py-1 text-[10px] font-extrabold text-emerald-800">
                    ✅ انخفض السعر ({priceAlert.changePct}%) مقارنة بآخر شراء ({fmt(priceAlert.previousUnitCost || 0)})
                  </div>
                )}
              </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label htmlFor="pur-paid-inp" className="font-bold text-gray-700 block mb-1">
                المدفوع الآن (اتركه فارغاً = كامل):
              </label>
              <input
                id="pur-paid-inp"
                type="number"
                min="0"
                step="any"
                dir="ltr"
                value={pPaidAmt}
                onChange={(e) => setPPaidAmt(e.target.value)}
                placeholder={String(draftTax.grandTotal)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
              />
            </div>
            <div>
              <label htmlFor="pur-pay-method-sel" className="font-bold text-gray-700 block mb-1">وسيلة الدفع:</label>
              <select
                id="pur-pay-method-sel"
                value={pPayMethod}
                onChange={(e) => setPPayMethod(e.target.value as 'cash' | 'transfer' | 'card')}
                className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              >
                <option value="transfer">🏦 تحويل بنكي</option>
                <option value="cash">💵 نقدي من الخزنة</option>
                <option value="card">💳 مدى / شبكة</option>
              </select>
            </div>
            <div className="bg-forest-soft rounded-xl px-3 py-1.5 border border-forest/20 flex flex-col justify-center">
              <span className="text-[10px] text-forest font-bold">
                الضريبة: {fmt(draftTax.vatAmount)}
              </span>
              <strong className="text-sm font-extrabold text-forest">
                الإجمالي: {fmt(draftTax.grandTotal)}
              </strong>
            </div>
          </div>

          <input
            id="pur-notes-inp"
            name="purchase_notes"
            aria-label="ملاحظات إضافية على الفاتورة"
            type="text"
            value={pNotes}
            onChange={(e) => setPNotes(e.target.value)}
            placeholder="ملاحظات إضافية على الفاتورة..."
            className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
          />

          {hasBomFeature && pItems.some((x) => !x.linked_material_id && x.auto_create_material && x.name.trim()) && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-extrabold text-emerald-950"
            >
              ✨ سيتم إنشاء وإضافة الأصناف الجديدة التالية تلقائياً إلى مخزون المعمل عند الاعتماد:{' '}
              <span className="text-forest">
                {Array.from(
                  new Set(
                    pItems
                      .filter((x) => !x.linked_material_id && x.auto_create_material && x.name.trim())
                      .map((x) => x.name.trim())
                  )
                ).join('، ')}
              </span>
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={savingPurchase || pItems.length === 0}
              className="btn btn-primary btn-md flex-1"
            >
              {savingPurchase ? '⏳ جاري الاعتماد...' : '✅ اعتماد فاتورة المشتريات وتحديث المخزون'}
            </button>
            <button
              type="button"
              onClick={() => setTab('invoices')}
              className="btn btn-ghost btn-md"
            >
              إلغاء
            </button>
          </div>
        </form>
        </div>
      )}

      {/* Supplier Inline Form Card */}
      {supModalOpen && (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <h2 className="text-base font-extrabold text-gray-900">
            {editingSup ? '✏️ تعديل بيانات المورد' : '🤝 إضافة مورد جديد'}
          </h2>
          <button type="button" onClick={() => setSupModalOpen(false)} className="btn btn-secondary btn-sm">
            ← إغلاق النموذج
          </button>
        </div>
        <form onSubmit={handleSaveSup} className="space-y-3 text-xs">
          <div>
            <label className="font-bold text-gray-700 block mb-1">اسم المورد *</label>
            <input name="purchases_page_text_9"
              type="text"
              required
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div>
            <label className="font-bold text-gray-700 block mb-1">رقم الجوال</label>
            <input name="purchases_page_tel_10"
              type="tel"
              dir="ltr"
              value={supPhone}
              onChange={(e) => setSupPhone(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
            />
          </div>
          <div>
            <label className="font-bold text-gray-700 block mb-1">الرقم الضريبي</label>
            <input name="purchases_page_text_11"
              type="text"
              dir="ltr"
              value={supVat}
              onChange={(e) => setSupVat(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="sup-opening-inp" className="font-bold text-gray-700 block mb-1">رصيد افتتاحي منقول</label>
              <input
                id="sup-opening-inp"
                name="supplier_opening_balance"
                type="number"
                min="0"
                step="any"
                dir="ltr"
                value={supOpeningBalance}
                onChange={(e) => setSupOpeningBalance(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor="sup-terms-inp" className="font-bold text-gray-700 block mb-1">مهلة السداد (أيام)</label>
              <input
                id="sup-terms-inp"
                name="supplier_payment_terms_days"
                type="number"
                min="0"
                max="365"
                dir="ltr"
                value={supTermsDays}
                onChange={(e) => setSupTermsDays(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
          </div>
          <div>
            <label htmlFor="sup-limit-inp" className="font-bold text-gray-700 block mb-1">حد الائتمان لدى المورد (اختياري)</label>
            <input
              id="sup-limit-inp"
              name="supplier_credit_limit"
              type="number"
              min="0"
              step="any"
              dir="ltr"
              value={supCreditLimit}
              onChange={(e) => setSupCreditLimit(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
            />
          </div>
          <input name="purchases_page_text_12"
            type="text"
            value={supNotes}
            onChange={(e) => setSupNotes(e.target.value)}
            placeholder="ملاحظات التوريد..."
            className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
          />
          <div className="flex items-center gap-2 pt-2">
            <button type="submit" disabled={savingSup} className="btn btn-primary btn-md flex-1">
              {savingSup ? '⏳ جاري الحفظ...' : '💾 حفظ المورد'}
            </button>
            <button type="button" onClick={() => setSupModalOpen(false)} className="btn btn-ghost btn-md">
              إلغاء
            </button>
          </div>
        </form>
      </div>
      )}

      {/* Installment Payment Modal */}
      <Modal
        open={Boolean(payingPurchase)}
        onClose={() => setPayingPurchase(null)}
        title={`💵 سداد دفعة — ${payingPurchase?.reference_number || ''}`}
        maxWidthClass="max-w-sm"
      >
        {payingPurchase && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingPayment) return;
              setSavingPayment(true);
              try {
                const res = await addPurchasePayment({
                  purchaseId: payingPurchase.id,
                  amount: Number(installmentAmt),
                  method: installmentMethod,
                  date: todayIso,
                  note: installmentNote,
                  decimals: dec,
                });
                if (!res.ok) {
                  showToast(res.error || 'تعذر تسجيل الدفعة', 'amber');
                  return;
                }
                setPayingPurchase(null);
                showToast('✅ تم تسجيل سداد الدفعة وتحديث الرصيد', 'forest');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'تعذر تسجيل الدفعة', 'rose');
              } finally {
                setSavingPayment(false);
              }
            }}
            className="space-y-3 text-xs"
          >
            <p className="font-bold text-gray-700">
              المورد: <strong>{payingPurchase.supplier_name}</strong> • المتبقي:{' '}
              <strong className="text-amber-700">{fmt(payingPurchase.remaining_amount)}</strong>
            </p>
            <input name="purchases_page_number_13"
              type="number"
              required
              min={minCurrencyStep}
              max={payingPurchase.remaining_amount}
              step="any"
              dir="ltr"
              value={installmentAmt}
              onChange={(e) => setInstallmentAmt(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-base font-extrabold text-forest"
            />
            <select name="purchases_page_select_14"
              value={installmentMethod}
              onChange={(e) => setInstallmentMethod(e.target.value as 'cash' | 'transfer' | 'card')}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            >
              <option value="transfer">تحويل بنكي</option>
              <option value="cash">نقدي</option>
              <option value="card">بطاقة</option>
            </select>
            <input name="purchases_page_text_15"
              type="text"
              value={installmentNote}
              onChange={(e) => setInstallmentNote(e.target.value)}
              placeholder="ملاحظة الدفع..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
            />
            <div className="flex items-center gap-2">
              <button type="submit" disabled={savingPayment} className="btn btn-primary btn-md flex-1">
                {savingPayment ? '⏳ جاري السداد...' : '✓ تأكيد السداد'}
              </button>
              <button
                type="button"
                onClick={() => setPayingPurchase(null)}
                className="btn btn-ghost btn-md"
              >
                إلغاء
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Purchase Detail A4 Modal */}
      <Modal
        open={Boolean(previewPurchase)}
        onClose={() => setPreviewPurchase(null)}
        title={`📄 تفاصيل فاتورة المشتريات ${previewPurchase?.reference_number || ''}`}
        maxWidthClass="max-w-md"
      >
        {previewPurchase && (
          <div className="space-y-3 text-xs">
            <div id="printable-purchase-a4" className="bg-white p-3 rounded-2xl border border-gray-200 space-y-2.5">
              <div className="border-b border-gray-200 pb-2 flex justify-between">
                <div>
                  <h3 className="font-extrabold text-sm">{activeTenant.name_ar}</h3>
                  <p className="text-gray-500">المورد: {previewPurchase.supplier_name}</p>
                </div>
                <div className="text-left font-mono">
                  <strong>{previewPurchase.reference_number}</strong>
                  <p className="text-gray-500">{previewPurchase.purchase_date}</p>
                </div>
              </div>
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-500">
                    <th className="py-1">البند</th>
                    <th className="py-1 text-center">الكمية</th>
                    <th className="py-1 text-left">الإجمالي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {previewPurchase.items.map((it, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 font-bold">{it.name}</td>
                      <td className="py-1.5 text-center">{it.qty} {it.unit}</td>
                      <td className="py-1.5 text-left font-bold">{fmt(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-gray-200 pt-2 space-y-1">
                <div className="flex justify-between"><span>الصافي:</span><strong>{fmt(previewPurchase.subtotal)}</strong></div>
                <div className="flex justify-between"><span>الضريبة:</span><strong>{fmt(previewPurchase.vat_amount)}</strong></div>
                <div className="flex justify-between font-extrabold text-forest text-sm"><span>الإجمالي:</span><strong>{fmt(previewPurchase.total)}</strong></div>
                <div className="flex justify-between text-emerald-700 font-bold"><span>المدفوع:</span><strong>{fmt(previewPurchase.paid_amount)}</strong></div>
                <div className="flex justify-between text-amber-800 font-bold"><span>المتبقي:</span><strong>{fmt(previewPurchase.remaining_amount)}</strong></div>
              </div>

              {(previewPurchase.payments || []).length > 0 && (
                <div className="border-t border-gray-200 pt-2 space-y-1.5 print:hidden">
                  <p className="font-extrabold text-gray-800">💵 سجل الدفعات المسددة:</p>
                  {previewPurchase.payments.map((pay) => (
                    <div
                      key={pay.id}
                      className="bg-stoneBg rounded-xl px-2.5 py-1.5 border border-gray-200 flex items-center justify-between gap-2"
                    >
                      <div>
                        <strong className="text-emerald-700">{fmt(pay.amount)}</strong>{' '}
                        <span className="text-[10px] text-gray-500">
                          ({pay.date} • {pay.method === 'cash' ? 'نقدي' : pay.method === 'card' ? 'بطاقة' : 'تحويل'})
                        </span>
                        {pay.note && <p className="text-[10px] text-gray-600">{pay.note}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          openConfirm({
                            title: 'حذف دفعة سداد',
                            message: `هل تريد إلغاء دفعة (${fmt(pay.amount)}) وإعادتها كرصيد متبقٍ للمورد؟`,
                            danger: true,
                            confirmLabel: 'حذف الدفعة',
                            onConfirm: async () => {
                              try {
                                await deletePurchasePayment({
                                  purchaseId: previewPurchase.id,
                                  paymentId: pay.id,
                                  decimals: dec,
                                });
                                const refreshed = useFinanceStore
                                  .getState()
                                  .purchases.find((p) => p.id === previewPurchase.id);
                                setPreviewPurchase(refreshed || null);
                                showToast('🗑️ تم إلغاء الدفعة وتحديث الرصيد المتبقي', 'amber');
                              } catch (err) {
                                showToast(
                                  err instanceof Error ? err.message : 'تعذر حذف الدفعة',
                                  'rose'
                                );
                              }
                            },
                          })
                        }
                        className="btn btn-danger btn-icon-sm"
                        title="حذف الدفعة"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => triggerElementPrint('printable-purchase-a4', 'print-a4')}
                className="btn btn-primary btn-md"
              >
                🖨️ طباعة A4
              </button>
              <button
                type="button"
                onClick={() => setPreviewPurchase(null)}
                className="btn btn-ghost btn-md"
              >
                إغلاق
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk FIFO Supplier Payment Voucher Inline Card */}
      {bulkPaySupplier && (
      <div className="bg-white rounded-2xl border-2 border-amber-400/60 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base font-extrabold text-gray-900">
              💵 سند صرف عام (تسوية أقدم الفواتير تلقائياً) — {bulkPaySupplier.name}
            </h2>
            <p className="text-xs text-gray-500">
              يتم توزيع المبلغ تلقائياً على أقدم فواتير المورد غير المسددة
            </p>
          </div>
          <button type="button" onClick={() => setBulkPaySupplier(null)} className="btn btn-secondary btn-sm">
            ← إغلاق
          </button>
        </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingBulkPay) return;
              setSavingBulkPay(true);
              try {
                const res = await recordSupplierBulkPayment({
                  tenantId: activeTenant.id,
                  supplierId: bulkPaySupplier.id,
                  amount: Number(bulkPayAmount),
                  method: bulkPayMethod,
                  date: bulkPayDate,
                  note: bulkPayNote,
                  decimals: dec,
                });
                if (!res.ok) {
                  showToast(res.error || 'تعذر تسجيل سند الصرف', 'amber');
                  return;
                }
                const updatedSummary = computeSupplierBalanceSummary({
                  supplier: bulkPaySupplier,
                  purchases: useFinanceStore.getState().purchases,
                  decimals: dec,
                  todayIso,
                });
                showToast(
                  `✅ تم اعتماد سند الصرف وتوزيع ${fmt(res.totalAllocated)} على ${res.allocatedCount} فاتورة (${res.affectedReferences.join('، ')})`,
                  'forest'
                );
                if (bulkPaySupplier.phone) {
                  const waText = buildSupplierPaymentWhatsAppText({
                    supplier: bulkPaySupplier,
                    amount: res.totalAllocated,
                    method: bulkPayMethod,
                    date: bulkPayDate,
                    affectedRefs: res.affectedReferences,
                    newBalance: updatedSummary.currentBalance,
                    tenant: activeTenant,
                    note: bulkPayNote,
                  });
                  void sendWhatsAppMessage({
                    phone: bulkPaySupplier.phone,
                    text: waText,
                    tenant: activeTenant,
                    allowFallbackToWaMe: false,
                  });
                }
                const prevBal = computeSupplierBalanceSummary({
                  supplier: bulkPaySupplier,
                  purchases,
                  decimals: dec,
                  todayIso,
                }).currentBalance;
                setVoucherData({
                  type: 'payment',
                  voucherNumber: `PAY-${Date.now().toString().slice(-6)}`,
                  date: bulkPayDate,
                  partyName: bulkPaySupplier.name,
                  partyPhone: bulkPaySupplier.phone,
                  partyVat: bulkPaySupplier.vat_number,
                  amount: res.totalAllocated,
                  method: bulkPayMethod,
                  affectedRefs: res.affectedReferences,
                  previousBalance: prevBal,
                  newBalance: updatedSummary.currentBalance,
                  note: bulkPayNote,
                  actorName: activeStaff?.name || 'مالك النظام',
                });
                setBulkPaySupplier(null);
              } finally {
                setSavingBulkPay(false);
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="bulk-pay-amt" className="font-bold text-gray-700 block mb-1">المبلغ المدفوع *</label>
                <input
                  id="bulk-pay-amt"
                  name="bulk_pay_amount"
                  type="number"
                  required
                  min="0.01"
                  step="any"
                  dir="ltr"
                  value={bulkPayAmount}
                  onChange={(e) => setBulkPayAmount(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
                />
              </div>
              <div>
                <label htmlFor="bulk-pay-date" className="font-bold text-gray-700 block mb-1">تاريخ الصرف *</label>
                <input
                  id="bulk-pay-date"
                  name="bulk_pay_date"
                  type="date"
                  required
                  value={bulkPayDate}
                  onChange={(e) => setBulkPayDate(e.target.value)}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>
            <div>
              <label htmlFor="bulk-pay-method" className="font-bold text-gray-700 block mb-1">طريقة الدفع</label>
              <select
                id="bulk-pay-method"
                name="bulk_pay_method"
                value={bulkPayMethod}
                onChange={(e) => setBulkPayMethod(e.target.value as 'cash' | 'transfer' | 'card')}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              >
                <option value="transfer">🏦 تحويل بنكي</option>
                <option value="cash">💵 نقدي من الخزينة</option>
                <option value="card">💳 بطاقة / مدى</option>
              </select>
            </div>
            <div>
              <label htmlFor="bulk-pay-note" className="font-bold text-gray-700 block mb-1">بيان / رقم الحوالة</label>
              <input
                id="bulk-pay-note"
                name="bulk_pay_note"
                type="text"
                value={bulkPayNote}
                onChange={(e) => setBulkPayNote(e.target.value)}
                placeholder="مثال: حوالة بنكية رقم..."
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button type="submit" disabled={savingBulkPay} className="btn btn-primary btn-md flex-1">
                {savingBulkPay ? '⏳ جاري التوزيع...' : '✅ اعتماد سند الصرف وتوزيعه'}
              </button>
              <button type="button" onClick={() => setBulkPaySupplier(null)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
      </div>
      )}

      {/* Printable Supplier Account Statement Modal (A4 + 80mm + CSV + WhatsApp) */}
      <AccountStatementModal
        open={Boolean(statementDoc)}
        onClose={() => setStatementDoc(null)}
        statement={statementDoc}
      />

      <AccountingVoucherModal
        open={Boolean(voucherData)}
        onClose={() => setVoucherData(null)}
        tenant={activeTenant}
        branchName={activeBranch?.name}
        voucher={voucherData}
      />

      {/* BOM Cost Drift Alert Modal — warns owner when rising material prices squeeze product margins */}
      <Modal
        open={costDriftItems.length > 0}
        onClose={() => setCostDriftItems([])}
        title="⚠️ تنبيه تغيّر تكلفة المقادير والوصفات"
        subtitle="تحديث أسعار المواد الخام في فاتورة المشتريات أثّر على تكلفة وهوامش ربح الأصناف التالية"
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {costDriftItems.map((item) => {
              const rose = item.costDelta > 0;
              return (
                <div
                  key={item.productId}
                  className={`rounded-xl p-3 border flex flex-wrap items-center justify-between gap-2 ${
                    rose
                      ? 'bg-rose-50/70 border-rose-200'
                      : 'bg-emerald-50/70 border-emerald-200'
                  }`}
                >
                  <div className="space-y-0.5">
                    <p className="font-extrabold text-gray-900">{item.productName}</p>
                    <p className="text-[11px] text-gray-700">
                      التكلفة: <span className="line-through opacity-75">{fmt(item.storedCost)}</span>{' '}
                      ← <strong className={rose ? 'text-rose-700' : 'text-emerald-800'}>{fmt(item.newBomCost)}</strong>{' '}
                      ({rose ? '+' : ''}
                      {fmt(item.costDelta)})
                    </p>
                  </div>
                  <div className="text-left">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                        item.newMarginPct <= 20
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-white border border-gray-200 text-gray-800'
                      }`}
                    >
                      الهامش: {item.oldMarginPct}% ← {item.newMarginPct}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canManageCatalog && (
              <button
                type="button"
                disabled={applyingDrift}
                onClick={async () => {
                  setApplyingDrift(true);
                  try {
                    for (const item of costDriftItems) {
                      await updateProductPriceOrCost(item.productId, 'cost', item.newBomCost, dec);
                    }
                    showToast(
                      `✅ تم تحديث تكلفة ${costDriftItems.length} صنفاً تلقائياً وفق أسعار المشتريات الجديدة`,
                      'forest'
                    );
                    setCostDriftItems([]);
                  } finally {
                    setApplyingDrift(false);
                  }
                }}
                className="btn btn-primary btn-md flex-1"
              >
                {applyingDrift
                  ? '⏳ جاري التحديث...'
                  : `🔄 تحديث تكلفة (${costDriftItems.length}) أصناف تلقائياً`}
              </button>
            )}
            <button
              type="button"
              onClick={() => setCostDriftItems([])}
              className="btn btn-ghost btn-md"
            >
              إغلاق
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default PurchasesPage;
