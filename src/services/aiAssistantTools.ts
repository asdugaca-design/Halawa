import type {
  AccountStatementDocument,
  AiToolCall,
  AiToolDefinition,
  PendingAiAction,
  StatementKind,
  StatementLedgerRow,
} from '../contracts/aiTypes';
import type { PlanDefinition, PlanId } from '../contracts/constants';
import type {
  Branch,
  CustomerAccountType,
  CustomerPaymentMethod,
  Expense,
  Order,
  OrderItem,
  OrderType,
  PaymentMethod,
  Product,
  StaffMember,
  Tenant,
  WasteLogKind,
  WasteReason,
} from '../contracts/types';
import { db } from '../db/dexie';
import { withCardFees } from './cardFees';
import { useAuthStore } from '../stores/authStore';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';
import { useOpsStore } from '../stores/opsStore';
import { usePosStore } from '../stores/posStore';
import {
  computeAutoProcurementPlan,
  computeDailyProductionForecast,
} from './bakeryIntelligence';
import {
  buildCustomerCreditStatementDocument,
  computeCustomerBalanceSummary,
  getOrderCreditPortion,
} from './creditLedger';
import {
  buildSupplierStatementDocument,
  computeSupplierBalanceSummary,
} from './supplierLedger';
import {
  buildUnifiedCashbook,
  computePayablesAging,
  computeReceivablesAging,
  computeVatSummary,
} from './workshopAccounting';
import { addDaysToIsoDate, summarizePreOrders } from './workshopOps';
import {
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  hasStaffPermission,
  type AppSectionKey,
} from './entitlements';
import {
  computeMonthlyPnlAndBreakEven,
  inferExpenseCostType,
} from './financialAnalysis';
import {
  buildCustomizedOrderItem,
  formatDateTime,
  normalizePhoneKey,
  toLocalDateIso,
} from './formatters';
import {
  computeManagementKpis,
  computeOrderTotals,
  computeShiftMetrics,
  computeSplitPayment,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from './mathEngine';

export interface AiExecutionContext {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  isSuperAdmin: boolean;
  planMatrix: Record<PlanId, PlanDefinition>;
  demoMode?: boolean;
  navigate?: (path: string) => void;
}

export interface AiToolExecutionOutcome {
  toolName: string;
  resultForModel: Record<string, unknown>;
  statement?: AccountStatementDocument;
  invoices?: Order[];
  pendingAction?: PendingAiAction;
  navigatedTo?: string;
}

const ROUTE_META: Record<
  Exclude<AppSectionKey, 'admin-portal'>,
  { path: string; label: string }
> = {
  pos: { path: '/pos', label: 'شاشة الكاشير (POS)' },
  invoices: { path: '/invoices', label: 'سجل الفواتير والعملاء' },
  kds: { path: '/kds', label: 'المطبخ والمخزون' },
  management: { path: '/management', label: 'الإدارة والأرباح' },
  shifts: { path: '/shifts', label: 'الورديات والمرتجعات' },
  purchases: { path: '/purchases', label: 'المشتريات والموردون' },
  expenses: { path: '/expenses', label: 'المصروفات التشغيلية' },
  'saas-hub': { path: '/saas-hub', label: 'المنشأة والمنيو' },
  'cloud-zatca': { path: '/cloud-zatca', label: 'السحابة و ZATCA' },
  'qr-studio': { path: '/qr-studio', label: 'باركود المنيو والإعدادات' },
  settings: { path: '/settings', label: 'تشغيل وإيقاف المميزات' },
};

export function normalizeArabicSearch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchProductByQuery(
  products: Product[],
  rawId?: string,
  rawName?: string
): { product: Product | null; suggestions: Product[] } {
  const idClean = String(rawId || '').trim();
  if (idClean) {
    const byId = products.find((p) => p.id === idClean);
    if (byId) return { product: byId, suggestions: [] };
  }

  const query = normalizeArabicSearch(rawName || idClean);
  if (!query) return { product: null, suggestions: [] };

  // Exact Arabic, English, or barcode match
  const exact = products.find(
    (p) =>
      normalizeArabicSearch(p.name_ar) === query ||
      normalizeArabicSearch(p.name_en) === query ||
      (p.barcode && normalizeArabicSearch(p.barcode) === query)
  );
  if (exact) return { product: exact, suggestions: [] };

  // Substring or token overlap scoring
  const tokens = query.split(' ').filter((t) => t.length > 1);
  const scored = products
    .map((p) => {
      const ar = normalizeArabicSearch(p.name_ar);
      const en = normalizeArabicSearch(p.name_en);
      let score = 0;
      if (ar.includes(query) || en.includes(query)) score += 100;
      if (query.includes(ar) && ar.length >= 3) score += 80;
      for (const tok of tokens) {
        if (ar.includes(tok) || en.includes(tok)) score += 25;
      }
      if (p.available) score += 2;
      return { p, score };
    })
    .filter((entry) => entry.score >= 25)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { product: null, suggestions: products.slice(0, 5) };
  }
  if (scored.length === 1 || scored[0].score >= 80 || scored[0].score - (scored[1]?.score || 0) >= 20) {
    return { product: scored[0].p, suggestions: scored.slice(1, 4).map((s) => s.p) };
  }
  return { product: scored[0].p, suggestions: scored.slice(0, 4).map((s) => s.p) };
}

interface PeriodRange {
  fromIso: string;
  toIso: string;
  label: string;
}

export function resolvePeriodRange(
  periodRaw?: unknown,
  fromRaw?: unknown,
  toRaw?: unknown
): PeriodRange {
  const today = new Date();
  const todayIso = toLocalDateIso(today);
  const period = String(periodRaw || 'today').trim().toLowerCase();

  const cleanFrom = typeof fromRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw.trim()) ? fromRaw.trim() : '';
  const cleanTo = typeof toRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(toRaw.trim()) ? toRaw.trim() : '';
  if (cleanFrom || cleanTo) {
    const f = cleanFrom || '2000-01-01';
    const t = cleanTo || todayIso;
    return {
      fromIso: f <= t ? f : t,
      toIso: f <= t ? t : f,
      label: `${f <= t ? f : t} إلى ${f <= t ? t : f}`,
    };
  }

  if (period === 'yesterday') {
    const d = new Date(today);
    d.setDate(d.getDate() - 1);
    const iso = toLocalDateIso(d);
    return { fromIso: iso, toIso: iso, label: `أمس (${iso})` };
  }
  if (period === 'last_7_days' || period === 'week') {
    const d = new Date(today);
    d.setDate(d.getDate() - 6);
    const iso = toLocalDateIso(d);
    return { fromIso: iso, toIso: todayIso, label: `آخر 7 أيام (${iso} إلى ${todayIso})` };
  }
  if (period === 'this_month' || period === 'month') {
    const first = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
    return { fromIso: first, toIso: todayIso, label: `هذا الشهر (${first} إلى ${todayIso})` };
  }
  if (period === 'all_time' || period === 'all') {
    return { fromIso: '2000-01-01', toIso: '2099-12-31', label: 'كل الفترات' };
  }
  return { fromIso: todayIso, toIso: todayIso, label: `اليوم (${todayIso})` };
}

function isDateInRange(isoOrDate: string | null | undefined, range: PeriodRange): boolean {
  if (!isoOrDate) return false;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())
    ? isoOrDate.trim()
    : toLocalDateIso(isoOrDate);
  return d >= range.fromIso && d <= range.toIso;
}

function canViewReports(ctx: AiExecutionContext): boolean {
  return ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canViewReports');
}

function canSell(ctx: AiExecutionContext): boolean {
  return ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canSell');
}

function canManageCatalog(ctx: AiExecutionContext): boolean {
  return ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canManageCatalog');
}

