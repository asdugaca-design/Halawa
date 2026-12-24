import type {
  CurrencyCode,
  DisplayLangMode,
  FeatureKey,
  PlanId,
  StaffPermissions,
  StaffRole,
  SubscriptionStatus,
  VatMode,
} from './constants';

export interface DeliveryZone {
  id: string;
  name_ar: string;
  name_en?: string;
  fee: number;
  min_order: number;
  eta_minutes: number;
  active: boolean;
}

export interface DeliveryZonesConfig {
  enabled: boolean;
  free_delivery_threshold: number;
  default_eta_minutes: number;
  zones: DeliveryZone[];
}

export interface WhatsAppAutomationConfig {
  provider: 'wa_me' | 'evolution_api' | 'waha';
  baseUrl: string;
  instanceName: string;
  apiKey: string;
  autoSendInvoice: boolean;
  autoSendReadyAlert: boolean;
  invoiceHeader?: string;
  creditReminderFooter?: string;
}

export interface RecurringExpenseTemplate {
  id: string;
  title: string;
  category: string;
  amount: number;
  active: boolean;
}

export interface MenuDesignConfig {
  themePreset: 'modern-light' | 'warm-cafe' | 'luxury-dark' | 'minimal-editorial';
  layout: 'cards' | 'hero-photo' | 'grid' | 'editorial' | 'compact';
  categoryStyle: 'pills' | 'icon-circles' | 'underline';
  headerStyle: 'gradient' | 'clean' | 'cover';
  headerAlign: 'right' | 'center';
  fontFamily: 'cairo' | 'tajawal' | 'almarai' | 'amiri';
  fontScale: 'normal' | 'large';
  cornerStyle: 'rounded' | 'sharp' | 'balanced';
  priceStyle: 'clean' | 'pill' | 'accent';
  cardStyle: 'bordered' | 'elevated' | 'flat';
  bgPattern: 'none' | 'dots' | 'grid';
  logoShape: 'rounded' | 'circle' | 'square';
  coverHeight: 'compact' | 'medium' | 'tall';
  promoStyle: 'amber' | 'forest' | 'slate';
  menuMode: 'ordering' | 'view-only';
  useCustomColors: boolean;
  customPrimary: string;
  customAccent: string;
  customBgColor: string;
  coverImage: string;
  tagline: string;
  promoText: string;
  featuredTitle: string;
  featuredProductIds: string[];
  showSearchBar: boolean;
  showImages: boolean;
  showDescriptions: boolean;
  showCaloriesAndTags: boolean;
  showPopularSection: boolean;
  showWaiterButton: boolean;
  showLangSwitcher: boolean;
  showStoriesBar: boolean;
  showActiveCouponsInMenu: boolean;
  showSoldOutItems: boolean;
  /** Hides dine-in tables, open table tabs, and waiter calls across POS & public menu (e.g. sweets shops/bakeries) */
  disableTables?: boolean;
  /** Prompts/highlights dual customer + preparation ticket printing on checkout */
  autoPrintPrepTicket?: boolean;
  /** Number of operating days per month used for daily break-even calculation (default 30) */
  workingDaysPerMonth?: number;
  /** Optional planned monthly fixed overhead budget used for break-even when set > 0 */
  monthlyFixedOverheadOverride?: number | null;
  /** Commission-free self-delivery zones & fees for Public QR Menu */
  deliveryConfig?: DeliveryZonesConfig;
  /** Recurring monthly fixed expenses templates (rent, salaries, internet) for 1-click posting */
  recurringExpenses?: RecurringExpenseTemplate[];
  wifiInfo: string;
  workingHours: string;
  instagramHandle: string;
  whatsappNumber: string;
  mapsUrl: string;
}

export interface QRDesignConfig {
  cardTheme: 'royal_brand' | 'minimal_white' | 'luxury_dark' | 'warm_cafe' | 'modern_accent';
  cardCorners: 'rounded' | 'balanced' | 'sharp' | 'pill';
  dotStyle: 'square' | 'rounded' | 'dots' | 'diamond';
  eyeStyle: 'square' | 'rounded' | 'circle';
  qrDarkColor: string;
  qrEyeColor: string;
  qrBgColor: string;
  centerLogo: 'brand' | 'emoji' | 'scan_icon' | 'none';
  centerIcon: string;
  showHeaderLogo: boolean;
  showTableBadge: boolean;
  headlineText: string;
  sublineText: string;
}

