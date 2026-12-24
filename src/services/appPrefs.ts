import type { BusinessType } from '../contracts/constants';
import type { AppPrefs, DeliveryApp, StampsConfig, Tenant } from '../contracts/types';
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

/** Tools for restaurants and coffee shops. Off until the shop chooses them, so running shops see no change */
export const OPTIONAL_SWITCHES = [
  { key: 'sizes', group: 'menu', icon: '📏', name: 'المقاسات والأحجام', hint: 'صغير ووسط وكبير، لكل مقاس سعره ومقاديره.' },
  { key: 'choices', group: 'menu', icon: '🥛', name: 'اختيارات الصنف', hint: 'اختيار واحد من مجموعة، مثل نوع الحليب أو السكر أو الأطراف.' },
  { key: 'halfHalf', group: 'menu', icon: '🍕', name: 'نص ونص', hint: 'بيتزا نصها نوع والنص الثاني نوع آخر.' },
  { key: 'combos', group: 'menu', icon: '🍟', name: 'وجبات الكومبو', hint: 'ساندوتش وبطاطس ومشروب بسعر واحد.' },
  { key: 'preps', group: 'menu', icon: '🥣', name: 'خامات تجهّزها بنفسك', hint: 'عجنة أو صوص: سجّل ما دخلها وكم طلع منها.' },
  { key: 'channels', group: 'menu', icon: '🛵', name: 'نوع الطلب', hint: 'محلي أو سفري أو توصيل أو سيارة.' },
  { key: 'deliveryApps', group: 'menu', icon: '📲', name: 'تطبيقات التوصيل وعمولتها', hint: 'تعرف ربحك بعد عمولة كل تطبيق.' },
  { key: 'stamps', group: 'menu', icon: '🎫', name: 'بطاقة الأختام', hint: 'اشترِ 9 والعاشر مجانًا، برقم جوال العميل.' },
] as const;

export const ALL_SWITCHES = [...FEATURE_SWITCHES, ...OPTIONAL_SWITCHES];

export type OptionalSwitchKey = (typeof OPTIONAL_SWITCHES)[number]['key'];
export type FeatureSwitchKey = (typeof FEATURE_SWITCHES)[number]['key'];
export type SwitchKey = FeatureSwitchKey | OptionalSwitchKey;
export type FeatureGroup = (typeof ALL_SWITCHES)[number]['group'];
export type PosView = 'simple' | 'pro';

export const FEATURE_GROUPS: ReadonlyArray<{ id: FeatureGroup; title: string }> = [
  { id: 'sales', title: 'شاشة المبيعات' },
  { id: 'menu', title: 'المطعم والمقهى' },
  { id: 'staff', title: 'الموظفون' },
  { id: 'money', title: 'المصروفات والمشتريات' },
  { id: 'workshop', title: 'المعمل والمخزون' },
  { id: 'extras', title: 'خدمات إضافية' },
];

const allExcept = (on: readonly FeatureSwitchKey[]): FeatureSwitchKey[] =>
  FEATURE_SWITCHES.map((f) => f.key).filter((k) => !on.includes(k));

const OPTIONAL_KEYS: readonly string[] = OPTIONAL_SWITCHES.map((f) => f.key);
const isOptional = (key: SwitchKey): key is OptionalSwitchKey => OPTIONAL_KEYS.includes(key);

export const PRESETS: ReadonlyArray<{
  id: string;
  icon: string;
  name: string;
  hint: string;
  prefs: { pos_view: PosView; off: FeatureSwitchKey[]; on: OptionalSwitchKey[] };
}> = [
  {
    id: 'sell-only',
    icon: '🛍️',
    name: 'بيع فقط',
    hint: 'كاشير بسيط وفواتير ومصروفات. مناسب لأي محل صغير.',
    prefs: { pos_view: 'simple', off: allExcept(['expenses', 'discounts']), on: [] },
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
      on: [],
    },
  },
  {
    id: 'everything',
    icon: '🏢',
    name: 'كل المميزات',
    hint: 'الشاشة الاحترافية وكل الأقسام.',
    prefs: { pos_view: 'pro', off: [], on: OPTIONAL_SWITCHES.map((f) => f.key) },
  },
];

/** Which accounts screen suits an activity */
export type AccountsProfile = 'kitchen' | 'coffee' | 'workshop' | 'shop';

interface ActivitySetup {
  id: string;
  icon: string;
  /** Short name used beside other activities */
  name: string;
  /** As read after a noun: «حسابات مطعم البيتزا» */
  title: string;
  hint: string;
  accounts: AccountsProfile;
  on: readonly FeatureSwitchKey[];
  extra: readonly OptionalSwitchKey[];
}