function canManageExpenses(ctx: AiExecutionContext): boolean {
  return (
    (ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canManageExpenses')) &&
    checkSectionSubscriptionAccess('expenses', ctx.isSuperAdmin, ctx.tenant, ctx.planMatrix).allowed
  );
}

function canManageShift(ctx: AiExecutionContext): boolean {
  return (
    (ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canManageShift')) &&
    checkSectionSubscriptionAccess('shifts', ctx.isSuperAdmin, ctx.tenant, ctx.planMatrix).allowed
  );
}

function canSellCredit(ctx: AiExecutionContext): boolean {
  return ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canSellCredit');
}

function canManagePurchases(ctx: AiExecutionContext): boolean {
  return (
    (ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canManagePurchases')) &&
    checkSectionSubscriptionAccess('purchases', ctx.isSuperAdmin, ctx.tenant, ctx.planMatrix).allowed
  );
}

export function getAvailableAiTools(ctx: AiExecutionContext): AiToolDefinition[] {
  const tools: AiToolDefinition[] = [
    {
      name: 'search_products',
      description: 'البحث في أصناف المنيو عن اسم أو باركود أو تصنيف لمعرفة السعر والتوفر ومعرف الصنف.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'كلمة البحث عن الصنف (اتركها فارغة لعرض أبرز الأصناف)' },
          only_available: { type: 'boolean', description: 'عرض الأصناف المتوفرة فقط' },
        },
      },
    },
    {
      name: 'navigate_to_page',
      description: 'الانتقال مباشرة إلى شاشة داخل البرنامج.',
      parameters: {
        type: 'object',
        properties: {
          route: {
            type: 'string',
            enum: ['pos', 'invoices', 'kds', 'management', 'shifts', 'purchases', 'expenses', 'saas-hub', 'qr-studio', 'cloud-zatca'],
            description: 'اسم الشاشة المطلوبة',
          },
        },
        required: ['route'],
      },
    },
  ];

  if (canViewReports(ctx) || canSell(ctx)) {
    tools.push({
      name: 'get_sales_summary',
      description:
        'الاستعلام عن إحصائيات المبيعات، عدد الفواتير، المبيعات النقدية والشبكة، الضريبة، المرتجعات، وأكثر الأصناف مبيعاً (مع الأرباح والمصروفات لمن لديه صلاحية التقارير).',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'last_7_days', 'this_month', 'all_time', 'custom'],
            description: 'الفترة الزمنية المطلوبة',
          },
          from_date: { type: 'string', description: 'تاريخ البداية YYYY-MM-DD (اختياري)' },
          to_date: { type: 'string', description: 'تاريخ النهاية YYYY-MM-DD (اختياري)' },
        },
      },
    });
  }

  if (
    canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff) ||
    canViewReports(ctx) ||
    hasStaffPermission(ctx.staff, 'canManagePurchases')
  ) {
    tools.push({
      name: 'generate_account_statement',
      description:
        'إصدار كشف حساب رسمي قابل للطباعة والتصدير CSV لعميل (customer) أو مورد (supplier) أو كشف حساب مالي للمنشأة لفترة (financial) أو كشف حساب مبدئي لطاولة مفتوحة (table).',
      parameters: {
        type: 'object',
        properties: {
          statement_type: {
            type: 'string',
            enum: ['customer', 'supplier', 'financial', 'table'],
            description: 'نوع كشف الحساب المطلوب',
          },
          query: {
            type: 'string',
            description: 'اسم أو جوال العميل/المورد أو رقم الطاولة (مطلوب لـ customer و supplier و table)',
          },
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'last_7_days', 'this_month', 'all_time', 'custom'],
            description: 'الفترة الزمنية (الافتراضي all_time للعميل والمورد، و this_month للمالي)',
          },
          from_date: { type: 'string', description: 'تاريخ البداية YYYY-MM-DD (اختياري)' },
          to_date: { type: 'string', description: 'تاريخ النهاية YYYY-MM-DD (اختياري)' },
        },
        required: ['statement_type'],
      },
    });
  }

  if (canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff)) {
    tools.push({
      name: 'get_invoices',
      description: 'البحث في سجل الفواتير برقم الفاتورة أو اسم العميل أو الجوال أو الفترة وطريقة الدفع.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'رقم الفاتورة أو اسم العميل أو الجوال' },
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'last_7_days', 'this_month', 'all_time'],
          },
          payment_method: { type: 'string', enum: ['all', 'cash', 'card', 'split', 'credit'] },
          limit: { type: 'number', description: 'الحد الأقصى للنتائج (افتراضي 8)' },
        },
      },
    });
    tools.push({
      name: 'get_customers_and_suppliers',
      description: 'الاستعلام عن قائمة العملاء ونقاط الولاء أو قائمة الموردين والمستحقات الآجلة.',
      parameters: {
        type: 'object',
        properties: {
          entity: { type: 'string', enum: ['customers', 'suppliers'] },
          query: { type: 'string', description: 'بحث بالاسم أو رقم الجوال' },
        },
        required: ['entity'],
      },
    });
  }

  if (
    canStaffAccessSection('kds', ctx.isSuperAdmin, ctx.staff) ||
    canViewReports(ctx)
  ) {
    tools.push({
      name: 'get_inventory_status',
      description: 'فحص أرصدة مخزون المواد الخام وتنبيهات النواقص والأصناف غير المتوفرة في المنيو.',
      parameters: {
        type: 'object',
        properties: {
          low_stock_only: { type: 'boolean', description: 'عرض النواقص فقط' },
          query: { type: 'string', description: 'اسم مادة خام محددة (اختياري)' },
        },
      },
    });
  }

  if (canSell(ctx) || canManageShift(ctx) || canViewReports(ctx)) {
    tools.push({
      name: 'get_shift_status',
      description: 'عرض حالة الوردية الحالية المفتوحة، النقد المتوقع بالدرج، مبيعات الوردية، وآخر الورديات المغلقة.',
      parameters: {
        type: 'object',
        properties: {},
      },
    });
  }

  if (canSell(ctx)) {
    tools.push({
      name: 'create_invoice',
      description:
        'تجهيز وإصدار فاتورة بيع جديدة بالأصناف المطلوبة وحساب الضريبة والإجمالي، مع إظهار بطاقة تأكيد فورية للمستخدم لإصدار الفاتورة الضريبية.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: 'قائمة الأصناف المطلوبة في الفاتورة',
            items: {
              type: 'object',
              properties: {
                product_id: { type: 'string', description: 'معرّف الصنف من القائمة إن وُجد' },
                product_name: { type: 'string', description: 'اسم الصنف بالعربية أو الإنجليزية' },
                qty: { type: 'number', description: 'الكمية (افتراضي 1)' },
                item_note: { type: 'string', description: 'ملاحظة على الصنف (اختياري)' },
              },
              required: ['qty'],
            },
          },
          payment_method: { type: 'string', enum: ['cash', 'card', 'split'], description: 'طريقة الدفع (الافتراضي cash)' },
          order_type: { type: 'string', enum: ['dine_in', 'takeaway'], description: 'محلي أو سفري (الافتراضي takeaway)' },
          table_number: { type: 'string', description: 'رقم الطاولة إذا كان محلي' },
          customer_name: { type: 'string', description: 'اسم العميل (اختياري)' },
          customer_phone: { type: 'string', description: 'رقم جوال العميل (اختياري)' },
          discount_mode: { type: 'string', enum: ['fixed', 'percent'] },
          discount_value: { type: 'number', description: 'قيمة الخصم (مبلغ أو نسبة)' },
          cash_received: { type: 'number', description: 'المبلغ المستلم نقداً إن ذُكر' },
          split_cash: { type: 'number', description: 'المبلغ النقدي في حالة الدفع المقسم' },
          notes: { type: 'string', description: 'ملاحظات الفاتورة' },
        },
        required: ['items'],
      },
    });

    tools.push({
      name: 'prepare_pos_cart',
      description: 'إضافة أصناف وبيانات طلب مباشرة إلى سلة الكاشير دون إصدار الفاتورة بعد، والانتقال لشاشة الكاشير.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                product_id: { type: 'string' },
                product_name: { type: 'string' },
                qty: { type: 'number' },
                item_note: { type: 'string' },
              },
              required: ['qty'],
            },
          },
          order_type: { type: 'string', enum: ['dine_in', 'takeaway'] },
          table_number: { type: 'string' },
          customer_name: { type: 'string' },
          customer_phone: { type: 'string' },
          payment_method: { type: 'string', enum: ['cash', 'card', 'split'] },
          discount_mode: { type: 'string', enum: ['fixed', 'percent'] },
          discount_value: { type: 'number' },
          notes: { type: 'string' },
          replace_cart: { type: 'boolean', description: 'مسح السلة الحالية قبل الإضافة (افتراضي true)' },
        },
        required: ['items'],
      },
    });
  }

  if (
    canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff) ||
    canViewReports(ctx) ||
    hasStaffPermission(ctx.staff, 'canSellCredit')
  ) {
    tools.push({
      name: 'get_credit_receivables',
      description:
        'عرض ملخص ذمم عملاء الجملة والآجل: إجمالي المستحق، المبالغ المتأخرة عن السداد، العملاء الذين تجاوزوا حد الائتمان، وقائمة أعلى المدينين.',
      parameters: {
        type: 'object',
        properties: {
          only_overdue: {
            type: 'boolean',
            description: 'عرض العملاء الذين لديهم فواتير متأخرة السداد فقط',
          },
          query: {
            type: 'string',
            description: 'بحث باسم عميل أو رقم جوال معين (اختياري)',
          },
        },
      },
    });
  }

  if (canViewReports(ctx)) {
    tools.push({
      name: 'get_break_even_report',
      description:
        'حساب نقطة التعادل اليومية والشهرية (Break-Even Point) وهامش المساهمة وقائمة الأرباح والخسائر الشهرية (P&L) مع حالة اليوم مقابل هدف التعادل.',
      parameters: {
        type: 'object',
        properties: {
          month: {
            type: 'string',
            description: 'الشهر بصيغة YYYY-MM (اتركه فارغاً للشهر الحالي)',
          },
        },
      },
    });
  }

  if (canManageExpenses(ctx)) {
    tools.push({
      name: 'record_expense',
      description: 'تجهيز تسجيل مصروف تشغيلي جديد (مثل كهرباء، إيجار، رواتب، تغليف، صيانة) مع تصنيفه ثابتاً أو متغيراً وبطاقة تأكيد للمستخدم.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'وصف أو عنوان المصروف' },
          amount: { type: 'number', description: 'المبلغ' },
          category: { type: 'string', description: 'التصنيف (مثل: إيجار، رواتب، كهرباء ومياه، تغليف وعبوات، توصيل وشحن، صيانة، مصروفات عامة)' },
          cost_type: { type: 'string', enum: ['fixed', 'variable'], description: 'نوع التكلفة: fixed للثابتة (إيجار/رواتب) أو variable للمتغيرة (كهرباء/تغليف/صيانة)' },
          expense_date: { type: 'string', description: 'التاريخ YYYY-MM-DD (افتراضي اليوم)' },
          notes: { type: 'string', description: 'ملاحظات إضافية' },
        },
        required: ['title', 'amount'],
      },
    });
  }

  if (canManageShift(ctx)) {
    tools.push({
      name: 'open_shift',
      description: 'تجهيز فتح وردية كاشير جديدة بالعهدة الافتتاحية مع بطاقة تأكيد للمستخدم.',
      parameters: {
        type: 'object',
        properties: {
          opening_cash: { type: 'number', description: 'العهدة النقدية الافتتاحية (افتراضي 0)' },
          notes: { type: 'string', description: 'ملاحظات فتح الوردية' },
        },
      },
    });
  }

  if (canManageCatalog(ctx)) {
    tools.push({
      name: 'toggle_product_availability',
      description: 'إيقاف أو تفعيل توفر صنف في المنيو والكاشير مع بطاقة تأكيد.',
      parameters: {
        type: 'object',
        properties: {
          product_id: { type: 'string' },
          product_name: { type: 'string' },
          available: { type: 'boolean', description: 'true للتفعيل و false للإيقاف' },
        },
        required: ['available'],
      },
    });
  }

  if (canViewReports(ctx) || canSellCredit(ctx) || canManagePurchases(ctx)) {
    tools.push({
      name: 'get_financial_position_and_aging',
      description:
        'عرض المركز المالي الموحّد لمعمل الحلويات: لك عند المحلات (ذمم العملاء)، عليك للموردين، صافي المركز (لك − عليك)، تقرير أعمار الديون (Aging 1-30 / 31-60 / +60 يوم)، دفتر حركة الخزينة والبنك، وتسوية ضريبة القيمة المضافة.',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'last_7_days', 'this_month', 'all_time'],
            description: 'فترة دفتر الخزينة وتسوية الضريبة (افتراضي this_month)',
          },
          from_date: { type: 'string', description: 'تاريخ بداية مخصص YYYY-MM-DD' },
          to_date: { type: 'string', description: 'تاريخ نهاية مخصص YYYY-MM-DD' },
        },
      },
    });
  }

  if (
    canViewReports(ctx) ||
    canSell(ctx) ||
    canManageCatalog(ctx) ||
    hasStaffPermission(ctx.staff, 'canViewKds')
  ) {
    tools.push({
      name: 'get_preorders_and_production',
      description:
        'الاستعلام عن حجوزات المناسبات (مطلوب تحضيره اليوم أو غداً والمبالغ المتبقية)، وطبخات الإنتاج اليومي وفاقد الفرن، والتنبؤ الذكي بكميات الإنتاج ونواقص الشراء.',
      parameters: {
        type: 'object',
        properties: {
          target_date: {
            type: 'string',
            description: 'التاريخ المستهدف YYYY-MM-DD (افتراضي غداً للتنبؤ واليوم للإنتاج)',
          },
        },
      },
    });
  }

  if (canSellCredit(ctx)) {
    tools.push({
      name: 'record_customer_payment',
      description:
        'تجهيز تسجيل سند قبض (تحصيل دفعة آجل) من عميل أو محل جملة مع بطاقة تأكيد للمستخدم.',
      parameters: {
        type: 'object',
        properties: {
          customer_query: { type: 'string', description: 'اسم العميل/المحل أو رقم جواله' },
          amount: { type: 'number', description: 'المبلغ المحصّل' },
          method: {
            type: 'string',
            enum: ['cash', 'card', 'transfer'],
            description: 'طريقة التحصيل: cash نقدي، card شبكة، transfer تحويل بنكي (افتراضي transfer)',
          },
          payment_date: { type: 'string', description: 'تاريخ السداد YYYY-MM-DD (افتراضي اليوم)' },
          reference_note: { type: 'string', description: 'بيان أو رقم الحوالة' },
        },
        required: ['customer_query', 'amount'],
      },
    });
  }

  if (canManagePurchases(ctx)) {
    tools.push({
      name: 'record_supplier_payment',
      description:
        'تجهيز تسجيل سند صرف عام لمورد (يوزّع تلقائياً FIFO على أقدم فواتيره المفتوحة) مع بطاقة تأكيد للمستخدم.',
      parameters: {
        type: 'object',
        properties: {
          supplier_query: { type: 'string', description: 'اسم المورد أو رقم جواله' },
          amount: { type: 'number', description: 'المبلغ المسدّد للمورد' },
          method: {
            type: 'string',
            enum: ['cash', 'transfer', 'card'],
            description: 'طريقة الصرف: transfer تحويل بنكي، cash نقدي، card بطاقة (افتراضي transfer)',
          },
          payment_date: { type: 'string', description: 'تاريخ الصرف YYYY-MM-DD (افتراضي اليوم)' },
          note: { type: 'string', description: 'بيان أو رقم الحوالة' },
        },
        required: ['supplier_query', 'amount'],
      },
    });
  }

  if (canSellCredit(ctx) || canManageCatalog(ctx) || canManagePurchases(ctx)) {
    tools.push({
      name: 'add_customer_or_supplier',
      description:
        'تجهيز إضافة عميل جملة/قطاعي جديد أو مورد جديد إلى الدليل مع حد الائتمان ومهلة السداد والرصيد الافتتاحي (ببطاقة تأكيد).',
      parameters: {
        type: 'object',
        properties: {
          party_kind: {
            type: 'string',
            enum: ['customer', 'supplier'],
            description: 'customer لإضافة عميل/محل أو supplier لإضافة مورد',
          },
          name: { type: 'string', description: 'اسم العميل أو المحل أو المورد' },
          phone: { type: 'string', description: 'رقم الجوال' },
          customer_type: {
            type: 'string',
            enum: ['wholesale', 'retail'],
            description: 'للعملاء فقط: wholesale محل جملة أو retail قطاعي (افتراضي wholesale)',
          },
          credit_enabled: { type: 'boolean', description: 'تفعيل البيع بالآجل للعميل (افتراضي true للجملة)' },
          credit_limit: { type: 'number', description: 'حد الائتمان (اختياري)' },
          payment_terms_days: { type: 'number', description: 'مهلة السداد بالأيام (مثلاً 14 أو 30)' },
          opening_balance: { type: 'number', description: 'رصيد افتتاحي منقول (اختياري)' },
          vat_number: { type: 'string', description: 'الرقم الضريبي (اختياري)' },
          notes: { type: 'string', description: 'ملاحظات إضافية' },
        },
        required: ['party_kind', 'name'],
      },
    });
  }

  if (canManageExpenses(ctx) || canManageCatalog(ctx) || canManagePurchases(ctx)) {
    tools.push({
      name: 'record_waste',
      description:
        'تجهيز تسجيل هالك أو تالف (مادة خام أو صنف جاهز) مع خصم المخزون اختيارياً وحساب التكلفة (ببطاقة تأكيد).',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['material', 'product'],
            description: 'material لمادة خام أو product لصنف جاهز',
          },
          item_name: { type: 'string', description: 'اسم المادة الخام أو الصنف' },
          qty: { type: 'number', description: 'الكمية الهالكة' },
          unit: { type: 'string', description: 'الوحدة (اختياري — تُؤخذ تلقائياً من المادة)' },
          unit_cost: { type: 'number', description: 'تكلفة الوحدة (اختياري — تُحسب تلقائياً)' },
          reason: {
            type: 'string',
            enum: ['expired', 'damaged', 'sampling', 'overproduction', 'other'],
            description: 'السبب: expired منتهي الصلاحية، damaged تالف/محروق، sampling تذوق/ضيافة، overproduction زيادة إنتاج، other أخرى',
          },
          waste_date: { type: 'string', description: 'تاريخ الهالك YYYY-MM-DD (افتراضي اليوم)' },
          deduct_stock: { type: 'boolean', description: 'خصم الكمية من رصيد المخزون تلقائياً (افتراضي true للمواد الخام)' },
          notes: { type: 'string', description: 'ملاحظات إضافية' },
        },
        required: ['item_name', 'qty'],
      },
    });
  }

  return tools;
}

function resolveItemsList(
  rawItems: unknown,
  products: Product[],
  decimals: number
): {
  resolvedItems: OrderItem[];
  unmatched: Array<{ requested: string; suggestions: string[] }>;
  warnings: string[];
} {
  const arr = Array.isArray(rawItems) ? rawItems : [];
  const resolvedItems: OrderItem[] = [];
  const unmatched: Array<{ requested: string; suggestions: string[] }> = [];
  const warnings: string[] = [];

  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawId = typeof rec.product_id === 'string' ? rec.product_id : '';
    const rawName = typeof rec.product_name === 'string' ? rec.product_name : '';
    const qty = Math.min(999, Math.max(1, Math.floor(Number(rec.qty) || 1)));
    const itemNote = typeof rec.item_note === 'string' ? rec.item_note.trim() : '';

    const { product, suggestions } = matchProductByQuery(products, rawId, rawName);
    if (!product) {
      unmatched.push({
        requested: rawName || rawId || 'صنف غير محدد',
        suggestions: suggestions.map((s) => `${s.name_ar} (${s.price})`),
      });
      continue;
    }
    if (!product.available) {
      warnings.push(`الصنف «${product.name_ar}» محدد حالياً كغير متوفر في المنيو.`);
    }

    const built = buildCustomizedOrderItem(product, [], [], itemNote, qty, decimals);
    const existingIdx = resolvedItems.findIndex((it) => it.cart_key === built.cart_key);
    if (existingIdx >= 0) {
      resolvedItems[existingIdx] = {
        ...resolvedItems[existingIdx],
        qty: resolvedItems[existingIdx].qty + built.qty,
      };
    } else {
      resolvedItems.push(built);
    }
  }

  return { resolvedItems, unmatched, warnings };
}