export interface WalletPassConfig {
  enabled: boolean;
  title: string;
  rewardText: string;
  bgColor: string;
  accentColor: string;
  textColor: string;
  stampsTarget: number;
  geofenceMessage: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  signerEndpointUrl: string;
  applePassTypeId: string;
  appleTeamId: string;
  googleIssuerId: string;
  googleClassId: string;
}

/** Card acquiring fee, as a blended % of card sales including the bank's VAT on fees */
export interface CardFeeConfig {
  rate: number;
  source: 'statement' | 'contract';
  mada?: number;
  credit?: number;
  creditShare?: number;
  addVat?: boolean;
  updated_at: string;
}

export interface ZatcaConfig {
  env: 'sandbox' | 'simulation' | 'production';
  icv: number;
  last_pih: string;
  street: string;
  building: string;
  district: string;
  city: string;
  postal_code: string;
  proxy_url: string;
  /** Kept in this private JSON column so existing databases need no migration */
  card_fees?: CardFeeConfig;
  /** Work hours and payroll rules, kept here for the same reason */
  attendance?: AttendanceConfig;
  /** Which features the shop uses, and how the sales screen looks */
  app_prefs?: AppPrefs;
}

export interface AppPrefs {
  pos_view: 'simple' | 'pro';
  /** Keys from FEATURE_SWITCHES that the shop switched off */
  off: string[];
  /** Staff whose screens differ from pos_view, by staff id */
  staff_view?: Record<string, 'simple' | 'pro'>;
  /** Keys from OPTIONAL_SWITCHES that the shop switched on */
  on?: string[];
  /** What the shop does (ids from ACTIVITIES); decides which accounts it sees */
  activities?: string[];
  /** Which activity each menu category belongs to, when the shop has more than one */
  category_activity?: Record<string, string>;
  /** Food cost above this share of the price raises a warning */
  cost_limit?: number;
  /** Price of a half-and-half item: the dearer half, or the average of both */
  half_price?: 'max' | 'avg';
  delivery_apps?: DeliveryApp[];
  stamps?: StampsConfig;
  /** How each kitchen-made material (dough, sauce) is prepared, by its material id */
  preps?: Record<string, PrepRecipe>;
}

export interface DeliveryApp {
  id: string;
  name: string;
  /** Commission as % of the sale before VAT */
  rate: number;
}

/** Buy N, get the next one free */
export interface StampsConfig {
  target: number;
  /** Categories whose items earn a stamp; empty means every item */
  category_ids: string[];
}

export interface PrepRecipe {
  yield_qty: number;
  lines: MaterialUse[];
}

export interface MaterialUse {
  material_id: string;
  qty: number;
}

export interface AttendancePersonConfig {
  start?: string;
  end?: string;
  off_days?: number[];
  /** Not tracked: never counted late or absent */
  skip?: boolean;
}

export interface AttendanceConfig {
  start: string;
  end: string;
  grace_minutes: number;
  /** 0 = Sunday … 6 = Saturday */
  off_days: number[];
  overtime_multiplier: number;
  deduct_late: boolean;
  deduct_absence: boolean;
  pay_overtime: boolean;
  /** Absence is counted from this date; set when the owner first saves the hours */
  counted_from: string;
  people: Record<string, AttendancePersonConfig>;
}

export interface Tenant {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  business_type: string;
  logo_url: string;
  logo_emoji: string;
  primary_color: string;
  accent_color: string;
  vat_number: string;
  cr_number: string;
  address: string;
  phone: string;
  footer_note: string;
  currency_code: CurrencyCode;
  currency_symbol: string;
  vat_mode: VatMode;
  vat_rate: number;
  table_count: number;
  plan_id: PlanId;
  subscription_status: SubscriptionStatus;
  expires_at: string;
  feature_overrides: Partial<Record<FeatureKey, boolean>> | null;
  max_branches_override?: number | null;
  max_products_override?: number | null;
  max_staff_override?: number | null;
  monthly_price_override?: number | null;
  menu_design: MenuDesignConfig;
  qr_design: QRDesignConfig;
  wallet_pass?: WalletPassConfig;
  zatca_config: ZatcaConfig;
  whatsapp_config?: WhatsAppAutomationConfig;
  active_branch_id?: string;
  sound_enabled?: boolean;
  pos_lang_mode?: DisplayLangMode;
  kds_lang_mode?: DisplayLangMode;
  menu_lang_mode?: DisplayLangMode;
  created_at: string;
  updated_at: string;
}

export interface Branch {
  id: string;
  tenant_id: string;
  name: string;
  address: string;
  phone: string;
  is_main: boolean;
  active: boolean;
  created_at?: string;
}

