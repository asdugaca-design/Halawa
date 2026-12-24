import type { BusinessType } from '../contracts/constants';
import type { AppPrefs, Tenant } from '../contracts/types';
import type { AppSectionKey } from './entitlements';

/** Things a shop can switch off when it does not use them. Everything is on until someone switches it off. */
export const FEATURE_SWITCHES = [
  { key: 'customers', group: 'sales', icon: '👤', name: 'بيانات العميل والملاحظات', hint: 'اسم العميل ورقمه وأسعار الجملة وملاحظة الطلب.' },
  { key: 'discounts', group: 'sales', icon: '🎟️', name: 'الخصم وأكواد الخصم', hint: 'خصم يدوي وكوبونات على الفاتورة.' },
  { key: 'creditSales', group: 'sales', icon: '📋', name: 'البيع بالآجل', hint: 'العميل يستلم الآن ويدفع بعدين.' },
  { key: 'splitPayment', group: 'sales', icon: '🔀', name: 'الدفع المقسّم', hint: 'جزء نقدي وجزء شبكة في نفس الفاتورة.' },
  { key: 'heldOrders', group: 'sales', icon: '⏸️', name: 'تعليق الطلبات', hint: 'ركن طلب والرجوع له بعد خدمة عميل ثاني.' },
  { key: 'weightSales', group: 'sales', icon: '⚖️', name: 'البيع بالوزن والميزان', hint: 'أزرار الوزن وربط الميزان الرقمي.' },
  { key: 'quickItem', group: 'sales', icon: '⚡', name: 'صنف سريع', hint: 'بيع شيء غير مسجّل بكتابة اسمه وسعره.' },
  { key: 'itemOptions', group: 'sales', icon: '🧂', name: 'إضافات الصنف وملاحظاته', hint: 'زر الترس بجانب كل صنف، مثل بدون مكسرات.' },

  { key: 'attendance', group: 'staff', icon: '🕒', name: 'الحضور والانصراف', hint: 'تسجيل دخول وخروج الموظفين برمز PIN.' },
  { key: 'payroll', group: 'staff', icon: '💼', name: 'الرواتب والسلف', hint: 'مسيّر الرواتب والخصومات والسلف.' },

  { key: 'expenses', group: 'money', icon: '💸', name: 'المصروفات', hint: 'إيجار وكهرباء وأي مصروف يومي.' },
  { key: 'purchases', group: 'money', icon: '🛒', name: 'المشتريات والموردون', hint: 'فواتير الشراء وحساب كل مورد.' },

  { key: 'prepScreen', group: 'workshop', icon: '🧁', name: 'شاشة التحضير', hint: 'الطلبات تظهر للمعمل أو المطبخ لتجهيزها.' },
  { key: 'inventory', group: 'workshop', icon: '📦', name: 'المواد الخام والمقادير', hint: 'مخزون الخامات ومقادير كل صنف وتكلفته.' },
  { key: 'production', group: 'workshop', icon: '🔥', name: 'الإنتاج اليومي والتوقعات', hint: 'تسجيل ما تم إنتاجه وتوقع المطلوب.' },
  { key: 'expiry', group: 'workshop', icon: '⏳', name: 'تواريخ الصلاحية', hint: 'متابعة دفعات الخامات قبل انتهائها.' },
  { key: 'stocktake', group: 'workshop', icon: '📝', name: 'الجرد الدوري', hint: 'مقارنة المخزون الفعلي بالمسجّل.' },
  { key: 'transfers', group: 'workshop', icon: '🔁', name: 'التحويل بين الفروع', hint: 'نقل خامات من فرع إلى فرع.' },
  { key: 'boxes', group: 'workshop', icon: '🎁', name: 'العلب المشكّلة', hint: 'علبة بسعر واحد تخصم من محتوياتها.' },

  { key: 'bookings', group: 'extras', icon: '🎂', name: 'حجوزات المناسبات', hint: 'طلبات بموعد تسليم، تُدفع عند الاستلام.' },
  { key: 'quotations', group: 'extras', icon: '📄', name: 'عروض الأسعار', hint: 'عرض سعر يتحول إلى فاتورة.' },
  { key: 'delivery', group: 'extras', icon: '🚚', name: 'التوزيع والمناديب', hint: 'خطوط توزيع على المحلات.' },
  { key: 'trays', group: 'extras', icon: '🍽️', name: 'عُهدة الصواني', hint: 'صواني خرجت مع العملاء ولم ترجع.' },
  { key: 'qrMenu', group: 'extras', icon: '📱', name: 'منيو الباركود', hint: 'يخفي أدوات المنيو من النظام. الباركود المطبوع عند العملاء يظل يعمل.' },
  { key: 'loyalty', group: 'extras', icon: '💳', name: 'بطاقة الولاء الرقمية', hint: 'بطاقة نقاط على جوال العميل.' },
  { key: 'aiAssistant', group: 'extras', icon: '✨', name: 'المساعد الذكي', hint: 'زر المساعد أعلى الشاشة.' },
] as const;