/** Keeps the assistant's profit figures equal to the dashboard, which deducts card fees */
async function includeCardFees(
  tenant: Tenant,
  branchId: string,
  orders: Order[],
  recordedExpenses: Expense[]
): Promise<Expense[]> {
  return withCardFees(recordedExpenses, {
    tenant,
    orders,
    customerPayments: await db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
    branchId,
    decimals: getCurrencyInfo(tenant.currency_code).decimals,
  });
}

export async function executeAiToolCall(
  call: AiToolCall,
  ctx: AiExecutionContext
): Promise<AiToolExecutionOutcome> {
  const args = call.arguments || {};
  const { tenant, branch } = ctx;
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const todayIso = toLocalDateIso();

  switch (call.name) {
    case 'search_products': {
      const products = await db.products.where('tenant_id').equals(tenant.id).toArray();
      const categories = await db.categories.where('tenant_id').equals(tenant.id).toArray();
      const catMap = new Map(categories.map((c) => [c.id, c.name_ar]));
      const query = normalizeArabicSearch(String(args.query || ''));
      const onlyAvail = Boolean(args.only_available);

      const filtered = products.filter((p) => {
        if (onlyAvail && !p.available) return false;
        if (!query) return true;
        const catName = catMap.get(p.category_id) || '';
        return (
          normalizeArabicSearch(p.name_ar).includes(query) ||
          normalizeArabicSearch(p.name_en).includes(query) ||
          normalizeArabicSearch(catName).includes(query) ||
          (p.barcode && normalizeArabicSearch(p.barcode).includes(query))
        );
      });

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          total_matches: filtered.length,
          products: filtered.slice(0, 25).map((p) => ({
            id: p.id,
            name_ar: p.name_ar,
            name_en: p.name_en,
            category: catMap.get(p.category_id) || '',
            price: p.price,
            available: p.available,
            barcode: p.barcode || '',
          })),
        },
      };
    }

    case 'get_sales_summary': {
      const fullReports = canViewReports(ctx);
      if (!fullReports && !canSell(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على بيانات المبيعات.' },
        };
      }

      const range = resolvePeriodRange(args.period, args.from_date, args.to_date);
      const [allOrders, allReturns, recordedExpenses, allPurchases] = await Promise.all([
        db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.expenses.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.purchases.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
      ]);
      const allExpenses = await includeCardFees(tenant, branch.id, allOrders, recordedExpenses);

      const orders = allOrders.filter((o) => isDateInRange(o.created_at, range));
      const creditNotes = allReturns.filter((r) => isDateInRange(r.created_at, range));
      const expenses = allExpenses.filter((e) => isDateInRange(e.expense_date, range));
      const purchases = allPurchases.filter((p) => isDateInRange(p.purchase_date, range));

      const kpis = computeManagementKpis({
        orders,
        creditNotes,
        expenses,
        purchasesInPeriod: purchases,
        allPurchasesForCashflow: allPurchases,
        isDateInPeriod: (d) => isDateInRange(d, range),
        decimals: dec,
      });

      let cashSales = 0;
      let cardSales = 0;
      let creditSales = 0;
      const itemSalesMap = new Map<string, { name: string; qty: number; revenue: number }>();
      for (const o of orders) {
        if (o.payment_method === 'credit') {
          cashSales = roundMoney(cashSales + (Number(o.cash_paid) || 0), dec);
          cardSales = roundMoney(cardSales + (Number(o.card_paid) || 0), dec);
          creditSales = roundMoney(creditSales + getOrderCreditPortion(o, dec), dec);
        } else if (o.payment_method === 'split') {
          cashSales = roundMoney(cashSales + (Number(o.cash_paid) || 0), dec);
          cardSales = roundMoney(cardSales + (Number(o.card_paid) || 0), dec);
        } else if (o.payment_method === 'cash') {
          cashSales = roundMoney(cashSales + (Number(o.total) || 0), dec);
        } else {
          cardSales = roundMoney(cardSales + (Number(o.total) || 0), dec);
        }
        for (const it of o.items || []) {
          const cur = itemSalesMap.get(it.product_id) || {
            name: it.name_ar,
            qty: 0,
            revenue: 0,
          };
          cur.qty += Number(it.qty) || 0;
          cur.revenue = roundMoney(cur.revenue + (Number(it.unit_price) || 0) * (Number(it.qty) || 0), dec);
          itemSalesMap.set(it.product_id, cur);
        }
      }

      const topProducts = Array.from(itemSalesMap.values())
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 8);

      const summary: Record<string, unknown> = {
        ok: true,
        period: range.label,
        currency: tenant.currency_symbol,
        orders_count: orders.length,
        returns_count: creditNotes.length,
        gross_collections_with_vat: kpis.grossCollectionsWithVat,
        total_returns_with_vat: kpis.totalReturnsWithVat,
        net_sales_ex_vat: kpis.netSalesExVat,
        output_vat: kpis.outputVat,
        cash_sales: cashSales,
        card_sales: cardSales,
        credit_sales: creditSales,
        avg_invoice: kpis.avgTicketWithVat,
        total_pieces_sold: kpis.totalPiecesSold,
        top_products: topProducts,
      };

      if (fullReports) {
        summary.total_cogs = kpis.totalCogs;
        summary.gross_profit = kpis.grossProductProfit;
        summary.total_expenses = kpis.totalExpenses;
        summary.net_profit = kpis.netProfit;
        summary.profit_margin_pct = kpis.profitMarginPct;
        summary.purchases_total = kpis.periodPurchasesTotal;
        summary.purchases_remaining_unpaid = kpis.periodPurchasesRemaining;
        summary.input_vat = kpis.inputVat;
        summary.net_vat_due = kpis.netVatDue;
        summary.net_operating_cashflow = kpis.netOperatingCashflow;
      } else {
        summary.note = 'الأرباح والمصروفات مخفية لعدم وجود صلاحية التقارير المالية (canViewReports).';
      }

      return { toolName: call.name, resultForModel: summary };
    }

    case 'generate_account_statement': {
      const kind = String(args.statement_type || 'financial') as StatementKind;
      const query = String(args.query || '').trim();
      const todayIso = toLocalDateIso();
      const nowIso = new Date().toISOString();

      if (kind === 'financial') {
        if (!canViewReports(ctx)) {
          return {
            toolName: call.name,
            resultForModel: {
              ok: false,
              error: 'إصدار كشف الحساب المالي العام يتطلب صلاحية عرض التقارير والأرباح.',
            },
          };
        }
        const range = resolvePeriodRange(args.period || 'this_month', args.from_date, args.to_date);
        const [allOrders, allReturns, recordedExpenses, allPurchases] = await Promise.all([
          db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.expenses.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.purchases.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        ]);
        const allExpenses = await includeCardFees(tenant, branch.id, allOrders, recordedExpenses);
        const orders = allOrders.filter((o) => isDateInRange(o.created_at, range));
        const creditNotes = allReturns.filter((r) => isDateInRange(r.created_at, range));
        const expenses = allExpenses.filter((e) => isDateInRange(e.expense_date, range));
        const purchases = allPurchases.filter((p) => isDateInRange(p.purchase_date, range));

        const kpis = computeManagementKpis({
          orders,
          creditNotes,
          expenses,
          purchasesInPeriod: purchases,
          allPurchasesForCashflow: allPurchases,
          isDateInPeriod: (d) => isDateInRange(d, range),
          decimals: dec,
        });

        // Build chronological ledger of financial movements
        const rawEntries: Array<{ sortKey: string; row: StatementLedgerRow; delta: number }> = [];
        for (const o of orders) {
          rawEntries.push({
            sortKey: o.created_at,
            delta: Number(o.total) || 0,
            row: {
              date: formatDateTime(o.created_at),
              ref: o.invoice_number,
              description: `فاتورة مبيعات (${o.payment_method === 'cash' ? 'نقدي' : o.payment_method === 'card' ? 'شبكة' : 'مقسم'})${o.customer_name ? ` — ${o.customer_name}` : ''}`,
              credit: roundMoney(o.total, dec),
              debit: null,
            },
          });
        }
        for (const r of creditNotes) {
          rawEntries.push({
            sortKey: r.created_at,
            delta: -(Number(r.total) || 0),
            row: {
              date: formatDateTime(r.created_at),
              ref: r.credit_note_number,
              description: `إشعار دائن / مرتجع (${r.original_invoice_number})`,
              debit: roundMoney(r.total, dec),
              credit: null,
            },
          });
        }
        for (const e of expenses) {
          rawEntries.push({
            sortKey: `${e.expense_date}T12:00:00`,
            delta: -(Number(e.amount) || 0),
            row: {
              date: e.expense_date,
              ref: 'EXP',
              description: `مصروف: ${e.title} (${e.category})`,
              debit: roundMoney(e.amount, dec),
              credit: null,
            },
          });
        }
        for (const p of purchases) {
          rawEntries.push({
            sortKey: `${p.purchase_date}T12:00:00`,
            delta: -(Number(p.paid_amount) || 0),
            row: {
              date: p.purchase_date,
              ref: p.reference_number,
              description: `مشتريات من ${p.supplier_name} (مسدد ${fmt(p.paid_amount)} من ${fmt(p.total)})`,
              debit: roundMoney(p.paid_amount, dec),
              credit: null,
            },
          });
        }

        rawEntries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        let running = 0;
        const rows: StatementLedgerRow[] = rawEntries.map((entry) => {
          running = roundMoney(running + entry.delta, dec);
          return { ...entry.row, balance: running };
        });

        const statement: AccountStatementDocument = {
          id: `stmt_fin_${Date.now()}`,
          kind: 'financial',
          title: 'كشف الحساب المالي للمنشأة',
          subtitle: `${tenant.name_ar} — ${branch.name}`,
          periodLabel: range.label,
          generatedAt: nowIso,
          tenantName: tenant.name_ar,
          branchName: branch.name,
          currencyCode: tenant.currency_code,
          currencySymbol: tenant.currency_symbol,
          metrics: [
            { label: 'صافي التحصيل (شامل الضريبة)', value: fmt(kpis.grossCollectionsWithVat), tone: 'positive' },
            { label: 'صافي المبيعات (قبل الضريبة)', value: fmt(kpis.netSalesExVat) },
            { label: 'المصروفات التشغيلية', value: fmt(kpis.totalExpenses), tone: 'negative' },
            { label: 'إجمالي المشتريات', value: fmt(kpis.periodPurchasesTotal) },
            { label: 'صافي الضريبة المستحقة', value: fmt(kpis.netVatDue), tone: 'accent' },
            {
              label: 'صافي الربح التقديري',
              value: `${fmt(kpis.netProfit)} (${kpis.profitMarginPct}%)`,
              tone: kpis.netProfit >= 0 ? 'positive' : 'negative',
            },
          ],
          rows,
          csvFilename: `كشف-حساب-مالي-${todayIso}.csv`,
          csvHeaders: ['التاريخ', 'المرجع', 'البيان', 'مدين (صرف)', 'دائن (إيراد)', 'الرصيد التراكمي'],
          csvRows: rows.map((r) => [
            r.date,
            r.ref,
            r.description,
            r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
            r.credit != null ? formatAmountNumber(r.credit, tenant.currency_code) : '',
            r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
          ]),
        };

        return {
          toolName: call.name,
          statement,
          resultForModel: {
            ok: true,
            statement_ready: true,
            title: statement.title,
            period: range.label,
            rows_count: rows.length,
            gross_collections: kpis.grossCollectionsWithVat,
            net_sales_ex_vat: kpis.netSalesExVat,
            total_expenses: kpis.totalExpenses,
            purchases_total: kpis.periodPurchasesTotal,
            net_vat_due: kpis.netVatDue,
            net_profit: kpis.netProfit,
          },
        };
      }

      if (kind === 'customer') {
        if (!canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff)) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'ليس لديك صلاحية عرض كشوف حسابات العملاء.' },
          };
        }
        if (!query) {
          return {
            toolName: call.name,
            resultForModel: {
              ok: false,
              error: 'يرجى تحديد اسم العميل أو رقم جواله لإصدار كشف الحساب.',
            },
          };
        }
        const range = resolvePeriodRange(args.period || 'all_time', args.from_date, args.to_date);
        const [allCustomers, allOrders, allReturns, allCustomerPayments] = await Promise.all([
          db.customers.where('tenant_id').equals(tenant.id).toArray(),
          db.orders.where('tenant_id').equals(tenant.id).toArray(),
          db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
          db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
        ]);

        const normQ = normalizeArabicSearch(query);
        const phoneQ = normalizePhoneKey(query);

        const matchedCustomer = allCustomers.find((c) => {
          if (normalizeArabicSearch(c.name).includes(normQ)) return true;
          if (phoneQ && normalizePhoneKey(c.phone).includes(phoneQ)) return true;
          return false;
        });

        const targetPhoneKey = matchedCustomer?.phone
          ? normalizePhoneKey(matchedCustomer.phone)
          : phoneQ;
        const targetNameNorm = matchedCustomer?.name
          ? normalizeArabicSearch(matchedCustomer.name)
          : normQ;

        const custOrders = allOrders
          .filter((o) => {
            if (!isDateInRange(o.created_at, range)) return false;
            if (matchedCustomer && o.customer_id === matchedCustomer.id) return true;
            const op = normalizePhoneKey(o.customer_phone || '');
            const on = normalizeArabicSearch(o.customer_name || '');
            if (targetPhoneKey && op && (op === targetPhoneKey || op.includes(targetPhoneKey))) return true;
            if (targetNameNorm && on && on.includes(targetNameNorm)) return true;
            return false;
          })
          .sort((a, b) => a.created_at.localeCompare(b.created_at));

        if (!matchedCustomer && custOrders.length === 0) {
          return {
            toolName: call.name,
            resultForModel: {
              ok: false,
              error: `لم يتم العثور على عميل أو فواتير مطابقة لـ «${query}».`,
              available_customers_sample: allCustomers.slice(0, 8).map((c) => ({
                name: c.name,
                phone: c.phone,
              })),
            },
          };
        }

        // If this is a wholesale/credit customer or has credit invoices/payments, issue the full debit/credit ledger statement
        const hasCreditLedger = Boolean(
          matchedCustomer &&
            (matchedCustomer.credit_enabled ||
              (Number(matchedCustomer.opening_balance) || 0) > 0 ||
              allCustomerPayments.some((p) => p.customer_id === matchedCustomer.id) ||
              custOrders.some((o) => getOrderCreditPortion(o, dec) > 0))
        );
        if (matchedCustomer && hasCreditLedger) {
          const statement = buildCustomerCreditStatementDocument({
            tenant,
            branchName: branch.name,
            customer: matchedCustomer,
            orders: custOrders,
            creditNotes: allReturns,
            payments: allCustomerPayments.filter((p) => isDateInRange(p.payment_date, range)),
          });
          const summary = computeCustomerBalanceSummary({
            customer: matchedCustomer,
            orders: custOrders,
            creditNotes: allReturns,
            payments: allCustomerPayments.filter((p) => isDateInRange(p.payment_date, range)),
            decimals: dec,
          });
          return {
            toolName: call.name,
            statement,
            resultForModel: {
              ok: true,
              statement_ready: true,
              customer: matchedCustomer.name,
              customer_type: matchedCustomer.customer_type || 'retail',
              phone: matchedCustomer.phone,
              credit_enabled: Boolean(matchedCustomer.credit_enabled),
              credit_invoiced: summary.totalCreditInvoiced,
              total_collected: summary.totalCollected,
              current_balance: summary.currentBalance,
              overdue_amount: summary.overdueAmount,
              credit_limit: summary.creditLimit,
            },
          };
        }

        const orderIds = new Set(custOrders.map((o) => o.id));
        const custReturns = allReturns
          .filter((r) => orderIds.has(r.original_order_id))
          .sort((a, b) => a.created_at.localeCompare(b.created_at));

        const subjectName =
          matchedCustomer?.name || custOrders.find((o) => o.customer_name)?.customer_name || query;
        const subjectPhone =
          matchedCustomer?.phone || custOrders.find((o) => o.customer_phone)?.customer_phone || '';

        const totalOrdersSum = roundMoney(
          custOrders.reduce((s, o) => s + (Number(o.total) || 0), 0),
          dec
        );
        const totalReturnsSum = roundMoney(
          custReturns.reduce((s, r) => s + (Number(r.total) || 0), 0),
          dec
        );
        const netSpent = roundMoney(Math.max(0, totalOrdersSum - totalReturnsSum), dec);

        const entries: Array<{ sortKey: string; row: StatementLedgerRow; delta: number }> = [];
        for (const o of custOrders) {
          const itemsSummary = (o.items || [])
            .slice(0, 3)
            .map((i) => `${i.name_ar} ×${i.qty}`)
            .join('، ');
          entries.push({
            sortKey: o.created_at,
            delta: Number(o.total) || 0,
            row: {
              date: formatDateTime(o.created_at),
              ref: o.invoice_number,
              description: `فاتورة (${o.payment_method === 'cash' ? 'نقدي' : o.payment_method === 'card' ? 'شبكة' : 'مقسم'}): ${itemsSummary}${(o.items || []).length > 3 ? ' ...' : ''}`,
              debit: roundMoney(o.total, dec),
              credit: null,
            },
          });
        }
        for (const r of custReturns) {
          entries.push({
            sortKey: r.created_at,
            delta: -(Number(r.total) || 0),
            row: {
              date: formatDateTime(r.created_at),
              ref: r.credit_note_number,
              description: `مرتجع على فاتورة ${r.original_invoice_number} — ${r.reason || 'مرتجع'}`,
              debit: null,
              credit: roundMoney(r.total, dec),
            },
          });
        }
        entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        let running = 0;
        const rows: StatementLedgerRow[] = entries.map((e) => {
          running = roundMoney(running + e.delta, dec);
          return { ...e.row, balance: running };
        });

        const statement: AccountStatementDocument = {
          id: `stmt_cust_${Date.now()}`,
          kind: 'customer',
          title: `كشف حساب عميل — ${subjectName}`,
          subtitle: `${tenant.name_ar} — ${branch.name}`,
          periodLabel: range.label,
          generatedAt: nowIso,
          tenantName: tenant.name_ar,
          branchName: branch.name,
          currencyCode: tenant.currency_code,
          currencySymbol: tenant.currency_symbol,
          subjectName,
          subjectPhone,
          subjectMeta: matchedCustomer ? `نقاط الولاء: ${matchedCustomer.loyalty_points} نقطة` : undefined,
          metrics: [
            { label: 'عدد الفواتير', value: String(custOrders.length) },
            { label: 'إجمالي المشتريات', value: fmt(totalOrdersSum) },
            { label: 'إجمالي المرتجعات', value: fmt(totalReturnsSum), tone: totalReturnsSum > 0 ? 'negative' : 'default' },
            { label: 'صافي حساب العميل', value: fmt(netSpent), tone: 'positive' },
            ...(matchedCustomer
              ? [{ label: 'رصيد نقاط الولاء', value: `${matchedCustomer.loyalty_points} نقطة`, tone: 'accent' as const }]
              : []),
          ],
          rows,
          csvFilename: `كشف-حساب-عميل-${todayIso}.csv`,
          csvHeaders: ['التاريخ', 'رقم المستند', 'البيان', 'فاتورة', 'مرتجع', 'الصافي التراكمي'],
          csvRows: rows.map((r) => [
            r.date,
            r.ref,
            r.description,
            r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
            r.credit != null ? formatAmountNumber(r.credit, tenant.currency_code) : '',
            r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
          ]),
        };

        return {
          toolName: call.name,
          statement,
          resultForModel: {
            ok: true,
            statement_ready: true,
            customer: subjectName,
            phone: subjectPhone,
            orders_count: custOrders.length,
            total_orders: totalOrdersSum,
            total_returns: totalReturnsSum,
            net_spent: netSpent,
            loyalty_points: matchedCustomer?.loyalty_points ?? 0,
          },
        };
      }

      if (kind === 'supplier') {
        if (!canViewReports(ctx) && !hasStaffPermission(ctx.staff, 'canManagePurchases')) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'ليس لديك صلاحية عرض كشوف حسابات الموردين.' },
          };
        }
        if (!query) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'يرجى تحديد اسم المورد أو جواله لإصدار كشف الحساب.' },
          };
        }
        const range = resolvePeriodRange(args.period || 'all_time', args.from_date, args.to_date);
        const [allSuppliers, allPurchases] = await Promise.all([
          db.suppliers.where('tenant_id').equals(tenant.id).toArray(),
          db.purchases.where('tenant_id').equals(tenant.id).toArray(),
        ]);

        const normQ = normalizeArabicSearch(query);
        const phoneQ = normalizePhoneKey(query);
        const matchedSup = allSuppliers.find(
          (s) =>
            normalizeArabicSearch(s.name).includes(normQ) ||
            (phoneQ && normalizePhoneKey(s.phone).includes(phoneQ))
        );

        const supPurchases = allPurchases
          .filter((p) => {
            if (!isDateInRange(p.purchase_date, range)) return false;
            if (matchedSup && p.supplier_id === matchedSup.id) return true;
            if (normalizeArabicSearch(p.supplier_name).includes(normQ)) return true;
            return false;
          })
          .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date));

        if (!matchedSup && supPurchases.length === 0) {
          return {
            toolName: call.name,
            resultForModel: {
              ok: false,
              error: `لم يتم العثور على مورد أو فواتير مشتريات مطابقة لـ «${query}».`,
              available_suppliers_sample: allSuppliers.slice(0, 8).map((s) => s.name),
            },
          };
        }

        if (matchedSup) {
          const summary = computeSupplierBalanceSummary({
            supplier: matchedSup,
            purchases: supPurchases,
            decimals: dec,
            todayIso,
          });
          const statement = buildSupplierStatementDocument({
            supplier: matchedSup,
            purchases: supPurchases,
            tenant,
            branchName: branch.name,
            fromDate: range.fromIso !== '2000-01-01' ? range.fromIso : undefined,
            toDate: range.toIso !== '2099-12-31' ? range.toIso : undefined,
          });
          return {
            toolName: call.name,
            statement,
            resultForModel: {
              ok: true,
              statement_ready: true,
              supplier: matchedSup.name,
              opening_balance: summary.openingBalance,
              purchases_count: summary.totalInvoicesCount,
              total_purchases: summary.totalInvoiced,
              total_paid: summary.totalPaid,
              remaining_balance: summary.currentBalance,
              overdue_amount: summary.overdueAmount,
              overdue_invoices_count: summary.overdueInvoicesCount,
            },
          };
        }

        const subjectName = supPurchases[0]?.supplier_name || query;
        const totalPur = roundMoney(supPurchases.reduce((s, p) => s + (Number(p.total) || 0), 0), dec);
        const totalPaid = roundMoney(supPurchases.reduce((s, p) => s + (Number(p.paid_amount) || 0), 0), dec);
        const totalRemaining = roundMoney(supPurchases.reduce((s, p) => s + (Number(p.remaining_amount) || 0), 0), dec);

        const entries: Array<{ sortKey: string; row: StatementLedgerRow; delta: number }> = [];
        for (const p of supPurchases) {
          entries.push({
            sortKey: `${p.purchase_date}T09:00:00`,
            delta: Number(p.total) || 0,
            row: {
              date: p.purchase_date,
              ref: p.reference_number,
              description: `فاتورة مشتريات (${p.category || 'عام'}) — ${(p.items || []).length} بند`,
              debit: roundMoney(p.total, dec),
              credit: null,
            },
          });
          for (const pay of p.payments || []) {
            entries.push({
              sortKey: `${pay.date}T15:00:00`,
              delta: -(Number(pay.amount) || 0),
              row: {
                date: pay.date,
                ref: p.reference_number,
                description: `دفعة سداد (${pay.method === 'cash' ? 'نقدي' : pay.method === 'transfer' ? 'تحويل' : 'بطاقة'})${pay.note ? ` — ${pay.note}` : ''}`,
                debit: null,
                credit: roundMoney(pay.amount, dec),
              },
            });
          }
        }
        entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        let running = 0;
        const rows: StatementLedgerRow[] = entries.map((e) => {
          running = roundMoney(running + e.delta, dec);
          return { ...e.row, balance: running };
        });

        const statement: AccountStatementDocument = {
          id: `stmt_sup_${Date.now()}`,
          kind: 'supplier',
          title: `كشف حساب مورد — ${subjectName}`,
          subtitle: `${tenant.name_ar} — ${branch.name}`,
          periodLabel: range.label,
          generatedAt: nowIso,
          tenantName: tenant.name_ar,
          branchName: branch.name,
          currencyCode: tenant.currency_code,
          currencySymbol: tenant.currency_symbol,
          subjectName,
          subjectPhone: '',
          metrics: [
            { label: 'عدد فواتير المشتريات', value: String(supPurchases.length) },
            { label: 'إجمالي المشتريات', value: fmt(totalPur) },
            { label: 'إجمالي المسدد', value: fmt(totalPaid), tone: 'positive' },
            { label: 'الرصيد الآجل المتبقي', value: fmt(totalRemaining), tone: totalRemaining > 0 ? 'negative' : 'positive' },
          ],
          rows,
          csvFilename: `كشف-حساب-مورد-${todayIso}.csv`,
          csvHeaders: ['التاريخ', 'المرجع', 'البيان', 'قيمة الفاتورة', 'الدفعة المسددة', 'الرصيد المتبقي'],
          csvRows: rows.map((r) => [
            r.date,
            r.ref,
            r.description,
            r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
            r.credit != null ? formatAmountNumber(r.credit, tenant.currency_code) : '',
            r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
          ]),
        };

        return {
          toolName: call.name,
          statement,
          resultForModel: {
            ok: true,
            statement_ready: true,
            supplier: subjectName,
            purchases_count: supPurchases.length,
            total_purchases: totalPur,
            total_paid: totalPaid,
            remaining_balance: totalRemaining,
          },
        };
      }

      if (kind === 'table') {
        if (!canSell(ctx) && !canManageShift(ctx)) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'ليس لديك صلاحية عرض كشف حساب الطاولات.' },
          };
        }
        const openTabs = await db.table_tabs
          .where('[tenant_id+branch_id+status]')
          .equals([tenant.id, branch.id, 'open'])
          .toArray();

        if (openTabs.length === 0) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'لا توجد أي طاولات مفتوحة حالياً في هذا الفرع.' },
          };
        }

        const normTable = normalizeArabicSearch(query).replace(/^(طاولة|طاوله|table|#)\s*/i, '');
        const matchedTab =
          (normTable
            ? openTabs.find((t) => normalizeArabicSearch(t.table_number) === normTable) ||
              openTabs.find((t) => normalizeArabicSearch(t.table_number).includes(normTable))
            : openTabs.length === 1
              ? openTabs[0]
              : undefined) || null;

        if (!matchedTab) {
          return {
            toolName: call.name,
            resultForModel: {
              ok: false,
              error: `يرجى تحديد رقم الطاولة من الطاولات المفتوحة حالياً.`,
              open_tables: openTabs.map((t) => ({
                table_number: t.table_number,
                items_count: (t.items || []).reduce((s, i) => s + i.qty, 0),
                customer_name: t.customer_name || '',
              })),
            },
          };
        }

        const totals = computeOrderTotals({
          items: matchedTab.items || [],
          discountMode: matchedTab.discount_mode === 'percent' ? 'percent' : 'fixed',
          discountValue: Number(matchedTab.discount_input) || 0,
          couponDiscount: 0,
          loyaltyDiscount: 0,
          vatMode: tenant.vat_mode,
          vatRate: tenant.vat_rate,
          decimals: dec,
        });

        const rows: StatementLedgerRow[] = (matchedTab.items || []).map((it, idx) => ({
          date: `#${idx + 1}`,
          ref: `×${it.qty}`,
          description: `${it.name_ar}${it.item_note ? ` (${it.item_note})` : ''}`,
          debit: roundMoney(it.unit_price, dec),
          balance: roundMoney(it.unit_price * it.qty, dec),
        }));

        const statement: AccountStatementDocument = {
          id: `stmt_tbl_${Date.now()}`,
          kind: 'table',
          title: `كشف حساب مبدئي — طاولة ${matchedTab.table_number}`,
          subtitle: 'مسودة حساب للعميل قبل السداد — ليست فاتورة ضريبية',
          periodLabel: `فُتحت في ${formatDateTime(matchedTab.opened_at)}`,
          generatedAt: nowIso,
          tenantName: tenant.name_ar,
          branchName: branch.name,
          currencyCode: tenant.currency_code,
          currencySymbol: tenant.currency_symbol,
          subjectName: matchedTab.customer_name || `طاولة ${matchedTab.table_number}`,
          subjectPhone: matchedTab.customer_phone || '',
          metrics: [
            { label: 'المجموع الفرعي', value: fmt(totals.rawSubtotal) },
            ...(totals.totalDiscount > 0
              ? [{ label: 'الخصم', value: `-${fmt(totals.totalDiscount)}`, tone: 'accent' as const }]
              : []),
            { label: `الضريبة (${tenant.vat_rate}%)`, value: fmt(totals.vatAmount) },
            { label: 'الإجمالي المستحق', value: fmt(totals.grandTotal), tone: 'positive' },
          ],
          rows,
          csvFilename: `كشف-طاولة-${matchedTab.table_number}-${todayIso}.csv`,
          csvHeaders: ['#', 'الكمية', 'الصنف', 'سعر الوحدة', 'الإجمالي'],
          csvRows: rows.map((r) => [
            r.date,
            r.ref,
            r.description,
            r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
            r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
          ]),
        };

        return {
          toolName: call.name,
          statement,
          resultForModel: {
            ok: true,
            statement_ready: true,
            table_number: matchedTab.table_number,
            items_count: (matchedTab.items || []).reduce((s, i) => s + i.qty, 0),
            grand_total: totals.grandTotal,
            vat_amount: totals.vatAmount,
          },
        };
      }

      return {
        toolName: call.name,
        resultForModel: { ok: false, error: 'نوع كشف الحساب غير مدعوم.' },
      };
    }

    case 'get_invoices': {
      if (!canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على الفواتير.' },
        };
      }
      const range = resolvePeriodRange(args.period || 'this_month');
      const query = normalizeArabicSearch(String(args.query || ''));
      const phoneQ = normalizePhoneKey(String(args.query || ''));
      const payFilter = String(args.payment_method || 'all').toLowerCase();
      const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 8)));

      const allOrders = await db.orders
        .where('[tenant_id+branch_id]')
        .equals([tenant.id, branch.id])
        .toArray();

      const matched = allOrders
        .filter((o) => {
          if (!isDateInRange(o.created_at, range)) return false;
          if (payFilter !== 'all' && o.payment_method !== payFilter) return false;
          if (!query) return true;
          if (normalizeArabicSearch(o.invoice_number).includes(query)) return true;
          if (normalizeArabicSearch(o.customer_name || '').includes(query)) return true;
          if (phoneQ && normalizePhoneKey(o.customer_phone || '').includes(phoneQ)) return true;
          return false;
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

      const slice = matched.slice(0, limit);
      return {
        toolName: call.name,
        invoices: slice,
        resultForModel: {
          ok: true,
          total_found: matched.length,
          showing: slice.length,
          invoices: slice.map((o) => ({
            invoice_number: o.invoice_number,
            created_at: formatDateTime(o.created_at),
            total: o.total,
            payment_method: o.payment_method,
            customer_name: o.customer_name || '',
            items_count: (o.items || []).reduce((s, i) => s + i.qty, 0),
          })),
        },
      };
    }

    case 'get_inventory_status': {
      if (!canStaffAccessSection('kds', ctx.isSuperAdmin, ctx.staff) && !canViewReports(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على المخزون.' },
        };
      }
      const [mats, products] = await Promise.all([
        db.raw_materials.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.products.where('tenant_id').equals(tenant.id).toArray(),
      ]);
      const lowOnly = Boolean(args.low_stock_only);
      const q = normalizeArabicSearch(String(args.query || ''));

      const filtered = mats.filter((m) => {
        if (lowOnly && m.current_stock > m.min_threshold) return false;
        if (q && !normalizeArabicSearch(m.name).includes(q)) return false;
        return true;
      });
      const lowStock = mats.filter((m) => m.current_stock <= m.min_threshold);
      const unavailableProducts = products.filter((p) => !p.available);
      const totalStockValue = roundMoney(
        mats.reduce((s, m) => s + Math.max(0, m.current_stock) * (Number(m.unit_cost) || 0), 0),
        dec
      );

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          total_materials: mats.length,
          low_stock_count: lowStock.length,
          total_stock_value: totalStockValue,
          unavailable_products_count: unavailableProducts.length,
          unavailable_products: unavailableProducts.slice(0, 10).map((p) => p.name_ar),
          materials: filtered.slice(0, 25).map((m) => ({
            name: m.name,
            current_stock: m.current_stock,
            min_threshold: m.min_threshold,
            unit: m.unit,
            is_low: m.current_stock <= m.min_threshold,
          })),
        },
      };
    }

    case 'get_shift_status': {
      const [shifts, orders, returns, custPayments] = await Promise.all([
        db.shifts.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.customer_payments.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
      ]);
      shifts.sort((a, b) => b.opened_at.localeCompare(a.opened_at));
      const openShift = shifts.find((s) => s.status === 'open') || null;
      const openMetrics = openShift
        ? computeShiftMetrics(openShift, orders, returns, dec, custPayments)
        : null;

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          has_open_shift: Boolean(openShift),
          open_shift: openShift
            ? {
                shift_number: openShift.shift_number,
                opened_by: openShift.opened_by_name,
                opened_at: formatDateTime(openShift.opened_at),
                opening_cash: openMetrics?.opening_cash,
                orders_count: openMetrics?.orders_count,
                cash_sales: openMetrics?.cash_sales,
                card_sales: openMetrics?.card_sales,
                credit_sales: openMetrics?.credit_sales ?? 0,
                credit_cash_collections: openMetrics?.credit_cash_collections ?? 0,
                net_sales_with_vat: openMetrics?.net_sales_with_vat,
                expected_cash_in_drawer: openMetrics?.expected_cash,
              }
            : null,
          recent_closed_shifts: shifts
            .filter((s) => s.status === 'closed')
            .slice(0, 3)
            .map((s) => ({
              shift_number: s.shift_number,
              closed_at: formatDateTime(s.closed_at),
              net_sales: s.z_snapshot?.net_sales_with_vat ?? 0,
              expected_cash: s.expected_cash,
              actual_cash: s.actual_cash,
              variance: s.variance,
            })),
        },
      };
    }

    case 'get_customers_and_suppliers': {
      const entity = String(args.entity || 'customers');
      const q = normalizeArabicSearch(String(args.query || ''));
      const phoneQ = normalizePhoneKey(String(args.query || ''));

      if (entity === 'suppliers') {
        if (!canViewReports(ctx) && !hasStaffPermission(ctx.staff, 'canManagePurchases')) {
          return {
            toolName: call.name,
            resultForModel: { ok: false, error: 'ليس لديك صلاحية عرض الموردين.' },
          };
        }
        const [suppliers, purchases] = await Promise.all([
          db.suppliers.where('tenant_id').equals(tenant.id).toArray(),
          db.purchases.where('tenant_id').equals(tenant.id).toArray(),
        ]);
        const filtered = suppliers.filter(
          (s) =>
            !q ||
            normalizeArabicSearch(s.name).includes(q) ||
            (phoneQ && normalizePhoneKey(s.phone).includes(phoneQ))
        );
        return {
          toolName: call.name,
          resultForModel: {
            ok: true,
            total: filtered.length,
            suppliers: filtered.slice(0, 15).map((s) => {
              const supPurs = purchases.filter((p) => p.supplier_id === s.id);
              const remaining = roundMoney(
                supPurs.reduce((sum, p) => sum + (Number(p.remaining_amount) || 0), 0),
                dec
              );
              return { name: s.name, phone: s.phone, remaining_unpaid: remaining, invoices_count: supPurs.length };
            }),
          },
        };
      }

      const [customers, allOrders, allReturns, allCustPayments] = await Promise.all([
        db.customers.where('tenant_id').equals(tenant.id).toArray(),
        db.orders.where('tenant_id').equals(tenant.id).toArray(),
        db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
        db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
      ]);
      const filtered = customers
        .filter(
          (c) =>
            !q ||
            normalizeArabicSearch(c.name).includes(q) ||
            (phoneQ && normalizePhoneKey(c.phone).includes(phoneQ))
        )
        .sort((a, b) => b.total_spent - a.total_spent);

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          total: filtered.length,
          customers: filtered.slice(0, 15).map((c) => {
            const bal = computeCustomerBalanceSummary({
              customer: c,
              orders: allOrders,
              creditNotes: allReturns,
              payments: allCustPayments,
              decimals: dec,
            });
            return {
              name: c.name,
              phone: c.phone,
              customer_type: c.customer_type || 'retail',
              credit_enabled: Boolean(c.credit_enabled),
              credit_balance: bal.currentBalance,
              overdue_amount: bal.overdueAmount,
              credit_limit: bal.creditLimit,
              visits_count: c.visits_count,
              total_spent: c.total_spent,
              loyalty_points: c.loyalty_points,
            };
          }),
        },
      };
    }

    case 'navigate_to_page': {
      const section = String(args.route || '') as Exclude<AppSectionKey, 'admin-portal'>;
      const meta = ROUTE_META[section];
      if (!meta) {
        return { toolName: call.name, resultForModel: { ok: false, error: 'الشاشة المطلوبة غير موجودة.' } };
      }
      if (!canStaffAccessSection(section, ctx.isSuperAdmin, ctx.staff)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: `ليس لديك صلاحية فتح ${meta.label}.` },
        };
      }
      const subCheck = checkSectionSubscriptionAccess(section, ctx.isSuperAdmin, tenant, ctx.planMatrix);
      if (!subCheck.allowed) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: `${meta.label} غير مفعلة في الباقة الحالية.` },
        };
      }
      ctx.navigate?.(meta.path);
      return {
        toolName: call.name,
        navigatedTo: meta.path,
        resultForModel: { ok: true, navigated_to: meta.path, screen: meta.label },
      };
    }

    case 'prepare_pos_cart': {
      if (!canSell(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية البيع وتجهيز سلة الكاشير.' },
        };
      }
      const products = await db.products.where('tenant_id').equals(tenant.id).toArray();
      const { resolvedItems, unmatched, warnings } = resolveItemsList(args.items, products, dec);
      if (resolvedItems.length === 0) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: 'لم يتم العثور على أي صنف مطابق في المنيو.',
            unmatched,
          },
        };
      }

      const pos = usePosStore.getState();
      pos.syncScope(tenant.id, branch.id, dec);
      if (args.replace_cart !== false) {
        pos.clearCart(true);
      }

      for (const item of resolvedItems) {
        const prod = products.find((p) => p.id === item.product_id);
        if (!prod) continue;
        pos.addProductToCart(prod, [], [], item.item_note);
        if (item.qty > 1) {
          pos.setItemExactQty(item.cart_key, item.qty);
        }
      }

      const orderType: OrderType = args.order_type === 'dine_in' ? 'dine_in' : 'takeaway';
      pos.setOrderType(orderType);
      if (typeof args.table_number === 'string' && args.table_number.trim()) {
        pos.setTableNumber(args.table_number.trim());
      }
      if (typeof args.customer_name === 'string') pos.setCustomerName(args.customer_name.trim());
      if (typeof args.customer_phone === 'string') pos.setCustomerPhone(args.customer_phone.trim());
      if (typeof args.notes === 'string') pos.setNotes(args.notes.trim());

      const discountMode: 'fixed' | 'percent' = args.discount_mode === 'percent' ? 'percent' : 'fixed';
      const rawDiscount = Math.max(0, Number(args.discount_value) || 0);
      const canApplyDiscount = ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canDiscount');
      const discountValue = canApplyDiscount ? rawDiscount : 0;
      if (rawDiscount > 0 && !canApplyDiscount) {
        warnings.push('تم تجاهل الخصم لعدم توفر صلاحية تطبيق الخصومات لهذا الموظف.');
      }
      pos.setDiscountMode(discountMode);
      pos.setDiscountInput(discountValue);

      const currentCart = usePosStore.getState().cart;
      const totals = computeOrderTotals({
        items: currentCart,
        discountMode,
        discountValue,
        couponDiscount: 0,
        loyaltyDiscount: 0,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        decimals: dec,
      });

      const payMethod: PaymentMethod =
        args.payment_method === 'card' || args.payment_method === 'split' ? args.payment_method : 'cash';
      pos.setPaymentMethod(payMethod, totals.grandTotal, dec);
      pos.saveDraftCart(tenant.id, branch.id);
      ctx.navigate?.('/pos');

      return {
        toolName: call.name,
        navigatedTo: '/pos',
        resultForModel: {
          ok: true,
          items_added: resolvedItems.map((i) => ({ name: i.name_ar, qty: i.qty, unit_price: i.unit_price })),
          grand_total: totals.grandTotal,
          vat_amount: totals.vatAmount,
          unmatched,
          warnings,
        },
      };
    }

    case 'create_invoice': {
      if (!canSell(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية إصدار فواتير البيع.' },
        };
      }

      const [products, openShift] = await Promise.all([
        db.products.where('tenant_id').equals(tenant.id).toArray(),
        db.shifts
          .where('[tenant_id+branch_id+status]')
          .equals([tenant.id, branch.id, 'open'])
          .first(),
      ]);

      const { resolvedItems, unmatched, warnings } = resolveItemsList(args.items, products, dec);
      if (resolvedItems.length === 0) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: 'تعذر تجهيز الفاتورة لعدم تطابق الأصناف المطلوبة مع المنيو.',
            unmatched,
          },
        };
      }

      if (unmatched.length > 0) {
        warnings.push(
          `لم يتم العثور على بعض الأصناف: ${unmatched.map((u) => u.requested).join('، ')}`
        );
      }

      const discountMode: 'fixed' | 'percent' = args.discount_mode === 'percent' ? 'percent' : 'fixed';
      const rawDiscount = Math.max(0, Number(args.discount_value) || 0);
      const canApplyDiscount = ctx.isSuperAdmin || hasStaffPermission(ctx.staff, 'canDiscount');
      const discountValue = canApplyDiscount ? rawDiscount : 0;
      if (rawDiscount > 0 && !canApplyDiscount) {
        warnings.push('تم تجاهل الخصم لعدم توفر صلاحية تطبيق الخصومات لهذا الموظف.');
      }
      const totals = computeOrderTotals({
        items: resolvedItems,
        discountMode,
        discountValue,
        couponDiscount: 0,
        loyaltyDiscount: 0,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        decimals: dec,
      });

      const orderType: OrderType =
        args.order_type === 'dine_in' || Boolean(args.table_number) ? 'dine_in' : 'takeaway';
      const paymentMethod: PaymentMethod =
        args.payment_method === 'card' || args.payment_method === 'split' ? args.payment_method : 'cash';

      const split =
        paymentMethod === 'split'
          ? computeSplitPayment(
              totals.grandTotal,
              Number(args.split_cash) > 0 ? Number(args.split_cash) : roundMoney(totals.grandTotal / 2, dec),
              'cash',
              dec
            )
          : { cashPaid: 0, cardPaid: 0 };

      if (!openShift) {
        warnings.push('لا توجد وردية مفتوحة حالياً — يجب فتح وردية قبل إصدار الفاتورة أو يمكنك حفظها في السلة.');
      }

      const pendingAction: PendingAiAction = {
        id: `act_inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'create_invoice',
        title: `إصدار فاتورة بيع (${fmt(totals.grandTotal)})`,
        summary: `${resolvedItems.map((i) => `${i.name_ar} ×${i.qty}`).join('، ')} • ${
          paymentMethod === 'cash' ? 'نقدي' : paymentMethod === 'card' ? 'شبكة' : 'مقسم'
        }`,
        status: 'pending',
        payload: {
          items: resolvedItems,
          orderType,
          tableNumber: String(args.table_number || (orderType === 'dine_in' ? '1' : '')).trim(),
          customerName: String(args.customer_name || '').trim(),
          customerPhone: String(args.customer_phone || '').trim(),
          paymentMethod,
          cashReceived: Math.max(0, Number(args.cash_received) || 0),
          splitCash: split.cashPaid,
          splitCard: split.cardPaid,
          discountMode,
          discountValue,
          notes: String(args.notes || '').trim(),
          subtotal: totals.rawSubtotal,
          discountAmount: totals.totalDiscount,
          vatAmount: totals.vatAmount,
          grandTotal: totals.grandTotal,
          hasOpenShift: Boolean(openShift),
          warnings,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          has_open_shift: Boolean(openShift),
          items: resolvedItems.map((i) => ({ name: i.name_ar, qty: i.qty, unit_price: i.unit_price })),
          subtotal: totals.rawSubtotal,
          discount: totals.totalDiscount,
          vat: totals.vatAmount,
          grand_total: totals.grandTotal,
          payment_method: paymentMethod,
          warnings,
        },
      };
    }

    case 'get_credit_receivables': {
      if (
        !canStaffAccessSection('invoices', ctx.isSuperAdmin, ctx.staff) &&
        !canViewReports(ctx) &&
        !hasStaffPermission(ctx.staff, 'canSellCredit')
      ) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على ذمم عملاء الآجل.' },
        };
      }
      const onlyOverdue = Boolean(args.only_overdue);
      const q = normalizeArabicSearch(String(args.query || ''));
      const phoneQ = normalizePhoneKey(String(args.query || ''));
      const todayIso = toLocalDateIso();

      const [customers, allOrders, allReturns, allPayments] = await Promise.all([
        db.customers.where('tenant_id').equals(tenant.id).toArray(),
        db.orders.where('tenant_id').equals(tenant.id).toArray(),
        db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
        db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
      ]);

      let totalReceivables = 0;
      let totalOverdue = 0;
      let totalCollected = 0;
      const rows = customers
        .map((c) => {
          const summary = computeCustomerBalanceSummary({
            customer: c,
            orders: allOrders,
            creditNotes: allReturns,
            payments: allPayments,
            decimals: dec,
            todayIso,
          });
          totalReceivables = roundMoney(totalReceivables + summary.currentBalance, dec);
          totalOverdue = roundMoney(totalOverdue + summary.overdueAmount, dec);
          totalCollected = roundMoney(totalCollected + summary.totalCollected, dec);
          return { c, summary };
        })
        .filter(({ c, summary }) => {
          if (summary.currentBalance <= 0 && !c.credit_enabled) return false;
          if (onlyOverdue && summary.overdueAmount <= 0) return false;
          if (!q) return true;
          return (
            normalizeArabicSearch(c.name).includes(q) ||
            (phoneQ && normalizePhoneKey(c.phone).includes(phoneQ))
          );
        })
        .sort((a, b) => b.summary.currentBalance - a.summary.currentBalance);

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          currency: tenant.currency_symbol,
          total_receivables: totalReceivables,
          total_overdue: totalOverdue,
          total_collected: totalCollected,
          debtors_count: rows.filter((r) => r.summary.currentBalance > 0).length,
          overdue_customers_count: rows.filter((r) => r.summary.overdueAmount > 0).length,
          customers: rows.slice(0, 20).map(({ c, summary }) => ({
            name: c.name,
            phone: c.phone,
            customer_type: c.customer_type || 'retail',
            current_balance: summary.currentBalance,
            overdue_amount: summary.overdueAmount,
            overdue_invoices: summary.overdueInvoicesCount,
            credit_limit: summary.creditLimit,
            status: summary.status,
          })),
        },
      };
    }

    case 'get_break_even_report': {
      if (!canViewReports(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على التقارير المالية ونقطة التعادل.' },
        };
      }
      const todayIso = toLocalDateIso();
      const rawMonth = typeof args.month === 'string' ? args.month.trim() : '';
      const monthKey = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : todayIso.slice(0, 7);

      const [allOrders, allReturns, recordedExpenses, allPurchases, allProducts] = await Promise.all([
        db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.expenses.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.purchases.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.products.where('tenant_id').equals(tenant.id).toArray(),
      ]);
      const allExpenses = await includeCardFees(tenant, branch.id, allOrders, recordedExpenses);

      const pnl = computeMonthlyPnlAndBreakEven({
        monthKey,
        todayIso,
        orders: allOrders,
        creditNotes: allReturns,
        expenses: allExpenses,
        purchases: allPurchases,
        products: allProducts,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        workingDays: tenant.menu_design?.workingDaysPerMonth ?? 30,
        fixedOverheadOverride: tenant.menu_design?.monthlyFixedOverheadOverride ?? null,
        decimals: dec,
      });

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          month: pnl.monthKey,
          month_label_ar: pnl.monthLabelAr,
          currency: tenant.currency_symbol,
          net_revenue_ex_vat: pnl.netRevenueExVat,
          total_cogs: pnl.totalCogs,
          gross_profit: pnl.grossProfit,
          gross_margin_pct: pnl.grossMarginPct,
          fixed_expenses: pnl.fixedExpenses,
          variable_expenses: pnl.variableExpenses,
          operating_net_profit: pnl.operatingNetProfit,
          net_profit_margin_pct: pnl.netProfitMarginPct,
          break_even: {
            working_days: pnl.breakEven.workingDays,
            effective_fixed_costs: pnl.breakEven.effectiveFixedCosts,
            contribution_margin_pct: pnl.breakEven.contributionMarginPct,
            monthly_break_even_sales: pnl.breakEven.monthlyBreakEvenSales,
            daily_break_even_sales: pnl.breakEven.dailyBreakEvenSales,
            monthly_status: pnl.breakEven.monthlyStatus,
            monthly_achieved_pct: pnl.breakEven.monthlyAchievedPct,
            monthly_gap: pnl.breakEven.monthlyGapToBreakEven,
            monthly_safety_margin: pnl.breakEven.monthlySafetyMargin,
            today_net_sales_ex_vat: pnl.breakEven.todayNetSalesExVat,
            today_net_profit: pnl.breakEven.todayNetProfit,
            today_status: pnl.breakEven.todayStatus,
            today_achieved_pct: pnl.breakEven.todayAchievedPct,
            today_gap: pnl.breakEven.todayGapToBreakEven,
          },
        },
      };
    }

    case 'record_expense': {
      if (!canManageExpenses(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية تسجيل المصروفات أو الميزة غير مفعلة في الباقة.' },
        };
      }
      const title = String(args.title || '').trim();
      const amount = roundMoney(Number(args.amount) || 0, dec);
      if (!title || amount <= 0) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'يجب تحديد وصف المصروف ومبلغ أكبر من صفر.' },
        };
      }
      const category = String(args.category || 'مصروفات عامة').trim() || 'مصروفات عامة';
      const costType = inferExpenseCostType(
        category,
        args.cost_type === 'fixed' || args.cost_type === 'variable' ? args.cost_type : undefined
      );
      const expenseDate =
        typeof args.expense_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.expense_date.trim())
          ? args.expense_date.trim()
          : toLocalDateIso();
      const notes = String(args.notes || '').trim();

      const pendingAction: PendingAiAction = {
        id: `act_exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'record_expense',
        title: `تسجيل مصروف: ${title}`,
        summary: `${fmt(amount)} • ${category} (${costType === 'fixed' ? 'ثابت' : 'متغير'}) • ${expenseDate}`,
        status: 'pending',
        payload: { title, category, costType, amount, expenseDate, notes },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          title,
          amount,
          category,
          cost_type: costType,
          expense_date: expenseDate,
        },
      };
    }

    case 'open_shift': {
      if (!canManageShift(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية فتح وإغلاق الورديات.' },
        };
      }
      const existingOpen = await db.shifts
        .where('[tenant_id+branch_id+status]')
        .equals([tenant.id, branch.id, 'open'])
        .first();
      if (existingOpen) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: `توجد وردية مفتوحة بالفعل برقم ${existingOpen.shift_number}.`,
          },
        };
      }
      const openingCash = roundMoney(Math.max(0, Number(args.opening_cash) || 0), dec);
      const notes = String(args.notes || '').trim();
      const pendingAction: PendingAiAction = {
        id: `act_shf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'open_shift',
        title: `فتح وردية كاشير جديدة`,
        summary: `العهدة الافتتاحية: ${fmt(openingCash)}`,
        status: 'pending',
        payload: { openingCash, notes },
      };
      return {
        toolName: call.name,
        pendingAction,
        resultForModel: { ok: true, pending_confirmation: true, opening_cash: openingCash },
      };
    }

    case 'toggle_product_availability': {
      if (!canManageCatalog(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية تعديل أصناف المنيو.' },
        };
      }
      const products = await db.products.where('tenant_id').equals(tenant.id).toArray();
      const { product, suggestions } = matchProductByQuery(
        products,
        typeof args.product_id === 'string' ? args.product_id : '',
        typeof args.product_name === 'string' ? args.product_name : ''
      );
      if (!product) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: 'لم يتم العثور على الصنف المطلوب في المنيو.',
            suggestions: suggestions.map((s) => s.name_ar),
          },
        };
      }
      const targetAvailable = Boolean(args.available);
      if (product.available === targetAvailable) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: true,
            unchanged: true,
            message: `الصنف «${product.name_ar}» هو بالفعل ${targetAvailable ? 'متوفر' : 'غير متوفر'}.`,
          },
        };
      }

      const pendingAction: PendingAiAction = {
        id: `act_prd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'toggle_product_availability',
        title: targetAvailable ? `تفعيل توفر: ${product.name_ar}` : `إيقاف توفر: ${product.name_ar}`,
        summary: `تغيير حالة الصنف في الكاشير والمنيو إلى ${targetAvailable ? 'متوفر' : 'غير متوفر'}`,
        status: 'pending',
        payload: {
          productId: product.id,
          productName: product.name_ar,
          currentAvailable: product.available,
          targetAvailable,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          product_name: product.name_ar,
          target_available: targetAvailable,
        },
      };
    }

    case 'get_financial_position_and_aging': {
      if (!canViewReports(ctx) && !canSellCredit(ctx) && !canManagePurchases(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية الاطلاع على المركز المالي وأعمار الديون.' },
        };
      }
      const range = resolvePeriodRange(args.period || 'this_month', args.from_date, args.to_date);
      const fromDate = range.fromIso !== '2000-01-01' ? range.fromIso : undefined;
      const toDate = range.toIso !== '2099-12-31' ? range.toIso : undefined;

      const [customers, orders, creditNotes, customerPayments, suppliers, purchases, recordedExpenses] =
        await Promise.all([
          db.customers.where('tenant_id').equals(tenant.id).toArray(),
          db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
          db.suppliers.where('tenant_id').equals(tenant.id).toArray(),
          db.purchases.where('tenant_id').equals(tenant.id).toArray(),
          db.expenses.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        ]);

      const expenses = withCardFees(recordedExpenses, {
        tenant,
        orders,
        customerPayments,
        branchId: branch.id,
        decimals: dec,
      });

      const arAging = computeReceivablesAging({
        customers,
        orders,
        creditNotes,
        payments: customerPayments,
        decimals: dec,
        todayIso,
      });
      const apAging = computePayablesAging({
        suppliers,
        purchases,
        decimals: dec,
        todayIso,
      });
      const cashbook = buildUnifiedCashbook({
        orders,
        creditNotes,
        customerPayments,
        purchases,
        expenses,
        fromDate,
        toDate,
        decimals: dec,
      });
      const vat = computeVatSummary({
        orders,
        creditNotes,
        purchases,
        fromDate,
        toDate,
        decimals: dec,
      });
      const netCreditPosition = roundMoney(arAging.totals.totalDue - apAging.totals.totalDue, dec);

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          period: range.label,
          currency: tenant.currency_symbol,
          receivables_from_shops: arAging.totals,
          payables_to_suppliers: apAging.totals,
          net_credit_position: netCreditPosition,
          cashbook: {
            total_inflow: cashbook.totalInflow,
            total_outflow: cashbook.totalOutflow,
            net_cashflow: cashbook.netCashflow,
            entries_count: cashbook.entries.length,
            by_method: cashbook.byMethod,
          },
          vat_settlement: vat,
          top_customer_debtors: arAging.rows.slice(0, 8),
          top_supplier_creditors: apAging.rows.slice(0, 8),
        },
      };
    }

    case 'get_preorders_and_production': {
      if (
        !canViewReports(ctx) &&
        !canSell(ctx) &&
        !canManageCatalog(ctx) &&
        !hasStaffPermission(ctx.staff, 'canViewKds')
      ) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية عرض الحجوزات والإنتاج.' },
        };
      }
      const tomorrowIso = addDaysToIsoDate(todayIso, 1);
      const rawTarget = typeof args.target_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.target_date.trim())
        ? args.target_date.trim()
        : tomorrowIso;

      const [preOrders, prodBatches, orders, wasteLogs, products, rawMaterials, productRecipes] =
        await Promise.all([
          db.pre_orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.production_batches.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.waste_logs.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.products.where('tenant_id').equals(tenant.id).toArray(),
          db.raw_materials.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
          db.product_recipes.where('tenant_id').equals(tenant.id).toArray(),
        ]);

      const poSummary = summarizePreOrders(preOrders, todayIso, dec);
      const todayBatches = prodBatches.filter((b) => b.production_date === todayIso);
      const totalShrinkageQty = roundMoney(
        todayBatches.reduce(
          (s, b) => s + Math.max(0, (Number(b.planned_qty) || 0) - (Number(b.actual_qty) || 0)),
          0
        ),
        3
      );
      const totalProducedQty = roundMoney(
        todayBatches.reduce((s, b) => s + Math.max(0, Number(b.actual_qty) || 0), 0),
        3
      );

      const forecast = computeDailyProductionForecast({
        targetDateIso: rawTarget,
        orders,
        preOrders,
        wasteLogs,
        products,
      });
      const procurement = computeAutoProcurementPlan({
        targetDateIso: rawTarget,
        rawMaterials,
        productRecipes,
        preOrders,
        forecastItems: forecast.items,
        decimals: dec,
      });

      return {
        toolName: call.name,
        resultForModel: {
          ok: true,
          today: todayIso,
          forecast_target_date: rawTarget,
          pre_orders: {
            active_count: poSummary.activeCount,
            due_today_count: poSummary.dueTodayCount,
            due_tomorrow_count: poSummary.dueTomorrowCount,
            overdue_count: poSummary.overdueCount,
            total_deposits_held: poSummary.totalDepositsHeld,
            total_remaining_to_collect: poSummary.totalRemainingToCollect,
            today_prep_items: poSummary.todayPrepItems.slice(0, 10),
            tomorrow_prep_items: poSummary.tomorrowPrepItems.slice(0, 10),
          },
          today_production: {
            batches_count: todayBatches.length,
            total_produced_qty: totalProducedQty,
            total_oven_shrinkage_qty: totalShrinkageQty,
            batches: todayBatches.slice(0, 8).map((b) => ({
              product: b.product_name,
              planned: b.planned_qty,
              actual: b.actual_qty,
              shrinkage_pct: b.shrinkage_pct,
              unit: b.unit,
              unit_cost_actual: b.unit_cost_actual,
            })),
          },
          smart_forecast_top: forecast.items.slice(0, 8).map((f) => ({
            product: f.productName,
            recommended_qty: f.recommendedQty,
            confirmed_preorders: f.confirmedPreOrderQty,
            forecast_counter: f.forecastCounterQty,
          })),
          procurement_shortages: procurement.items
            .filter((i) => i.recommendedBuyQty > 0)
            .slice(0, 8)
            .map((i) => ({
              material: i.materialName,
              unit: i.unit,
              current_stock: i.currentStock,
              recommended_buy_qty: i.recommendedBuyQty,
              estimated_cost: i.estimatedCost,
            })),
        },
      };
    }

    case 'record_customer_payment': {
      if (!canSellCredit(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية تحصيل دفعات الآجل من العملاء.' },
        };
      }
      const query = String(args.customer_query || '').trim();
      const amount = roundMoney(Number(args.amount), dec);
      if (!query || !Number.isFinite(amount) || amount <= 0) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'يرجى تحديد اسم/جوال العميل ومبلغ التحصيل الصحيح (> 0).' },
        };
      }

      const [allCustomers, allOrders, allReturns, allPayments] = await Promise.all([
        db.customers.where('tenant_id').equals(tenant.id).toArray(),
        db.orders.where('tenant_id').equals(tenant.id).toArray(),
        db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
        db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
      ]);

      const normQ = normalizeArabicSearch(query);
      const phoneQ = normalizePhoneKey(query);
      const matched = allCustomers.find(
        (c) =>
          normalizeArabicSearch(c.name).includes(normQ) ||
          (phoneQ && normalizePhoneKey(c.phone).includes(phoneQ))
      );
      if (!matched) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: `لم يتم العثور على عميل مطابق لـ «${query}».`,
            available_customers: allCustomers.slice(0, 8).map((c) => `${c.name} (${c.phone})`),
          },
        };
      }

      const summary = computeCustomerBalanceSummary({
        customer: matched,
        orders: allOrders,
        creditNotes: allReturns,
        payments: allPayments,
        decimals: dec,
        todayIso,
      });

      const methodRaw = String(args.method || 'transfer').trim().toLowerCase();
      const method: CustomerPaymentMethod =
        methodRaw === 'cash' || methodRaw === 'card' || methodRaw === 'transfer'
          ? methodRaw
          : 'transfer';
      const paymentDate =
        typeof args.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.payment_date.trim())
          ? args.payment_date.trim()
          : todayIso;
      const referenceNote = String(args.reference_note || '').trim();
      const projectedBalance = roundMoney(Math.max(0, summary.currentBalance - amount), dec);
      const methodAr = method === 'cash' ? 'نقدي' : method === 'card' ? 'شبكة' : 'تحويل بنكي';

      const pendingAction: PendingAiAction = {
        id: `act_cpay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'record_customer_payment',
        title: `سند قبض (تحصيل آجل) — ${matched.name}`,
        summary: `تحصيل ${fmt(amount)} (${methodAr}) • الرصيد: ${fmt(summary.currentBalance)} ← ${fmt(projectedBalance)}`,
        status: 'pending',
        payload: {
          customerId: matched.id,
          customerName: matched.name,
          customerPhone: matched.phone,
          amount,
          method,
          paymentDate,
          referenceNote,
          currentBalance: summary.currentBalance,
          projectedBalance,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          customer: matched.name,
          amount,
          method,
          current_balance: summary.currentBalance,
          projected_balance: projectedBalance,
        },
      };
    }

    case 'record_supplier_payment': {
      if (!canManagePurchases(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية تسجيل دفعات الموردين.' },
        };
      }
      const query = String(args.supplier_query || '').trim();
      const amount = roundMoney(Number(args.amount), dec);
      if (!query || !Number.isFinite(amount) || amount <= 0) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'يرجى تحديد اسم/جوال المورد ومبلغ السداد الصحيح (> 0).' },
        };
      }

      const [allSuppliers, allPurchases] = await Promise.all([
        db.suppliers.where('tenant_id').equals(tenant.id).toArray(),
        db.purchases.where('tenant_id').equals(tenant.id).toArray(),
      ]);

      const normQ = normalizeArabicSearch(query);
      const phoneQ = normalizePhoneKey(query);
      const matched = allSuppliers.find(
        (s) =>
          normalizeArabicSearch(s.name).includes(normQ) ||
          (phoneQ && normalizePhoneKey(s.phone).includes(phoneQ))
      );
      if (!matched) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: `لم يتم العثور على مورد مطابق لـ «${query}».`,
            available_suppliers: allSuppliers.slice(0, 8).map((s) => s.name),
          },
        };
      }

      const summary = computeSupplierBalanceSummary({
        supplier: matched,
        purchases: allPurchases,
        decimals: dec,
        todayIso,
      });
      if (summary.openInvoicesCount === 0) {
        return {
          toolName: call.name,
          resultForModel: {
            ok: false,
            error: `لا توجد فواتير مشتريات مفتوحة للمورد «${matched.name}» حالياً لتوزيع سند الصرف عليها.`,
            current_balance: summary.currentBalance,
          },
        };
      }

      const methodRaw = String(args.method || 'transfer').trim().toLowerCase();
      const method: 'cash' | 'transfer' | 'card' =
        methodRaw === 'cash' || methodRaw === 'card' || methodRaw === 'transfer'
          ? methodRaw
          : 'transfer';
      const paymentDate =
        typeof args.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.payment_date.trim())
          ? args.payment_date.trim()
          : todayIso;
      const note = String(args.note || '').trim();
      const projectedBalance = roundMoney(Math.max(0, summary.currentBalance - amount), dec);
      const methodAr = method === 'cash' ? 'نقدي' : method === 'card' ? 'بطاقة' : 'تحويل بنكي';

      const pendingAction: PendingAiAction = {
        id: `act_spay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'record_supplier_payment',
        title: `سند صرف عام (FIFO) — ${matched.name}`,
        summary: `سداد ${fmt(amount)} (${methodAr}) على ${summary.openInvoicesCount} فاتورة مفتوحة • الرصيد: ${fmt(summary.currentBalance)} ← ${fmt(projectedBalance)}`,
        status: 'pending',
        payload: {
          supplierId: matched.id,
          supplierName: matched.name,
          supplierPhone: matched.phone,
          amount,
          method,
          paymentDate,
          note,
          currentBalance: summary.currentBalance,
          openInvoicesCount: summary.openInvoicesCount,
          projectedBalance,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          supplier: matched.name,
          amount,
          method,
          open_invoices_count: summary.openInvoicesCount,
          current_balance: summary.currentBalance,
          projected_balance: projectedBalance,
        },
      };
    }

    case 'add_customer_or_supplier': {
      const partyKind = String(args.party_kind || '').trim().toLowerCase();
      if (partyKind !== 'customer' && partyKind !== 'supplier') {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'حدّد party_kind كـ customer أو supplier.' },
        };
      }
      if (partyKind === 'customer' && !canSellCredit(ctx) && !canManageCatalog(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية إضافة عملاء جدد.' },
        };
      }
      if (partyKind === 'supplier' && !canManagePurchases(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية إضافة موردين جدد.' },
        };
      }
      const name = String(args.name || '').trim();
      const phone = String(args.phone || '').trim();
      if (!name) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'اسم العميل أو المورد مطلوب.' },
        };
      }
      if (partyKind === 'customer' && !phone) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'رقم جوال العميل مطلوب لإضافته في دليل العملاء.' },
        };
      }

      const customerType: CustomerAccountType =
        String(args.customer_type || 'wholesale').trim().toLowerCase() === 'retail'
          ? 'retail'
          : 'wholesale';
      const creditEnabled =
        typeof args.credit_enabled === 'boolean' ? args.credit_enabled : customerType === 'wholesale';
      const creditLimit = roundMoney(Math.max(0, Number(args.credit_limit) || 0), dec);
      const paymentTermsDays = Math.max(0, Math.min(365, Math.floor(Number(args.payment_terms_days) || 0)));
      const openingBalance = roundMoney(Math.max(0, Number(args.opening_balance) || 0), dec);
      const vatNumber = String(args.vat_number || '').trim();
      const notes = String(args.notes || '').trim();

      const pendingAction: PendingAiAction = {
        id: `act_party_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'add_customer_or_supplier',
        title: partyKind === 'customer' ? `إضافة عميل جديد — ${name}` : `إضافة مورد جديد — ${name}`,
        summary: [
          phone ? `جوال: ${phone}` : '',
          partyKind === 'customer' ? (customerType === 'wholesale' ? 'جملة / آجل' : 'قطاعي') : 'مورد خامات',
          paymentTermsDays > 0 ? `مهلة ${paymentTermsDays} يوم` : '',
          openingBalance > 0 ? `افتتاحي ${fmt(openingBalance)}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
        status: 'pending',
        payload: {
          partyKind,
          name,
          phone,
          customerType,
          creditEnabled,
          creditLimit,
          paymentTermsDays,
          openingBalance,
          vatNumber,
          notes,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          party_kind: partyKind,
          name,
          phone,
        },
      };
    }

    case 'record_waste': {
      if (!canManageExpenses(ctx) && !canManageCatalog(ctx) && !canManagePurchases(ctx)) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'ليس لديك صلاحية تسجيل الهالك والتالف.' },
        };
      }
      const itemNameRaw = String(args.item_name || '').trim();
      const qty = roundMoney(Number(args.qty), 3);
      if (!itemNameRaw || !Number.isFinite(qty) || qty <= 0) {
        return {
          toolName: call.name,
          resultForModel: { ok: false, error: 'يرجى تحديد اسم المادة/الصنف والكمية الهالكة (> 0).' },
        };
      }

      const requestedKind = String(args.kind || '').trim().toLowerCase();
      const [mats, prods] = await Promise.all([
        db.raw_materials.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
        db.products.where('tenant_id').equals(tenant.id).toArray(),
      ]);

      const normQ = normalizeArabicSearch(itemNameRaw);
      const matchedMat =
        requestedKind !== 'product'
          ? mats.find((m) => normalizeArabicSearch(m.name).includes(normQ))
          : undefined;
      const matchedProd =
        !matchedMat
          ? prods.find((p) => normalizeArabicSearch(p.name_ar).includes(normQ))
          : undefined;

      const kind: WasteLogKind =
        requestedKind === 'product'
          ? 'product'
          : requestedKind === 'material'
            ? 'material'
            : matchedMat
              ? 'material'
              : matchedProd
                ? 'product'
                : 'material';

      const itemId = kind === 'material' ? matchedMat?.id ?? null : matchedProd?.id ?? null;
      const itemName =
        kind === 'material'
          ? matchedMat?.name || itemNameRaw
          : matchedProd?.name_ar || itemNameRaw;
      const unit =
        String(args.unit || '').trim() ||
        (kind === 'material' ? matchedMat?.unit || 'كجم' : 'حبة');
      const inferredCost =
        kind === 'material'
          ? Number(matchedMat?.unit_cost) || 0
          : Number(matchedProd?.cost) || 0;
      const unitCost = roundMoney(
        args.unit_cost != null && Number.isFinite(Number(args.unit_cost))
          ? Math.max(0, Number(args.unit_cost))
          : inferredCost,
        4
      );
      const estimatedTotalCost = roundMoney(qty * unitCost, dec);
      const reasonRaw = String(args.reason || 'damaged').trim().toLowerCase();
      const reason: WasteReason =
        reasonRaw === 'expired' ||
        reasonRaw === 'damaged' ||
        reasonRaw === 'sampling' ||
        reasonRaw === 'overproduction' ||
        reasonRaw === 'other'
          ? reasonRaw
          : 'damaged';
      const wasteDate =
        typeof args.waste_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.waste_date.trim())
          ? args.waste_date.trim()
          : todayIso;
      const deductStock =
        typeof args.deduct_stock === 'boolean' ? args.deduct_stock : kind === 'material' && Boolean(itemId);
      const notes = String(args.notes || '').trim();

      const pendingAction: PendingAiAction = {
        id: `act_waste_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'record_waste',
        title: `تسجيل هالك / تالف — ${itemName}`,
        summary: `الكمية: ${qty} ${unit} • التكلفة التقديرية: ${fmt(estimatedTotalCost)}${deductStock ? ' • يُخصم من المخزون' : ''}`,
        status: 'pending',
        payload: {
          kind,
          itemId,
          itemName,
          unit,
          qty,
          unitCost,
          estimatedTotalCost,
          reason,
          wasteDate,
          notes,
          deductStock,
        },
      };

      return {
        toolName: call.name,
        pendingAction,
        resultForModel: {
          ok: true,
          pending_confirmation: true,
          item: itemName,
          qty,
          unit,
          estimated_total_cost: estimatedTotalCost,
        },
      };
    }

    default:
      return {
        toolName: call.name,
        resultForModel: { ok: false, error: `الأداة ${call.name} غير مدعومة.` },
      };
  }
}

export async function executeConfirmedAiAction(
  action: PendingAiAction,
  ctx: AiExecutionContext
): Promise<{ ok: boolean; message?: string; error?: string; order?: Order }> {
  const { tenant, branch, staff } = ctx;
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  if (action.kind === 'create_invoice') {
    if (!canSell(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية إصدار الفواتير.' };
    }
    if (!staff) {
      return { ok: false, error: 'لا يوجد موظف نشط في الجلسة.' };
    }

    const pos = usePosStore.getState();
    const prevSnapshot = {
      cart: pos.cart,
      orderType: pos.orderType,
      tableNumber: pos.tableNumber,
      guestsCount: pos.guestsCount,
      customerName: pos.customerName,
      customerPhone: pos.customerPhone,
      notes: pos.notes,
      paymentMethod: pos.paymentMethod,
      cashPaid: pos.cashPaid,
      cardPaid: pos.cardPaid,
      cashReceived: pos.cashReceived,
      discountMode: pos.discountMode,
      discountInput: pos.discountInput,
      appliedCoupon: pos.appliedCoupon,
      pendingLoyaltyPoints: pos.pendingLoyaltyPoints,
      activeQrSourceId: pos.activeQrSourceId,
      activeTableTabId: pos.activeTableTabId,
      activeTableTabSentQty: pos.activeTableTabSentQty,
      activeTableTabUpdatedAt: pos.activeTableTabUpdatedAt,
    };

    const p = action.payload;
    usePosStore.setState({
      cart: p.items,
      orderType: p.orderType,
      tableNumber: p.tableNumber || '1',
      guestsCount: 1,
      customerName: p.customerName,
      customerPhone: p.customerPhone,
      notes: p.notes,
      paymentMethod: p.paymentMethod,
      cashPaid: p.paymentMethod === 'split' ? p.splitCash : p.paymentMethod === 'cash' ? p.grandTotal : 0,
      cardPaid: p.paymentMethod === 'split' ? p.splitCard : p.paymentMethod === 'card' ? p.grandTotal : 0,
      cashReceived: p.cashReceived,
      discountMode: p.discountMode,
      discountInput: p.discountValue,
      appliedCoupon: null,
      pendingLoyaltyPoints: 0,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });

    try {
      const result = await usePosStore.getState().completeSale({
        tenant,
        branch,
        staff,
        allowTenantSync: !ctx.demoMode,
        onTenantZatcaUpdated: () => {
          void useAuthStore.getState().reloadPlanMatrixAndTenants();
        },
      });

      // Restore any unrelated manual cart the cashier had open prior to AI quick invoice
      if (prevSnapshot.cart.length > 0) {
        usePosStore.setState({
          ...prevSnapshot,
          lastReceiptOrder: result.order ?? usePosStore.getState().lastReceiptOrder,
        });
      }

      if (!result.ok || !result.order) {
        return { ok: false, error: result.error || 'تعذر إصدار الفاتورة.' };
      }

      return {
        ok: true,
        order: result.order,
        message: `تم إصدار الفاتورة #${result.order.invoice_number} بمبلغ ${fmt(result.order.total)} بنجاح.`,
      };
    } catch (err) {
      if (prevSnapshot.cart.length > 0) {
        usePosStore.setState(prevSnapshot);
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر إصدار الفاتورة.',
      };
    }
  }

  if (action.kind === 'record_expense') {
    if (!canManageExpenses(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية تسجيل المصروفات.' };
    }
    try {
      const saved = await useFinanceStore.getState().saveExpense({
        tenantId: tenant.id,
        branchId: branch.id,
        title: action.payload.title,
        category: action.payload.category,
        cost_type: action.payload.costType,
        amount: action.payload.amount,
        expense_date: action.payload.expenseDate,
        notes: action.payload.notes,
        decimals: dec,
      });
      return {
        ok: true,
        message: `تم تسجيل المصروف «${saved.title}» بقيمة ${fmt(saved.amount)}.`,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'تعذر حفظ المصروف.' };
    }
  }

  if (action.kind === 'open_shift') {
    if (!canManageShift(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية فتح الورديات.' };
    }
    const res = await useOpsStore.getState().openShift({
      tenantId: tenant.id,
      branchId: branch.id,
      staffId: staff?.id || 'owner',
      staffName: staff?.name || 'المدير',
      openingCash: action.payload.openingCash,
      notes: action.payload.notes,
      currencyCode: tenant.currency_code,
    });
    if (!res.ok || !res.shift) {
      return { ok: false, error: res.error || 'تعذر فتح الوردية.' };
    }
    return {
      ok: true,
      message: `تم فتح الوردية ${res.shift.shift_number} بعهدة ${fmt(res.shift.opening_cash)}.`,
    };
  }

  if (action.kind === 'toggle_product_availability') {
    if (!canManageCatalog(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية تعديل المنيو.' };
    }
    const fresh = await db.products.get(action.payload.productId);
    if (!fresh) {
      return { ok: false, error: 'الصنف لم يعد موجوداً.' };
    }
    if (fresh.available === action.payload.targetAvailable) {
      return {
        ok: true,
        message: `الصنف «${fresh.name_ar}» حالته بالفعل ${fresh.available ? 'متوفر' : 'غير متوفر'}.`,
      };
    }
    const updated = await useCatalogStore
      .getState()
      .toggleProductAvailability(action.payload.productId);
    if (!updated) {
      return { ok: false, error: 'تعذر تحديث حالة الصنف.' };
    }
    return {
      ok: true,
      message: `تم تحديث «${updated.name_ar}» إلى ${updated.available ? 'متوفر' : 'غير متوفر'}.`,
    };
  }

  if (action.kind === 'record_customer_payment') {
    if (!canSellCredit(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية تحصيل دفعات الآجل.' };
    }
    const cust = await db.customers.get(action.payload.customerId);
    if (!cust) {
      return { ok: false, error: 'بطاقة العميل غير موجودة.' };
    }
    const res = await useFinanceStore.getState().saveCustomerPayment({
      tenantId: tenant.id,
      branchId: branch.id,
      customer: cust,
      amount: action.payload.amount,
      method: action.payload.method,
      paymentDate: action.payload.paymentDate,
      referenceNote: action.payload.referenceNote,
      actorStaffId: staff?.id ?? null,
      actorName: staff?.name || 'المساعد الذكي',
      decimals: dec,
    });
    if (!res.ok) {
      return { ok: false, error: res.error || 'تعذر تسجيل سند القبض.' };
    }
    return {
      ok: true,
      message: `تم اعتماد سند قبض بمبلغ ${fmt(action.payload.amount)} من «${cust.name}» بنجاح (الرصيد الجديد: ${fmt(action.payload.projectedBalance)}).`,
    };
  }

  if (action.kind === 'record_supplier_payment') {
    if (!canManagePurchases(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية سداد الموردين.' };
    }
    const res = await useFinanceStore.getState().recordSupplierBulkPayment({
      tenantId: tenant.id,
      supplierId: action.payload.supplierId,
      amount: action.payload.amount,
      method: action.payload.method,
      date: action.payload.paymentDate,
      note: action.payload.note,
      decimals: dec,
    });
    if (!res.ok) {
      return { ok: false, error: res.error || 'تعذر تسجيل سند الصرف.' };
    }
    return {
      ok: true,
      message: `تم اعتماد سند صرف وتوزيع ${fmt(res.totalAllocated)} على ${res.allocatedCount} فاتورة للمورد «${action.payload.supplierName}» (${res.affectedReferences.join('، ')}).`,
    };
  }

  if (action.kind === 'add_customer_or_supplier') {
    const p = action.payload;
    if (p.partyKind === 'customer') {
      if (!canSellCredit(ctx) && !canManageCatalog(ctx)) {
        return { ok: false, error: 'ليس لديك صلاحية إضافة عملاء.' };
      }
      const res = await useCatalogStore.getState().saveCustomer({
        tenantId: tenant.id,
        name: p.name,
        phone: p.phone,
        customer_type: p.customerType || 'wholesale',
        credit_enabled: p.creditEnabled ?? true,
        credit_limit: p.creditLimit,
        payment_terms_days: p.paymentTermsDays,
        opening_balance: p.openingBalance,
        vat_number: p.vatNumber,
        notes: p.notes,
        decimals: dec,
      });
      if (!res.ok || !res.customer) {
        return { ok: false, error: res.error || 'تعذر إضافة العميل.' };
      }
      return {
        ok: true,
        message: `تمت إضافة العميل «${res.customer.name}» بنجاح إلى دليل العملاء.`,
      };
    }

    if (!canManagePurchases(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية إضافة موردين.' };
    }
    const sup = await useFinanceStore.getState().saveSupplier({
      tenantId: tenant.id,
      name: p.name,
      phone: p.phone,
      vat_number: p.vatNumber,
      opening_balance: p.openingBalance,
      payment_terms_days: p.paymentTermsDays,
      credit_limit: p.creditLimit,
      notes: p.notes,
    });
    return {
      ok: true,
      message: `تمت إضافة المورد «${sup.name}» بنجاح إلى سجل الموردين.`,
    };
  }

  if (action.kind === 'record_waste') {
    if (!canManageExpenses(ctx) && !canManageCatalog(ctx) && !canManagePurchases(ctx)) {
      return { ok: false, error: 'ليس لديك صلاحية تسجيل الهالك.' };
    }
    const p = action.payload;
    const saved = await useFinanceStore.getState().saveWasteLog({
      tenantId: tenant.id,
      branchId: branch.id,
      kind: p.kind,
      item_id: p.itemId,
      item_name: p.itemName,
      unit: p.unit,
      qty: p.qty,
      unit_cost: p.unitCost,
      reason: p.reason,
      waste_date: p.wasteDate,
      actor_name: staff?.name || 'المساعد الذكي',
      notes: p.notes,
      deductStock: p.deductStock,
      decimals: dec,
    });
    return {
      ok: true,
      message: `تم تسجيل هالك «${saved.item_name}» (${saved.qty} ${saved.unit}) بتكلفة ${fmt(saved.total_cost)} بنجاح.`,
    };
  }

  return { ok: false, error: 'نوع إجراء غير معروف.' };
}

export function loadPendingInvoiceToPosCart(
  action: Extract<PendingAiAction, { kind: 'create_invoice' }>,
  ctx: AiExecutionContext
): void {
  const dec = getCurrencyInfo(ctx.tenant.currency_code).decimals;
  const pos = usePosStore.getState();
  const p = action.payload;
  pos.syncScope(ctx.tenant.id, ctx.branch.id, dec);
  usePosStore.setState({
    cart: p.items,
    orderType: p.orderType,
    tableNumber: p.tableNumber || '1',
    customerName: p.customerName,
    customerPhone: p.customerPhone,
    notes: p.notes,
    paymentMethod: p.paymentMethod,
    cashPaid: p.paymentMethod === 'split' ? p.splitCash : p.paymentMethod === 'cash' ? p.grandTotal : 0,
    cardPaid: p.paymentMethod === 'split' ? p.splitCard : p.paymentMethod === 'card' ? p.grandTotal : 0,
    cashReceived: p.cashReceived,
    discountMode: p.discountMode,
    discountInput: p.discountValue,
    appliedCoupon: null,
    pendingLoyaltyPoints: 0,
    activeQrSourceId: null,
    activeTableTabId: null,
    activeTableTabSentQty: {},
    activeTableTabUpdatedAt: null,
  });
  pos.saveDraftCart(ctx.tenant.id, ctx.branch.id);
  ctx.navigate?.('/pos');
}