export interface StaffMember {
  id: string;
  tenant_id: string;
  branch_id: string;
  auth_user_id: string | null;
  name: string;
  username: string;
  role: StaffRole;
  pin_hash: string;
  active: boolean;
  permissions: StaffPermissions;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  tenant_id: string;
  name_ar: string;
  name_en: string;
  emoji: string;
  sort_order: number;
  active: boolean;
  updated_at?: string;
}

export interface ProductModifier {
  id: string;
  name_ar: string;
  name_en: string;
  price: number;
  /** Optional wholesale unit price automatically applied to wholesale/B2B shop customers */
  wholesale_price?: number | null;
  cost: number;
  /** Choices of one group replace each other (size, milk, crust). Without a group it is a free add-on */
  group?: string;
  /** size: carries the whole recipe of that size. half: the other half of a half-and-half item */
  kind?: 'size' | 'half';
  /** Materials taken from stock for one unit */
  uses?: MaterialUse[];
  /** Sizes only: how much of each add-on this size takes, compared with the smallest */
  extra_factor?: number;
  /** The choice is another menu item, such as the drink of a combo */
  product_id?: string;
}

export interface ProductRemoval {
  id: string;
  name_ar: string;
  name_en: string;
  /** Materials that stay in stock when this is chosen, one id per branch */
  material_ids?: string[];
}

export interface ProductTags {
  spicy: boolean;
  isNew: boolean;
  veg: boolean;
  /** Can be sold as half of a half-and-half item */
  half?: boolean;
  /** Its cost was taken from the recipe, so it follows today's material prices */
  auto_cost?: boolean;
}

/** Contents of an assorted box sold at one price */
export interface BoxConfig {
  components: Array<{ product_id: string; qty: number }>;
  /** Materials used by the box itself: carton, ribbon, sticker */
  packaging: Array<{ material_id: string; qty: number }>;
  /** combo: a meal at one price, counted as a combo in the accounts */
  kind?: 'combo';
}

export interface Product {
  id: string;
  tenant_id: string;
  category_id: string;
  name_ar: string;
  name_en: string;
  description: string;
  barcode: string;
  emoji: string;
  image_url: string;
  price: number;
  /** Optional wholesale unit price automatically applied to wholesale/B2B shop customers */
  wholesale_price?: number | null;
  cost: number;
  calories: number | null;
  tags: ProductTags;
  allergens: string[];
  modifiers: ProductModifier[];
  removals: ProductRemoval[];
  available: boolean;
  box_config?: BoxConfig | null;
  updated_at: string;
}

export interface RawMaterial {
  id: string;
  tenant_id: string;
  branch_id: string;
  name: string;
  category: string;
  unit: string;
  current_stock: number;
  min_threshold: number;
  unit_cost: number;
  updated_at: string;
}

export interface ProductRecipe {
  id: string;
  tenant_id: string;
  product_id: string;
  material_id: string;
  qty_per_unit: number;
}

export type InventoryBatchStatus = 'active' | 'depleted' | 'disposed';

