export const DEFAULT_SUPPORT_WHATSAPP = '966556854162';

export type CurrencyCode =
  | 'SAR'
  | 'AED'
  | 'KWD'
  | 'QAR'
  | 'BHD'
  | 'OMR'
  | 'EGP'
  | 'JOD'
  | 'SYP'
  | 'IQD';

export interface CurrencyInfo {
  code: CurrencyCode;
  countryCode: string;
  group: 'gcc' | 'arab';
  flag: string;
  countryAr: string;
  nameAr: string;
  symbol: string;
  decimals: 0 | 2 | 3;
  defaultVat: number;
}

export const SUPPORTED_CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'SAR', countryCode: 'SA', group: 'gcc', flag: '🇸🇦', countryAr: 'السعودية', nameAr: 'الريال السعودي', symbol: 'ر.س', decimals: 2, defaultVat: 15 },
  { code: 'AED', countryCode: 'AE', group: 'gcc', flag: '🇦🇪', countryAr: 'الإمارات', nameAr: 'الدرهم الإماراتي', symbol: 'د.إ', decimals: 2, defaultVat: 5 },
  { code: 'KWD', countryCode: 'KW', group: 'gcc', flag: '🇰🇼', countryAr: 'الكويت', nameAr: 'الدينار الكويتي', symbol: 'د.ك', decimals: 3, defaultVat: 0 },
  { code: 'QAR', countryCode: 'QA', group: 'gcc', flag: '🇶🇦', countryAr: 'قطر', nameAr: 'الريال القطري', symbol: 'ر.ق', decimals: 2, defaultVat: 0 },
  { code: 'BHD', countryCode: 'BH', group: 'gcc', flag: '🇧🇭', countryAr: 'البحرين', nameAr: 'الدينار البحريني', symbol: 'د.ب', decimals: 3, defaultVat: 10 },
  { code: 'OMR', countryCode: 'OM', group: 'gcc', flag: '🇴🇲', countryAr: 'عُمان', nameAr: 'الريال العُماني', symbol: 'ر.ع', decimals: 3, defaultVat: 5 },
  { code: 'EGP', countryCode: 'EG', group: 'arab', flag: '🇪🇬', countryAr: 'مصر', nameAr: 'الجنيه المصري', symbol: 'ج.م', decimals: 2, defaultVat: 14 },
  { code: 'JOD', countryCode: 'JO', group: 'arab', flag: '🇯🇴', countryAr: 'الأردن', nameAr: 'الدينار الأردني', symbol: 'د.أ', decimals: 3, defaultVat: 16 },
  { code: 'SYP', countryCode: 'SY', group: 'arab', flag: '🇸🇾', countryAr: 'سوريا', nameAr: 'الليرة السورية', symbol: 'ل.س', decimals: 0, defaultVat: 0 },
  { code: 'IQD', countryCode: 'IQ', group: 'arab', flag: '🇮🇶', countryAr: 'العراق', nameAr: 'الدينار العراقي', symbol: 'د.ع', decimals: 0, defaultVat: 0 },
] as const;

export const CURRENCY_MAP: Record<CurrencyCode, CurrencyInfo> = SUPPORTED_CURRENCIES.reduce(
  (acc, item) => {
    acc[item.code] = item;
    return acc;
  },
  {} as Record<CurrencyCode, CurrencyInfo>
);

export type PlanId = 'free' | 'basic' | 'pro' | 'enterprise';
export type SubscriptionStatus = 'active' | 'trial' | 'suspended' | 'expired';
export type VatMode = 'exclusive' | 'inclusive' | 'none';
export type StaffRole = 'owner' | 'manager' | 'cashier';
export type DisplayLangMode = 'ar' | 'en' | 'both';

export type FeatureKey =
  | 'qrMenu'
  | 'menuDesigner'
  | 'kdsPager'
  | 'inventoryBom'
  | 'purchases'
  | 'expenses'
  | 'shiftsReturns'
  | 'couponsLoyalty'
  | 'walletPass'
  | 'feedbacks'
  | 'cloudZatca'
  | 'escPos'
  | 'aiAssistant';

export interface FeatureCatalogItem {
  key: FeatureKey;
  icon: string;
  name: string;
  minPlan: PlanId;
}