export type FeatureSwitchKey = (typeof FEATURE_SWITCHES)[number]['key'];
export type FeatureGroup = (typeof FEATURE_SWITCHES)[number]['group'];
export type PosView = 'simple' | 'pro';

export const FEATURE_GROUPS: ReadonlyArray<{ id: FeatureGroup; title: string }> = [
  { id: 'sales', title: 'شاشة المبيعات' },
  { id: 'staff', title: 'الموظفون' },
  { id: 'money', title: 'المصروفات والمشتريات' },
  { id: 'workshop', title: 'المعمل والمخزون' },
  { id: 'extras', title: 'خدمات إضافية' },
];

const allExcept = (on: readonly FeatureSwitchKey[]): FeatureSwitchKey[] =>
  FEATURE_SWITCHES.map((f) => f.key).filter((k) => !on.includes(k));

export const PRESETS: ReadonlyArray<{
  id: string;
  icon: string;
  name: string;
  hint: string;
  prefs: { pos_view: PosView; off: FeatureSwitchKey[] };
}> = [
  {
    id: 'sell-only',
    icon: '🛍️',
    name: 'بيع فقط',
    hint: 'كاشير بسيط وفواتير ومصروفات. مناسب لأي محل صغير.',
    prefs: { pos_view: 'simple', off: allExcept(['expenses', 'discounts']) },
  },
  {
    id: 'shop-workshop',
    icon: '🧁',
    name: 'محل ومعمل',
    hint: 'بيع بسيط مع الخامات والمشتريات والإنتاج والحجوزات.',
    prefs: {
      pos_view: 'simple',
      off: allExcept([
        'customers', 'discounts', 'weightSales', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
        'prepScreen', 'inventory', 'production', 'boxes', 'bookings',
      ]),
    },
  },
  {
    id: 'everything',
    icon: '🏢',
    name: 'كل المميزات',
    hint: 'الشاشة الاحترافية وكل الأقسام.',
    prefs: { pos_view: 'pro', off: [] },
  },
];

