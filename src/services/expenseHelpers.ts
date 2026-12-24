/**
 * Recurring Fixed Expenses, Quick Sweets-Shop Expense Presets, and Vision OCR Expense Mapping
 */
import { getActivities, getAppPrefs, isFeatureOn } from './appPrefs';
import type {
  Expense,
  ExpenseCostType,
  RecurringExpenseTemplate,
  Tenant,
} from '../contracts/types';
import { inferExpenseCostType } from './financialAnalysis';
import { toLocalDateIso } from './formatters';
import type { OcrExtractedInvoice } from './purchaseOcr';

interface ExpensePreset {
  label: string;
  title: string;
  category: string;
  costType: ExpenseCostType;
}

export const QUICK_SWEETS_EXPENSE_PRESETS: readonly ExpensePreset[] = [
  { label: '⛽ غاز أفران', title: 'غاز أفران المعمل', category: 'كهرباء ومياه', costType: 'variable' },
  { label: '📦 علب وتغليف', title: 'علب وأكياس تغليف حلويات', category: 'تغليف وعبوات', costType: 'variable' },
  { label: '🚚 بنزين وتوصيل', title: 'مصاريف بنزين وتوصيل طلبات', category: 'توصيل وشحن', costType: 'variable' },
  { label: '⚡ كهرباء ومياه', title: 'فاتورة كهرباء ومياه', category: 'كهرباء ومياه', costType: 'variable' },
  { label: '🔧 صيانة معدات', title: 'صيانة أفران ومبردات المعمل', category: 'صيانة', costType: 'variable' },
  { label: '🧹 نظافة وتعقيم', title: 'منظفات وتعقيم المعمل', category: 'أخرى', costType: 'variable' },
  { label: '🏠 إيجار', title: 'إيجار المعمل والمحل', category: 'إيجار', costType: 'fixed' },
  { label: '👥 رواتب', title: 'رواتب العمال والشيف', category: 'رواتب', costType: 'fixed' },
];

const KITCHEN_EXPENSES: readonly ExpensePreset[] = [
  { label: '⛽ غاز المطبخ', title: 'غاز المطبخ', category: 'كهرباء ومياه', costType: 'variable' },
  { label: '📦 علب وأكياس', title: 'علب وأكياس الطلبات', category: 'تغليف وعبوات', costType: 'variable' },
  { label: '🔧 صيانة المطبخ', title: 'صيانة الفرن والشواية والثلاجات', category: 'صيانة', costType: 'variable' },
];
const DELIVERY_COMMISSION: ExpensePreset = { label: '📲 عمولة توصيل', title: 'عمولة تطبيقات التوصيل', category: 'توصيل وشحن', costType: 'variable' };
const COFFEE_EXPENSES: readonly ExpensePreset[] = [
  { label: '☕ صيانة الماكينة', title: 'صيانة ماكينة القهوة والمطحنة', category: 'صيانة', costType: 'variable' },
  { label: '💧 فلاتر ومياه', title: 'فلاتر ومياه الماكينة', category: 'كهرباء ومياه', costType: 'variable' },
  { label: '🥤 أكواب ومناديل', title: 'أكواب وأغطية ومناديل', category: 'تغليف وعبوات', costType: 'variable' },
];
const SHOP_EXPENSES: readonly ExpensePreset[] = [
  { label: '🛍️ أكياس', title: 'أكياس المحل', category: 'تغليف وعبوات', costType: 'variable' },
  { label: '🔧 صيانة', title: 'صيانة الثلاجات والمعدات', category: 'صيانة', costType: 'variable' },
];
const COMMON_EXPENSES: readonly ExpensePreset[] = [
  { label: '⚡ كهرباء ومياه', title: 'فاتورة كهرباء ومياه', category: 'كهرباء ومياه', costType: 'variable' },
  { label: '🧹 نظافة', title: 'منظفات وتعقيم', category: 'أخرى', costType: 'variable' },
  { label: '🏠 إيجار', title: 'إيجار المحل', category: 'إيجار', costType: 'fixed' },
  { label: '👥 رواتب', title: 'رواتب الموظفين', category: 'رواتب', costType: 'fixed' },
];

/** Ready-made expenses for what the shop does; shops that never chose an activity keep the workshop list */
export function getExpensePresets(tenant: Pick<Tenant, 'zatca_config'> | null | undefined): readonly ExpensePreset[] {
  const kinds = new Set(getActivities(getAppPrefs(tenant).activities).map((a) => a.accounts));
  if (kinds.size === 0) return QUICK_SWEETS_EXPENSE_PRESETS;
  const own = [
    ...(kinds.has('kitchen') ? KITCHEN_EXPENSES : []),
    // Once the apps' rates are set the commission is computed by itself
    ...(kinds.has('kitchen') && !isFeatureOn(tenant, 'deliveryApps') ? [DELIVERY_COMMISSION] : []),
    ...(kinds.has('coffee') ? COFFEE_EXPENSES : []),
    ...(kinds.has('shop') ? SHOP_EXPENSES : []),
  ];
  if (!kinds.has('workshop')) return [...own, ...COMMON_EXPENSES];
  return [...own, ...QUICK_SWEETS_EXPENSE_PRESETS];
}