export const SAAS_FEATURE_CATALOG: readonly FeatureCatalogItem[] = [
  { key: 'qrMenu', icon: '📱', name: 'المنيو الإلكتروني بالباركود', minPlan: 'free' },
  { key: 'menuDesigner', icon: '🎨', name: 'تصميم المنيو وطباعته PDF', minPlan: 'basic' },
  { key: 'kdsPager', icon: '🧁', name: 'شاشة تحضير المعمل المباشرة', minPlan: 'basic' },
  { key: 'inventoryBom', icon: '📦', name: 'مخزون المواد الخام والمقادير والنواقص', minPlan: 'pro' },
  { key: 'purchases', icon: '🛒', name: 'المشتريات والموردون والذمم الآجلة', minPlan: 'basic' },
  { key: 'expenses', icon: '💸', name: 'المصروفات التشغيلية', minPlan: 'free' },
  { key: 'shiftsReturns', icon: '🔐', name: 'الصندوق والورديات والمرتجعات', minPlan: 'free' },
  { key: 'couponsLoyalty', icon: '🎟️', name: 'أكواد الخصم ونقاط الولاء', minPlan: 'pro' },
  { key: 'walletPass', icon: '💳', name: 'بطاقة الولاء الرقمية للجوال', minPlan: 'pro' },
  { key: 'feedbacks', icon: '⭐', name: 'تقييمات وملاحظات العملاء', minPlan: 'basic' },
  { key: 'cloudZatca', icon: '🏛️', name: 'المزامنة السحابية والفوترة الإلكترونية (هيئة الزكاة)', minPlan: 'pro' },
  { key: 'escPos', icon: '🖨️', name: 'الطباعة الحرارية المباشرة للطابعات', minPlan: 'pro' },
  { key: 'aiAssistant', icon: '✨', name: 'المساعد الذكي وتصوير فواتير المشتريات', minPlan: 'enterprise' },
] as const;

export interface PlanDefinition {
  plan_id: PlanId;
  monthly_price: number;
  max_branches: number;
  max_products: number;
  max_staff: number;
  features: Record<FeatureKey, boolean>;
}

export const DEFAULT_PLAN_MATRIX: Record<PlanId, PlanDefinition> = {
  free: {
    plan_id: 'free',
    monthly_price: 0,
    max_branches: 1,
    max_products: 15,
    max_staff: 2,
    features: {
      qrMenu: true,
      menuDesigner: false,
      kdsPager: false,
      inventoryBom: false,
      purchases: false,
      expenses: true,
      shiftsReturns: true,
      couponsLoyalty: false,
      walletPass: false,
      feedbacks: false,
      cloudZatca: false,
      escPos: false,
      aiAssistant: false,
    },
  },
  basic: {
    plan_id: 'basic',
    monthly_price: 149,
    max_branches: 2,
    max_products: 60,
    max_staff: 5,
    features: {
      qrMenu: true,
      menuDesigner: true,
      kdsPager: true,
      inventoryBom: false,
      purchases: true,
      expenses: true,
      shiftsReturns: true,
      couponsLoyalty: false,
      walletPass: false,
      feedbacks: true,
      cloudZatca: false,
      escPos: false,
      aiAssistant: false,
    },
  },
  pro: {
    plan_id: 'pro',
    monthly_price: 299,
    max_branches: 5,
    max_products: 300,
    max_staff: 15,
    features: {
      qrMenu: true,
      menuDesigner: true,
      kdsPager: true,
      inventoryBom: true,
      purchases: true,
      expenses: true,
      shiftsReturns: true,
      couponsLoyalty: true,
      walletPass: true,
      feedbacks: true,
      cloudZatca: true,
      escPos: true,
      aiAssistant: false,
    },
  },
  enterprise: {
    plan_id: 'enterprise',
    monthly_price: 599,
    max_branches: 50,
    max_products: 9999,
    max_staff: 100,
    features: {
      qrMenu: true,
      menuDesigner: true,
      kdsPager: true,
      inventoryBom: true,
      purchases: true,
      expenses: true,
      shiftsReturns: true,
      couponsLoyalty: true,
      walletPass: true,
      feedbacks: true,
      cloudZatca: true,
      escPos: true,
      aiAssistant: true,
    },
  },
};