/** What each kind of business needs from day one. The keys are the business types offered at signup. */
export const BUSINESS_SETUP: Readonly<Record<BusinessType, ActivitySetup>> = {
  'مخبز وحلويات': {
    id: 'sweets',
    title: 'محل الحلويات',
    icon: '🧁',
    name: 'محل حلويات',
    accounts: 'workshop',
    extra: [],
    hint: 'بيع وإنتاج وحجوزات مناسبات',
    on: [
      'customers', 'discounts', 'weightSales', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'production', 'boxes', 'bookings',
    ],
  },
  'معمل حلويات شرقية وغربية': {
    id: 'workshop',
    title: 'معمل الحلويات',
    icon: '🏭',
    name: 'معمل حلويات',
    accounts: 'workshop',
    extra: [],
    hint: 'إنتاج وتوزيع على المحلات بالآجل',
    on: [
      'customers', 'discounts', 'creditSales', 'weightSales', 'expenses', 'purchases', 'prepScreen', 'inventory',
      'production', 'expiry', 'boxes', 'bookings', 'quotations', 'delivery', 'trays',
    ],
  },
  'مقهى وحلويات مختصة': {
    id: 'coffee-sweets',
    title: 'المقهى والحلويات',
    icon: '🍰',
    name: 'مقهى وحلويات',
    accounts: 'coffee',
    extra: ['sizes', 'choices', 'stamps', 'channels'],
    hint: 'مشروبات وقطع حلا ومنيو باركود',
    on: ['discounts', 'heldOrders', 'itemOptions', 'expenses', 'purchases', 'prepScreen', 'inventory', 'qrMenu', 'loyalty'],
  },
  'مطعم وكافيه': {
    id: 'restaurant',
    title: 'المطعم',
    icon: '🍽️',
    name: 'مطعم',
    accounts: 'kitchen',
    extra: ['sizes', 'choices', 'combos', 'channels', 'deliveryApps'],
    hint: 'طلبات للمطبخ ومنيو باركود',
    on: [
      'customers', 'discounts', 'splitPayment', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'qrMenu',
    ],
  },
  'بقالة وتموينات': {
    id: 'grocery',
    title: 'البقالة',
    icon: '🥫',
    name: 'بقالة',
    accounts: 'shop',
    extra: [],
    hint: 'بيع سريع وبالوزن وعلى الحساب',
    on: ['customers', 'discounts', 'creditSales', 'heldOrders', 'weightSales', 'quickItem', 'expenses', 'purchases', 'expiry'],
  },
  'مطعم برجر': {
    id: 'burger',
    title: 'مطعم البرجر',
    icon: '🍔',
    name: 'برجر',
    accounts: 'kitchen',
    extra: ['sizes', 'choices', 'combos', 'preps', 'channels', 'deliveryApps'],
    hint: 'كومبو وإضافات وتوصيل',
    on: [
      'customers', 'discounts', 'splitPayment', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'stocktake', 'qrMenu',
    ],
  },
  'مطعم بيتزا': {
    id: 'pizza',
    title: 'مطعم البيتزا',
    icon: '🍕',
    name: 'بيتزا',
    accounts: 'kitchen',
    extra: ['sizes', 'choices', 'halfHalf', 'combos', 'preps', 'channels', 'deliveryApps'],
    hint: 'مقاسات ونص ونص وتوصيل',
    on: [
      'customers', 'discounts', 'splitPayment', 'heldOrders', 'itemOptions', 'expenses', 'purchases',
      'prepScreen', 'inventory', 'stocktake', 'qrMenu',
    ],
  },
  'مقهى': {
    id: 'coffee',
    title: 'المقهى',
    icon: '☕',
    name: 'قهوة',
    accounts: 'coffee',
    extra: ['sizes', 'choices', 'stamps', 'channels'],
    hint: 'أحجام وأنواع حليب وأختام',
    on: [
      'customers', 'discounts', 'heldOrders', 'itemOptions', 'expenses', 'purchases', 'prepScreen', 'inventory',
      'stocktake', 'qrMenu', 'loyalty',
    ],
  },
  'متجر تجزئة': {
    id: 'retail',
    title: 'المتجر',
    icon: '🛍️',
    name: 'متجر',
    accounts: 'shop',
    extra: [],
    hint: 'بيع وفواتير ومشتريات',
    on: ['customers', 'discounts', 'heldOrders', 'quickItem', 'expenses', 'purchases'],
  },
};

export const ACTIVITIES: ReadonlyArray<ActivitySetup & { type: BusinessType }> = (
  Object.entries(BUSINESS_SETUP) as Array<[BusinessType, ActivitySetup]>
).map(([type, setup]) => ({ ...setup, type }));