export const STARTER_RECURRING_EXPENSES: ReadonlyArray<Omit<RecurringExpenseTemplate, 'id'>> = [
  { title: 'إيجار المعمل والمحل', category: 'إيجار', amount: 4500, active: true },
  { title: 'رواتب العمال والشيف', category: 'رواتب', amount: 6500, active: true },
  { title: 'إنترنت واتصالات ونظام', category: 'اشتراكات وإنترنت', amount: 350, active: true },
  { title: 'رسوم بلدية وتراخيص (حصة شهرية)', category: 'رسوم وتراخيص', amount: 250, active: true },
];

function normKey(title: string, category: string): string {
  return `${String(title || '').trim().toLowerCase()}|${String(category || '').trim().toLowerCase()}`;
}

/**
 * Returns active recurring fixed expense templates that have NOT yet been posted for `monthKey` (`YYYY-MM`).
 */
export function getMissingRecurringTemplatesForMonth(
  templates: RecurringExpenseTemplate[],
  existingExpenses: Expense[],
  monthKey: string = toLocalDateIso().slice(0, 7)
): RecurringExpenseTemplate[] {
  const existingMonthKeys = new Set(
    existingExpenses
      .filter((e) => String(e.expense_date || '').slice(0, 7) === monthKey)
      .map((e) => normKey(e.title, e.category))
  );
  return templates.filter(
    (tpl) =>
      tpl.active &&
      tpl.title.trim().length > 0 &&
      Number(tpl.amount) > 0 &&
      !existingMonthKeys.has(normKey(tpl.title, tpl.category))
  );
}

export interface ExpenseOcrDraft {
  title: string;
  category: string;
  costType: ExpenseCostType;
  amount: number;
  expenseDate: string;
  notes: string;
}

/**
 * Maps a Cloudflare Workers AI Vision OCR extracted invoice into an Expense draft
 * with smart Arabic category & fixed/variable classification.
 */
export function mapOcrInvoiceToExpenseDraft(
  inv: OcrExtractedInvoice,
  todayIso: string = toLocalDateIso()
): ExpenseOcrDraft {
  const itemSummary = (inv.items || [])
    .map((i) => i.name)
    .filter(Boolean)
    .slice(0, 3)
    .join('، ');
  const combinedText = `${inv.supplier_name || ''} ${itemSummary} ${inv.notes || ''}`.toLowerCase();

  let category = 'أخرى';
  if (/إيجار|ايجار|عقار|rent/i.test(combinedText)) {
    category = 'إيجار';
  } else if (/راتب|رواتب|أجور|اجور|salar/i.test(combinedText)) {
    category = 'رواتب';
  } else if (/إنترنت|انترنت|اتصالات|stc|موبايلي|زين|اشتراك|fiber/i.test(combinedText)) {
    category = 'اشتراكات وإنترنت';
  } else if (/كهرباء|مياه|ماء|غاز|وقود|electricity|water|gas/i.test(combinedText)) {
    category = 'كهرباء ومياه';
  } else if (/علب|كراتين|أكياس|اكياس|تغليف|بلاستيك|ورق|شريط|packaging/i.test(combinedText)) {
    category = 'تغليف وعبوات';
  } else if (/توصيل|شحن|بنزين|محطة|ديزل|delivery|fuel/i.test(combinedText)) {
    category = 'توصيل وشحن';
  } else if (/صيانة|إصلاح|اصلاح|فرن|ثلاجة|تكييف|فني|قطع غيار|maintenance/i.test(combinedText)) {
    category = 'صيانة';
  } else if (/إعلان|اعلان|تسويق|تصميم|سناب|انستقرام|marketing/i.test(combinedText)) {
    category = 'تسويق';
  } else if (/بلدية|رخصة|تأمين|تامين|جوازات|تراخيص|مقيم/i.test(combinedText)) {
    category = 'رسوم وتراخيص';
  }

  const title = inv.supplier_name?.trim()
    ? itemSummary
      ? `${inv.supplier_name.trim()} — ${itemSummary.slice(0, 45)}`
      : `فاتورة ${inv.supplier_name.trim()}`
    : itemSummary
      ? itemSummary.slice(0, 60)
      : 'مصروف من صورة فاتورة';

  const amount =
    Number(inv.total) > 0
      ? Number(inv.total)
      : Number(inv.subtotal) > 0
        ? Number(inv.subtotal)
        : (inv.items || []).reduce((s, i) => s + (Number(i.line_total) || 0), 0);

  const expenseDate =
    inv.purchase_date && /^\d{4}-\d{2}-\d{2}$/.test(inv.purchase_date)
      ? inv.purchase_date
      : todayIso;

  const notes = [
    inv.invoice_number ? `رقم الفاتورة: ${inv.invoice_number}` : '',
    inv.notes || '',
  ]
    .filter(Boolean)
    .join(' • ');

  return {
    title,
    category,
    costType: inferExpenseCostType(category),
    amount: Math.max(0, Number(amount.toFixed(3))),
    expenseDate,
    notes,
  };
}