export interface StaffPermissions {
  canSell: boolean;
  canViewKds: boolean;
  canDiscount: boolean;
  canSellCredit?: boolean;
  canRefund: boolean;
  canManageShift: boolean;
  canViewReports: boolean;
  canManageCatalog: boolean;
  canManagePurchases: boolean;
  canManageExpenses: boolean;
  canManageStaff: boolean;
}

export const PERMISSION_LABELS_AR: Record<keyof StaffPermissions, string> = {
  canSell: 'البيع في الكاشير',
  canViewKds: 'شاشة تحضير المعمل',
  canDiscount: 'تطبيق خصم يدوي',
  canSellCredit: 'البيع بالآجل وتحصيل الذمم',
  canRefund: 'إصدار مرتجع / دائن',
  canManageShift: 'فتح/إغلاق الوردية والصندوق',
  canViewReports: 'التقارير والأرباح',
  canManageCatalog: 'إدارة المنيو والمنشأة',
  canManagePurchases: 'المشتريات والموردون',
  canManageExpenses: 'المصروفات',
  canManageStaff: 'إدارة الموظفين',
};

export const KDS_ONLY_PERMISSIONS: StaffPermissions = {
  canSell: false,
  canViewKds: true,
  canDiscount: false,
  canSellCredit: false,
  canRefund: false,
  canManageShift: false,
  canViewReports: false,
  canManageCatalog: false,
  canManagePurchases: false,
  canManageExpenses: false,
  canManageStaff: false,
};

export const ROLE_DEFAULT_PERMISSIONS: Record<StaffRole, StaffPermissions> = {
  owner: {
    canSell: true,
    canViewKds: true,
    canDiscount: true,
    canSellCredit: true,
    canRefund: true,
    canManageShift: true,
    canViewReports: true,
    canManageCatalog: true,
    canManagePurchases: true,
    canManageExpenses: true,
    canManageStaff: true,
  },
  manager: {
    canSell: true,
    canViewKds: true,
    canDiscount: true,
    canSellCredit: true,
    canRefund: true,
    canManageShift: true,
    canViewReports: true,
    canManageCatalog: true,
    canManagePurchases: true,
    canManageExpenses: true,
    canManageStaff: true,
  },
  cashier: {
    canSell: true,
    canViewKds: true,
    canDiscount: false,
    canSellCredit: false,
    canRefund: false,
    canManageShift: true,
    canViewReports: false,
    canManageCatalog: false,
    canManagePurchases: false,
    canManageExpenses: false,
    canManageStaff: false,
  },
};

export const ZATCA_GENESIS_PIH =
  'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

export const BUSINESS_TYPES = [
  'مخبز وحلويات',
  'معمل حلويات شرقية وغربية',
  'مقهى وحلويات مختصة',
  'مطعم وكافيه',
  'مطعم برجر',
  'مطعم بيتزا',
  'مقهى',
  'بقالة وتموينات',
  'متجر تجزئة',
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const ALLERGEN_LABELS: Record<string, { ar: string; en: string; icon: string }> = {
  gluten: { ar: 'جلوتين', en: 'Gluten', icon: '🌾' },
  dairy: { ar: 'ألبان', en: 'Dairy', icon: '🥛' },
  eggs: { ar: 'بيض', en: 'Eggs', icon: '🥚' },
  nuts: { ar: 'مكسرات', en: 'Nuts', icon: '🥜' },
  sesame: { ar: 'سمسم', en: 'Sesame', icon: '🌱' },
  seafood: { ar: 'مأكولات بحرية', en: 'Seafood', icon: '🦐' },
};

export const CASH_DENOMINATIONS_BY_CURRENCY: Record<CurrencyCode, number[]> = {
  SAR: [5, 10, 20, 50, 100, 200, 500],
  AED: [5, 10, 50, 100, 500],
  QAR: [5, 10, 50, 100, 500],
  KWD: [1, 5, 10, 20],
  BHD: [1, 5, 10, 20],
  OMR: [1, 5, 10, 20, 50],
  JOD: [1, 5, 10, 20, 50],
  EGP: [10, 20, 50, 100, 200],
  SYP: [1000, 2000, 5000],
  IQD: [1000, 5000, 10000, 25000],
};

export const TABLE_PAGINATION_SIZE = 30;

/** Orders that came through a delivery app carry this before the app id in sale_info.channel */
export const APP_CHANNEL_PREFIX = 'app:';