/** What each kind of business needs from day one. The keys are the business types offered at signup. */
export const BUSINESS_SETUP: Readonly<Record<BusinessType, { icon: string; hint: string; on: readonly FeatureSwitchKey[] }>> = {
  'مخبز وحلويات': {
    icon: '🧁',
    hint: 'بيع وإنتاج وحجوزات مناسبات',
    on: [
      'customers', 'discounts', 'weightSales', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'production', 'boxes', 'bookings',
    ],
  },
  'معمل حلويات شرقية وغربية': {
    icon: '🏭',
    hint: 'إنتاج وتوزيع على المحلات بالآجل',
    on: [
      'customers', 'discounts', 'creditSales', 'weightSales', 'expenses', 'purchases', 'prepScreen', 'inventory',
      'production', 'expiry', 'boxes', 'bookings', 'quotations', 'delivery', 'trays',
    ],
  },
  'مقهى وحلويات مختصة': {
    icon: '☕',
    hint: 'مشروبات بإضافات ومنيو باركود',
    on: ['discounts', 'heldOrders', 'itemOptions', 'expenses', 'purchases', 'prepScreen', 'inventory', 'qrMenu', 'loyalty'],
  },
  'مطعم وكافيه': {
    icon: '🍽️',
    hint: 'طلبات للمطبخ ومنيو باركود',
    on: [
      'customers', 'discounts', 'splitPayment', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'qrMenu',
    ],
  },
  'بقالة وتموينات': {
    icon: '🥫',
    hint: 'بيع سريع وبالوزن وعلى الحساب',
    on: ['customers', 'discounts', 'creditSales', 'heldOrders', 'weightSales', 'quickItem', 'expenses', 'purchases', 'expiry'],
  },
  'متجر تجزئة': {
    icon: '🛍️',
    hint: 'بيع وفواتير ومشتريات',
    on: ['customers', 'discounts', 'heldOrders', 'quickItem', 'expenses', 'purchases'],
  },
};

/** A beginner starts with only what the business needs; a professional starts with everything */
export function getStarterPrefs(businessType: BusinessType, view: PosView): { pos_view: PosView; off: FeatureSwitchKey[] } {
  return { pos_view: view, off: view === 'pro' ? [] : allExcept(BUSINESS_SETUP[businessType].on) };
}

type PrefsTenant = Pick<Tenant, 'zatca_config'> | null | undefined;

export function getAppPrefs(tenant: PrefsTenant): AppPrefs {
  const raw = tenant?.zatca_config?.app_prefs;
  return {
    pos_view: raw?.pos_view === 'simple' ? 'simple' : 'pro',
    off: Array.isArray(raw?.off) ? raw.off : [],
    ...(raw?.staff_view ? { staff_view: raw.staff_view } : {}),
  };
}

/** The owner's choice for this person, or the shop's choice when none was made */
export function getStaffView(tenant: PrefsTenant, staffId: string): PosView {
  const prefs = getAppPrefs(tenant);
  const own = prefs.staff_view?.[staffId];
  return own === 'simple' || own === 'pro' ? own : prefs.pos_view;
}

export function isFeatureOn(tenant: PrefsTenant, key: FeatureSwitchKey): boolean {
  return !getAppPrefs(tenant).off.includes(key);
}

const SECTION_SWITCHES: Partial<Record<AppSectionKey, readonly FeatureSwitchKey[]>> = {
  purchases: ['purchases'],
  expenses: ['expenses'],
  'qr-studio': ['qrMenu'],
  kds: ['prepScreen', 'inventory', 'production', 'expiry', 'stocktake', 'transfers'],
};

/** A page disappears only when everything inside it is switched off */
export function isSectionOn(tenant: PrefsTenant, section: AppSectionKey): boolean {
  const keys = SECTION_SWITCHES[section];
  return !keys || keys.some((k) => isFeatureOn(tenant, k));
}

export function getSectionSwitches(section: AppSectionKey): readonly FeatureSwitchKey[] {
  return SECTION_SWITCHES[section] || [];
}

const POS_VIEW_KEY = 'halawa_pos_view';

/** A person may switch on this device, until the owner changes the choice made for them */
export function readDevicePosView(tenantId: string, staffId: string, ownerView: PosView): PosView {
  try {
    const [base, view] = (localStorage.getItem(`${POS_VIEW_KEY}:${tenantId}:${staffId}`) || '').split('|');
    if (base === ownerView && (view === 'simple' || view === 'pro')) return view;
  } catch {
    // Restricted storage: use the owner's choice
  }
  return ownerView;
}

export function saveDevicePosView(tenantId: string, staffId: string, ownerView: PosView, view: PosView): void {
  try {
    localStorage.setItem(`${POS_VIEW_KEY}:${tenantId}:${staffId}`, `${ownerView}|${view}`);
  } catch {
    // The choice lasts until the page is closed
  }
}