export interface InventoryBatch {
  id: string;
  tenant_id: string;
  branch_id: string;
  material_id: string;
  material_name: string;
  unit: string;
  batch_code: string;
  qty_initial: number;
  qty_remaining: number;
  unit_cost: number;
  manufactured_date: string | null;
  expiry_date: string | null;
  status: InventoryBatchStatus;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type StockMovementReason = 'sale' | 'purchase' | 'return_restock' | 'manual_adjust' | 'waste';

export interface StockMovement {
  id: string;
  tenant_id: string;
  branch_id: string;
  material_id: string;
  material_name?: string;
  unit?: string;
  delta_qty: number;
  balance_after?: number;
  reason_type: StockMovementReason;
  ref_id: string;
  actor_name: string;
  note?: string;
  created_at: string;
}

export interface CashMovement {
  id: string;
  type: 'in' | 'out';
  amount: number;
  reason: string;
  actor_name: string;
  created_at: string;
}

export interface ShiftSnapshot {
  orders_count: number;
  returns_count: number;
  opening_cash: number;
  cash_sales: number;
  card_sales: number;
  /** Part of card_sales collected by delivery apps, so it never passed through the card terminal */
  app_sales?: number;
  credit_sales?: number;
  credit_cash_collections?: number;
  credit_card_collections?: number;
  total_sales_with_vat: number;
  net_sales_with_vat: number;
  total_vat_collected: number;
  total_discounts: number;
  cash_refunds: number;
  card_refunds: number;
  /** Returns deducted from the customer's debt: no money left the drawer or the card terminal */
  credit_refunds?: number;
  total_cash_in: number;
  total_cash_out: number;
  expected_cash: number;
}

export interface Shift {
  id: string;
  tenant_id: string;
  branch_id: string;
  shift_number: string;
  status: 'open' | 'closed';
  opened_by_staff_id: string;
  opened_by_name: string;
  closed_by_staff_id: string | null;
  closed_by_name: string;
  opening_cash: number;
  cash_movements: CashMovement[];
  expected_cash: number;
  actual_cash: number | null;
  variance: number | null;
  z_snapshot: ShiftSnapshot | null;
  notes: string;
  opened_at: string;
  closed_at: string | null;
}

export interface OrderItem {
  cart_key: string;
  product_id: string;
  name_ar: string;
  name_en: string;
  emoji: string;
  qty: number;
  unit_price: number;
  unit_cost: number;
  modifiers: ProductModifier[];
  removals: ProductRemoval[];
  item_note: string;
  /** What one unit really takes from stock; when missing, the item's plain recipe applies */
  uses?: MaterialUse[];
  /** Units given free by the stamp card */
  free_qty?: number;
}

/** How the order reached the shop, and what that cost */
export interface SaleInfo {
  /** dine_in, takeaway, delivery, car, or app:<id> */
  channel?: string;
  channel_name?: string;
  fee_rate?: number;
  /** App commission in money, on the sale before VAT */
  fee?: number;
  stamps_earned?: number;
  stamps_used?: number;
}

export type OrderSource = 'POS' | 'QR';
export type OrderType = 'dine_in' | 'takeaway';
export type PaymentMethod = 'cash' | 'card' | 'split' | 'credit';
export type ZatcaStatus = 'pending_report' | 'reported' | 'cleared' | 'failed';

export interface Order {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  shift_id: string | null;
  invoice_number: string;
  pager_number: string;
  source: OrderSource;
  order_type: OrderType;
  table_number: string;
  customer_id?: string | null;
  customer_name: string;
  customer_phone: string;
  notes: string;
  items: OrderItem[];
  subtotal: number;
  discount_amount: number;
  coupon_code: string | null;
  loyalty_points_redeemed?: number;
  vat_amount: number;
  total: number;
  total_cost: number;
  payment_method: PaymentMethod;
  cash_paid: number;
  card_paid: number;
  /** Portion billed on customer credit account (Accounts Receivable) */
  credit_amount?: number;
  /** Due date YYYY-MM-DD for credit invoices */
  due_date?: string | null;
  pricing_tier?: 'retail' | 'wholesale';
  cash_received: number;
  cash_change: number;
  cashier_staff_id: string;
  cashier_name: string;
  zatca_icv: number | null;
  zatca_uuid: string | null;
  zatca_hash: string | null;
  zatca_pih: string | null;
  zatca_status: ZatcaStatus;
  zatca_xml?: string | null;
  vat_mode?: VatMode;
  sale_info?: SaleInfo | null;
  created_at: string;
}

export interface CreditNoteItem {
  item_key: string;
  product_id: string;
  name_ar: string;
  name_en: string;
  emoji: string;
  qty: number;
  unit_price: number;
  unit_cost: number;
  uses?: MaterialUse[];
}

export interface CreditNote {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  shift_id: string | null;
  original_order_id: string;
  original_invoice_number: string;
  credit_note_number: string;
  reason: string;
  refund_method: 'cash' | 'card';
  restock_bom: boolean;
  items: CreditNoteItem[];
  subtotal: number;
  discount_share: number;
  vat_amount: number;
  total: number;
  total_cost: number;
  actor_staff_id: string;
  actor_name: string;
  zatca_icv: number | null;
  zatca_uuid: string | null;
  zatca_hash: string | null;
  zatca_pih: string | null;
  zatca_status: ZatcaStatus;
  zatca_xml?: string | null;
  created_at: string;
}

export interface QrPendingOrder {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  table_number: string;
  customer_name: string;
  customer_phone: string;
  notes: string;
  coupon_code: string | null;
  items: OrderItem[];
  subtotal: number;
  discount_amount: number;
  vat_amount: number;
  total: number;
  status: 'pending' | 'accepted' | 'rejected';
  pager_number: string;
  created_at: string;
}

export type KdsStatus = 'pending' | 'preparing' | 'ready' | 'completed';

export interface KdsTicket {
  id: string;
  tenant_id: string;
  branch_id: string;
  order_id: string;
  invoice_number: string;
  pager_number: string;
  order_type: OrderType;
  table_number: string;
  notes: string;
  items: OrderItem[];
  /** Label of the order channel, such as delivery or car */
  channel?: string;
  status: KdsStatus;
  last_ring_at: string | null;
  created_at: string;
  ready_at: string | null;
  completed_at: string | null;
}

export type WaiterCallType = 'waiter' | 'bill' | 'supplies';

export interface WaiterCall {
  id: string;
  tenant_id: string;
  branch_id: string;
  table_number: string;
  call_type: WaiterCallType;
  status: 'open' | 'resolved';
  created_at: string;
}

export interface Coupon {
  id: string;
  tenant_id: string;
  code: string;
  type: 'percent' | 'fixed';
  value: number;
  min_order: number;
  expires_at: string;
  active: boolean;
  uses_count: number;
  created_at: string;
}

export type CustomerAccountType = 'retail' | 'wholesale';

export interface Customer {
  id: string;
  tenant_id: string;
  name: string;
  phone: string;
  customer_type?: CustomerAccountType;
  credit_enabled?: boolean;
  credit_limit?: number;
  payment_terms_days?: number;
  opening_balance?: number;
  vat_number?: string;
  notes?: string;
  /** Per-customer B2B negotiated prices keyed by product_id -> unit price */
  custom_prices?: Record<string, number>;
  /** Optional 4-digit access PIN for B2B Wholesale Ordering Portal (/b2b/:slug) */
  portal_pin?: string;
  /** Paid items counted towards the next free one */
  stamps?: number;
  loyalty_points: number;
  redeemed_points: number;
  total_spent: number;
  visits_count: number;
  last_order_at: string | null;
  created_at: string;
}

export type CustomerPaymentMethod = 'cash' | 'card' | 'transfer';

export interface CustomerPayment {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  shift_id: string | null;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  amount: number;
  method: CustomerPaymentMethod;
  payment_date: string;
  reference_note: string;
  actor_staff_id: string | null;
  actor_name: string;
  created_at: string;
}

export interface Supplier {
  id: string;
  tenant_id: string;
  name: string;
  phone: string;
  vat_number: string;
  opening_balance?: number;
  payment_terms_days?: number;
  credit_limit?: number;
  notes: string;
  created_at: string;
}

export interface PurchaseItem {
  name: string;
  unit: string;
  qty: number;
  unit_cost: number;
  line_total: number;
  linked_material_id: string | null;
  linked_product_id: string | null;
  update_product_cost: boolean;
}

export interface PurchasePayment {
  id: string;
  date: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  note: string;
}

export interface Purchase {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  reference_number: string;
  purchase_date: string;
  due_date?: string | null;
  supplier_id: string | null;
  supplier_name: string;
  category: string;
  vat_mode: VatMode;
  vat_rate: number;
  items: PurchaseItem[];
  subtotal: number;
  vat_amount: number;
  total: number;
  paid_amount: number;
  remaining_amount: number;
  payment_status: 'paid' | 'partial' | 'unpaid';
  payments: PurchasePayment[];
  notes: string;
  created_at: string;
}

export type ExpenseCostType = 'fixed' | 'variable';

export interface Expense {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  title: string;
  category: string;
  /** Accounting classification for Break-Even & P&L: fixed (rent/salaries) vs variable (utilities/packaging/delivery) */
  cost_type?: ExpenseCostType;
  amount: number;
  expense_date: string;
  notes: string;
  created_at: string;
}

export type WasteLogKind = 'product' | 'material';
export type WasteReason = 'expired' | 'damaged' | 'sampling' | 'overproduction' | 'other';

export interface WasteLog {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  kind: WasteLogKind;
  item_id: string | null;
  item_name: string;
  unit: string;
  qty: number;
  unit_cost: number;
  total_cost: number;
  reason: WasteReason;
  waste_date: string;
  actor_name: string;
  notes: string;
  created_at: string;
}

export interface ProductionBatch {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  product_id: string | null;
  product_name: string;
  unit: string;
  planned_qty: number;
  actual_qty: number;
  shrinkage_pct: number;
  bom_cost_total: number;
  unit_cost_actual: number;
  deducted_bom: boolean;
  production_date: string;
  actor_name: string;
  notes: string;
  created_at: string;
}

export type PreOrderStatus = 'booked' | 'preparing' | 'ready' | 'delivered' | 'cancelled';

export interface PreOrderItem {
  product_id: string | null;
  name_ar: string;
  unit: string;
  qty: number;
  unit_price: number;
  line_total: number;
  notes?: string;
}

export interface PreOrder {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  order_number: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  occasion_label: string;
  delivery_date: string;
  delivery_time: string;
  fulfillment_type: 'pickup' | 'delivery';
  delivery_address: string;
  items: PreOrderItem[];
  total_amount: number;
  deposit_amount: number;
  deposit_method: 'cash' | 'card' | 'transfer';
  remaining_amount: number;
  status: PreOrderStatus;
  settled_order_id: string | null;
  actor_name: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type QuotationStatus = 'draft' | 'sent' | 'accepted' | 'converted' | 'rejected' | 'expired';

export interface QuotationItem {
  product_id: string | null;
  name_ar: string;
  unit: string;
  qty: number;
  unit_price: number;
  line_total: number;
  notes?: string;
}

export interface Quotation {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  quote_number: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_vat_number: string;
  title: string;
  issue_date: string;
  valid_until: string;
  items: QuotationItem[];
  subtotal: number;
  discount_amount: number;
  vat_mode: VatMode;
  vat_rate: number;
  vat_amount: number;
  total: number;
  status: QuotationStatus;
  converted_order_id: string | null;
  converted_pre_order_id: string | null;
  terms_note: string;
  actor_name: string;
  created_at: string;
  updated_at: string;
}

export type DeliveryRouteStatus = 'planned' | 'out_for_delivery' | 'completed' | 'cancelled';
export type DeliveryStopStatus = 'pending' | 'delivered' | 'partial' | 'returned' | 'skipped';

export interface DeliveryStopItem {
  product_id: string | null;
  name_ar: string;
  unit: string;
  loaded_qty: number;
  delivered_qty: number;
  returned_qty: number;
  unit_price: number;
  unit_cost: number;
}

export interface DeliveryRouteStop {
  id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  address: string;
  status: DeliveryStopStatus;
  items: DeliveryStopItem[];
  net_delivered_total: number;
  returned_value: number;
  collected_amount: number;
  collection_method: 'cash' | 'transfer' | 'card' | 'credit';
  receiver_name: string;
  delivered_at: string | null;
  linked_order_id: string | null;
  waste_logged: boolean;
  notes: string;
}

export interface DeliveryRoute {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  route_number: string;
  route_date: string;
  driver_name: string;
  driver_phone: string;
  vehicle_plate: string;
  status: DeliveryRouteStatus;
  stops: DeliveryRouteStop[];
  total_loaded_value: number;
  total_delivered_value: number;
  total_returned_value: number;
  total_cash_collected: number;
  total_transfer_collected: number;
  total_credit_delivered: number;
  driver_settled: boolean;
  driver_settled_at: string | null;
  notes: string;
  actor_name: string;
  created_at: string;
  updated_at: string;
}

export interface StocktakeItem {
  material_id: string;
  material_name: string;
  unit: string;
  system_qty: number;
  actual_qty: number;
  variance_qty: number;
  unit_cost: number;
  variance_value: number;
}

export interface Stocktake {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  stocktake_number: string;
  stocktake_date: string;
  items: StocktakeItem[];
  shortage_value: number;
  surplus_value: number;
  net_variance_value: number;
  adjusted_count: number;
  waste_logged: boolean;
  notes: string;
  actor_name: string;
  created_at: string;
}

export interface StockTransferItem {
  source_material_id: string;
  target_material_id: string | null;
  material_name: string;
  category: string;
  unit: string;
  qty: number;
  unit_cost: number;
  line_value: number;
}

export interface StockTransfer {
  id: string;
  client_event_id: string;
  tenant_id: string;
  from_branch_id: string;
  to_branch_id: string;
  from_branch_name: string;
  to_branch_name: string;
  transfer_number: string;
  transfer_date: string;
  status: 'completed' | 'cancelled';
  items: StockTransferItem[];
  total_value: number;
  notes: string;
  actor_name: string;
  created_at: string;
}

export type PayrollEntryType = 'base_salary' | 'advance' | 'deduction' | 'bonus' | 'salary_payout';

export interface StaffPayrollEntry {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  staff_id: string | null;
  employee_name: string;
  employee_role: string;
  employee_phone: string;
  entry_type: PayrollEntryType;
  payroll_month: string;
  entry_date: string;
  amount: number;
  payment_method: 'cash' | 'transfer' | 'card';
  linked_expense_id: string | null;
  notes: string;
  actor_name: string;
  created_at: string;
}

export interface AttendanceRecord {
  id: string;
  tenant_id: string;
  branch_id: string;
  staff_id: string | null;
  employee_name: string;
  work_date: string;
  /** leave = approved day off, not deducted */
  kind: 'work' | 'leave';
  check_in: string | null;
  check_out: string | null;
  note: string;
  /** Who recorded or last corrected it: the employee by PIN, or a manager */
  recorded_by: string;
  created_at: string;
  updated_at: string;
}

export type TrayCustodyStatus = 'open' | 'partial' | 'returned' | 'lost';

export interface TrayCustody {
  id: string;
  client_event_id: string;
  tenant_id: string;
  branch_id: string;
  custody_number: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  tray_type: string;
  qty_out: number;
  qty_returned: number;
  deposit_amount: number;
  deposit_refunded: boolean;
  issue_date: string;
  expected_return_date: string | null;
  returned_at: string | null;
  status: TrayCustodyStatus;
  notes: string;
  actor_name: string;
  created_at: string;
  updated_at: string;
}

/** Figures frozen when a day is closed, compared later to detect changes */
export interface DailyClosingSnapshot {
  orders_count: number;
  sales_total: number;
  returns_total: number;
  cash_expected: number;
  cash_counted: number;
  card_expected: number;
  transfers_total: number;
  credit_total: number;
  collections_total: number;
  expenses_total: number;
  suppliers_paid: number;
}

export interface DailyClosingEvent {
  at: string;
  by: string;
  action: 'closed' | 'reopened';
  note: string;
}

/** End-of-day reconciliation for one branch and one business day */
export interface DailyClosing {
  /** Derived from branch + date, so two devices closing the same day write the same row */
  id: string;
  tenant_id: string;
  branch_id: string;
  business_date: string;
  status: 'closed' | 'reopened';
  matched: boolean;
  cash_difference: number;
  terminal_card_total: number;
  card_difference: number;
  handed_over: number;
  left_in_drawer: number;
  note: string;
  snapshot: DailyClosingSnapshot;
  history: DailyClosingEvent[];
  closed_by_name: string;
  closed_at: string;
  created_at: string;
  updated_at: string;
}

export interface Feedback {
  id: string;
  tenant_id: string;
  qr_order_id: string | null;
  pager_number: string;
  rating: number;
  comment: string;
  created_at: string;
}

export type AuditEventType = 'login_ok' | 'login_fail' | 'sub_change' | 'tenant_ops' | 'pin_override' | 'refund';

export interface AuditLog {
  id: string;
  tenant_id: string | null;
  event_type: AuditEventType;
  actor_label: string;
  details: string;
  created_at: string;
}

export type SyncEntityType =
  | 'tenant'
  | 'branch'
  | 'staff_member'
  | 'category'
  | 'product'
  | 'raw_material'
  | 'inventory_batch'
  | 'product_recipe'
  | 'stock_movement'
  | 'shift'
  | 'order'
  | 'credit_note'
  | 'qr_pending_order'
  | 'kds_ticket'
  | 'waiter_call'
  | 'table_tab'
  | 'coupon'
  | 'customer'
  | 'customer_payment'
  | 'supplier'
  | 'purchase'
  | 'expense'
  | 'waste_log'
  | 'production_batch'
  | 'pre_order'
  | 'quotation'
  | 'delivery_route'
  | 'stocktake'
  | 'stock_transfer'
  | 'staff_payroll_entry'
  | 'tray_custody'
  | 'daily_closing'
  | 'staff_attendance'
  | 'feedback'
  | 'audit_log';

export type SyncOperation = 'upsert' | 'delete' | 'rpc';
export type SyncStatus = 'pending' | 'syncing' | 'failed';

export interface SyncOutboxItem {
  id?: number;
  client_event_id: string;
  tenant_id: string;
  entity_type: SyncEntityType;
  operation: SyncOperation;
  rpc_name?: string;
  payload: Record<string, unknown>;
  status: SyncStatus;
  retry_count: number;
  last_error: string | null;
  next_retry_at: number;
  created_at: string;
}

export interface HeldOrder {
  id: string;
  tenant_id: string;
  branch_id: string;
  order_type: OrderType;
  channel?: string;
  table_number: string;
  customer_name: string;
  customer_phone: string;
  notes: string;
  items: OrderItem[];
  held_at: string;
  active_qr_source_id?: string | null;
  coupon_code?: string | null;
  discount_mode?: 'fixed' | 'percent';
  discount_input?: number;
}

export type TableTabStatus = 'open' | 'closed' | 'void';

export interface TableTab {
  id: string;
  tenant_id: string;
  branch_id: string;
  table_number: string;
  status: TableTabStatus;
  guests_count: number;
  customer_name: string;
  customer_phone: string;
  notes: string;
  items: OrderItem[];
  sent_quantities: Record<string, number>;
  rounds_count: number;
  coupon_code: string | null;
  discount_mode: 'fixed' | 'percent';
  discount_input: number;
  opened_by_staff_id: string | null;
  opened_by_name: string;
  opened_at: string;
  updated_at: string;
  closed_at: string | null;
  settled_order_id: string | null;
}

export interface PublicMenuBundle {
  tenant: {
    id: string;
    slug: string;
    name_ar: string;
    name_en: string;
    logo_url: string;
    logo_emoji: string;
    primary_color: string;
    accent_color: string;
    footer_note: string;
    currency_code: CurrencyCode;
    currency_symbol: string;
    vat_mode: VatMode;
    vat_rate: number;
    table_count: number;
    plan_id: PlanId;
    subscription_status: SubscriptionStatus;
    menu_design: MenuDesignConfig;
    wallet_pass?: WalletPassConfig | null;
    wallet_feature_enabled?: boolean;
    active_branch_id: string;
    phone?: string;
  };
  branches: Array<{ id: string; name: string; active: boolean }>;
  categories: Category[];
  products: Product[];
  coupons: Array<Pick<Coupon, 'id' | 'code' | 'type' | 'value' | 'min_order' | 'expires_at' | 'active'>>;
}

export interface PublicOrderStatusRow {
  id: string;
  tenant_id: string;
  qr_order_id: string | null;
  kds_ticket_id: string | null;
  pager_number: string;
  status: 'pending' | 'accepted' | 'rejected' | 'preparing' | 'ready' | 'completed';
  updated_at: string;
}

export function getDefaultMenuDesignConfig(primary = '#1E4D3B', accent = '#D97706'): MenuDesignConfig {
  return {
    themePreset: 'modern-light',
    layout: 'cards',
    categoryStyle: 'pills',
    headerStyle: 'gradient',
    headerAlign: 'right',
    fontFamily: 'cairo',
    fontScale: 'normal',
    cornerStyle: 'rounded',
    priceStyle: 'clean',
    cardStyle: 'bordered',
    bgPattern: 'none',
    logoShape: 'rounded',
    coverHeight: 'medium',
    promoStyle: 'amber',
    menuMode: 'ordering',
    useCustomColors: false,
    customPrimary: primary,
    customAccent: accent,
    customBgColor: '',
    coverImage: '',
    tagline: '',
    promoText: '',
    featuredTitle: '🌟 اختيارات الشيف',
    featuredProductIds: [],
    showSearchBar: true,
    showImages: true,
    showDescriptions: true,
    showCaloriesAndTags: true,
    showPopularSection: true,
    showWaiterButton: true,
    showLangSwitcher: true,
    showStoriesBar: true,
    showActiveCouponsInMenu: true,
    showSoldOutItems: false,
    disableTables: true,
    autoPrintPrepTicket: false,
    wifiInfo: '',
    workingHours: '',
    instagramHandle: '',
    whatsappNumber: '',
    mapsUrl: '',
  };
}

export function getDefaultQRDesign(): QRDesignConfig {
  return {
    cardTheme: 'royal_brand',
    cardCorners: 'rounded',
    dotStyle: 'rounded',
    eyeStyle: 'rounded',
    qrDarkColor: '',
    qrEyeColor: '',
    qrBgColor: '#FFFFFF',
    centerLogo: 'brand',
    centerIcon: '🍽️',
    showHeaderLogo: true,
    showTableBadge: true,
    headlineText: 'امسح الكود لتصفح المنيو',
    sublineText: 'واطلب مباشرة دون انتظار • Scan to Order',
  };
}

export function getDefaultWalletPassConfig(
  storeName = 'معمل وحلويات الأصالة',
  primary = '#1E4D3B',
  accent = '#D97706'
): WalletPassConfig {
  return {
    enabled: true,
    title: `نادي ولاء ${storeName}`,
    rewardText: 'اجمع الأختام والنقاط لخصم فوري على طلبيتك القادمة من الحلويات',
    bgColor: primary || '#1E4D3B',
    accentColor: accent || '#D97706',
    textColor: '#FFFFFF',
    stampsTarget: 8,
    geofenceMessage: `أهلاً وسهلاً! أنت بالقرب من ${storeName} — تفضّل بأطيب الحلويات الطازجة 🧁✨`,
    latitude: 26.326,
    longitude: 43.975,
    radiusMeters: 100,
    signerEndpointUrl: '',
    applePassTypeId: 'pass.com.nuzum.loyalty',
    appleTeamId: '',
    googleIssuerId: '',
    googleClassId: 'nuzum_loyalty_v1',
  };
}