export function getActivities(ids: readonly string[] | undefined): Array<ActivitySetup & { type: BusinessType }> {
  return (ids || []).flatMap((id) => ACTIVITIES.find((a) => a.id === id) || []);
}

/** Every switch the chosen activities need together */
export function getActivityPrefs(ids: readonly string[]): Required<Pick<AppPrefs, 'off' | 'on' | 'activities'>> {
  const chosen = getActivities(ids);
  return {
    off: allExcept(chosen.flatMap((a) => a.on)),
    on: OPTIONAL_SWITCHES.map((f) => f.key).filter((k) => chosen.some((a) => a.extra.includes(k))),
    activities: chosen.map((a) => a.id),
  };
}

/** A beginner starts with only what the business needs; a professional starts with everything it could use */
export function getStarterPrefs(businessType: BusinessType | readonly BusinessType[], view: PosView): AppPrefs {
  const types = typeof businessType === 'string' ? [businessType] : businessType;
  const own = getActivityPrefs(types.map((t) => BUSINESS_SETUP[t].id));
  return { pos_view: view, ...own, off: view === 'pro' ? [] : own.off };
}

/** What would appear and disappear if these preferences were applied, for the owner to read first */
export function previewSwitches(prev: AppPrefs, next: Pick<AppPrefs, 'off' | 'on'>): { shown: SwitchKey[]; hidden: SwitchKey[] } {
  const isOn = (p: Pick<AppPrefs, 'off' | 'on'>, k: SwitchKey) => (isOptional(k) ? Boolean(p.on?.includes(k)) : !p.off.includes(k));
  const keys = ALL_SWITCHES.map((f) => f.key);
  return {
    shown: keys.filter((k) => !isOn(prev, k) && isOn(next, k)),
    hidden: keys.filter((k) => isOn(prev, k) && !isOn(next, k)),
  };
}

export function toggleSwitch(prefs: AppPrefs, key: SwitchKey): AppPrefs {
  const flip = (list: readonly string[]) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  return isOptional(key) ? { ...prefs, on: flip(prefs.on || []) } : { ...prefs, off: flip(prefs.off) };
}

type PrefsTenant = Pick<Tenant, 'zatca_config'> | null | undefined;

export function getAppPrefs(tenant: PrefsTenant): AppPrefs {
  const raw = tenant?.zatca_config?.app_prefs;
  return {
    pos_view: raw?.pos_view === 'simple' ? 'simple' : 'pro',
    off: Array.isArray(raw?.off) ? raw.off : [],
    ...(raw?.staff_view ? { staff_view: raw.staff_view } : {}),
    ...(Array.isArray(raw?.on) ? { on: raw.on } : {}),
    ...(Array.isArray(raw?.activities) ? { activities: raw.activities } : {}),
    ...(raw?.category_activity ? { category_activity: raw.category_activity } : {}),
    ...(raw?.cost_limit ? { cost_limit: raw.cost_limit } : {}),
    ...(raw?.half_price ? { half_price: raw.half_price } : {}),
    ...(Array.isArray(raw?.delivery_apps) ? { delivery_apps: raw.delivery_apps } : {}),
    ...(raw?.stamps ? { stamps: { ...DEFAULT_STAMPS, ...raw.stamps } } : {}),
    ...(raw?.preps ? { preps: raw.preps } : {}),
  };
}

export const DEFAULT_COST_LIMIT = 35;
export const DEFAULT_STAMPS: StampsConfig = { target: 9, category_ids: [] };

export function getStampsConfig(tenant: PrefsTenant): StampsConfig | null {
  if (!isFeatureOn(tenant, 'stamps')) return null;
  const cfg = getAppPrefs(tenant).stamps || DEFAULT_STAMPS;
  return { target: Math.max(1, Math.floor(Number(cfg.target) || DEFAULT_STAMPS.target)), category_ids: cfg.category_ids || [] };
}

export function getDeliveryApps(tenant: PrefsTenant): DeliveryApp[] {
  return isFeatureOn(tenant, 'deliveryApps') ? getAppPrefs(tenant).delivery_apps || [] : [];
}

/** The owner's choice for this person, or the shop's choice when none was made */
export function getStaffView(tenant: PrefsTenant, staffId: string): PosView {
  const prefs = getAppPrefs(tenant);
  const own = prefs.staff_view?.[staffId];
  return own === 'simple' || own === 'pro' ? own : prefs.pos_view;
}

export function isFeatureOn(tenant: PrefsTenant, key: SwitchKey): boolean {
  const prefs = tenant?.zatca_config?.app_prefs;
  const list = isOptional(key) ? prefs?.on : prefs?.off;
  return isOptional(key) === (Array.isArray(list) && list.includes(key));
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
