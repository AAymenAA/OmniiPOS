export type Language = 'fr' | 'ar';

export type UserRole = 'admin' | 'manager' | 'cashier' | 'inventory_manager';

export type PermissionKey =
  | 'dashboard.view'
  | 'pos.sell'
  | 'invoices.view'
  | 'invoices.reprint'
  | 'products.view'
  | 'products.manage'
  | 'products.edit_price'
  | 'inventory.view'
  | 'inventory.adjust'
  | 'returns.create'
  | 'returns.view'
  | 'suppliers.view'
  | 'suppliers.manage'
  | 'purchases.view'
  | 'purchases.create'
  | 'expenses.view'
  | 'expenses.manage'
  | 'cash.manage'
  | 'cash.close'
  | 'cash.history'
  | 'reports.view'
  | 'reports.export'
  | 'users.manage'
  | 'settings.manage'
  | 'backup.manage'
  | 'audit.view';

export interface User {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: number;
  custom_permissions?: PermissionKey[] | null;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: number;
  name_fr: string;
  name_ar: string;
  created_at: string;
}

export interface Product {
  id: number;
  name_fr: string;
  name_ar: string;
  category_id: number | null;
  category_name_fr?: string;
  category_name_ar?: string;
  description: string | null;
  unit_barcode: string | null;
  extra_barcodes?: string[];
  purchase_price_cents: number;
  unit_selling_price_cents: number;
  has_pack: number;
  pack_barcode: string | null;
  pack_selling_price_cents: number | null;
  units_per_pack: number;
  min_stock_qty: number;
  stock_qty: number;
  damaged_qty: number;
  allow_decimal: number;
  expiration_date: string | null;
  is_active: number;
  is_favorite?: number;
  loyalty_enabled?: number;
  active_discount?: ProductDiscountSummary | null;
  created_at: string;
  updated_at: string;
}

export type DiscountType = 'percentage' | 'fixed_amount';
export type DiscountStatus = 'active' | 'scheduled' | 'expired' | 'exhausted' | 'paused';

export interface ProductDiscountSummary {
  id: number;
  product_id: number;
  name: string | null;
  discount_type: DiscountType;
  discount_value: number;
  starts_at: string;
  ends_at: string | null;
  max_quantity: number | null;
  used_quantity: number;
  is_active: number;
}

export interface ProductDiscount extends ProductDiscountSummary {
  product_name_fr?: string;
  product_name_ar?: string;
  unit_barcode?: string | null;
  unit_selling_price_cents?: number;
  stock_qty?: number;
  discounted_unit_price_cents?: number;
  remaining_quantity?: number | null;
  status?: DiscountStatus;
  notes: string | null;
  created_by_user_id: number | null;
  created_by_name_snapshot: string | null;
  created_at: string;
  updated_at: string;
}

export type StockMovementType =
  | 'initial'
  | 'addition'
  | 'reduction'
  | 'adjustment'
  | 'purchase'
  | 'sale'
  | 'return_sellable'
  | 'return_damaged'
  | 'damaged'
  | 'lost'
  | 'transfer';

export interface StockMovement {
  id: number;
  product_id: number;
  product_name_fr?: string;
  product_name_ar?: string;
  movement_type: StockMovementType;
  quantity_delta: number;
  previous_stock: number;
  new_stock: number;
  reference_type: string | null;
  reference_id: number | null;
  user_id: number;
  user_name_snapshot: string;
  notes: string | null;
  created_at: string;
}

export interface InventoryStockItem {
  id: number;
  name_fr: string;
  name_ar: string;
  unit_barcode: string | null;
  pack_barcode: string | null;
  purchase_price_cents: number;
  unit_selling_price_cents: number;
  min_stock_qty: number;
  stock_qty: number;
  damaged_qty: number;
  allow_decimal: number;
  expiration_date: string | null;
}

export interface InventoryStockSummary {
  total_cost_valuation_cents: number;
  total_retail_valuation_cents: number;
  low_stock_count: number;
  total_products: number;
}

export interface PaginatedInventoryStock {
  summary: InventoryStockSummary;
  items: InventoryStockItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginatedStockMovements {
  items: StockMovement[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginatedProducts {
  items: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginatedSales {
  items: SaleInvoice[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginatedPurchases {
  items: PurchaseInvoice[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface LoyaltyCustomersSummary {
  totalCount: number;
  activeCount: number;
  totalPoints: number;
  totalEarned: number;
}

export interface PaginatedLoyaltyCustomers {
  summary: LoyaltyCustomersSummary;
  items: LoyaltyCustomer[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  email: string | null;
  notes: string | null;
  opening_balance_cents: number;
  current_balance_cents: number;
  is_active: number;
  created_at: string;
}

export interface PurchaseItem {
  id?: number;
  purchase_invoice_id?: number;
  product_id: number;
  product_name_snapshot: string;
  qty: number;
  unit_cost_cents: number;
  line_total_cents: number;
}

export interface PurchaseInvoice {
  id: number;
  invoice_number: string;
  supplier_id: number;
  supplier_name?: string;
  supplier_ref: string | null;
  user_id: number;
  user_name?: string;
  total_cents: number;
  paid_cents: number;
  remaining_cents: number;
  costing_policy: string;
  status: 'paid' | 'partial' | 'unpaid';
  invoice_date: string;
  cash_box_id?: number | null;
  cash_box_name?: string | null;
  notes: string | null;
  created_at: string;
  items?: PurchaseItem[];
}

export interface SupplierPayment {
  id: number;
  supplier_id: number;
  supplier_name?: string;
  purchase_invoice_id: number | null;
  user_id: number;
  user_name?: string;
  cash_session_id: number | null;
  cash_box_id?: number | null;
  cash_box_name?: string | null;
  amount_cents: number;
  payment_date: string;
  notes: string | null;
  created_at: string;
}

export interface SaleItem {
  id: number;
  sale_id: number;
  product_id: number;
  product_name_snapshot: string;
  barcode_scanned: string | null;
  is_pack: number;
  units_per_pack_snapshot: number;
  qty: number;
  base_units_deducted: number;
  unit_price_cents: number;
  unit_cost_cents_snapshot: number;
  line_total_cents: number;
  loyalty_enabled_snapshot?: number;
  discount_id?: number | null;
  original_unit_price_cents?: number;
  discounted_qty?: number;
  discount_amount_cents?: number;
  discount_label_snapshot?: string | null;
}

export interface SaleInvoice {
  id: number;
  invoice_number: string;
  user_id: number;
  cashier_name_snapshot: string;
  cash_session_id: number | null;
  terminal_id?: string;
  terminal_name_snapshot?: string;
  customer_id?: number | null;
  customer_name_snapshot?: string | null;
  customer_card_number_snapshot?: string | null;
  subtotal_cents?: number;
  promo_discount_cents?: number;
  loyalty_eligible_cents?: number;
  loyalty_points_earned?: number;
  loyalty_points_redeemed?: number;
  loyalty_discount_cents?: number;
  loyalty_points_balance_after?: number | null;
  status?: 'completed' | 'voided';
  voided_at?: string | null;
  voided_by_user_id?: number | null;
  voided_by_name_snapshot?: string | null;
  void_reason?: string | null;
  total_cents: number;
  amount_received_cents: number;
  change_cents: number;
  payment_method: 'cash';
  created_at: string;
  items?: SaleItem[];
}

export interface ReturnItem {
  id?: number;
  return_invoice_id?: number;
  product_id: number;
  product_name_snapshot: string;
  qty: number;
  unit_price_cents: number;
  line_total_cents: number;
  condition: 'sellable' | 'damaged';
  loyalty_enabled_snapshot?: number;
}

export interface ReturnInvoice {
  id: number;
  return_number: string;
  user_id: number;
  user_name_snapshot: string;
  cash_session_id: number | null;
  terminal_id?: string;
  terminal_name_snapshot?: string;
  customer_id?: number | null;
  customer_name_snapshot?: string | null;
  sale_id?: number | null;
  loyalty_points_reversed?: number;
  total_cents: number;
  notes: string | null;
  created_at: string;
  items?: ReturnItem[];
}

export type ExpenseCategory =
  | 'rent'
  | 'electricity'
  | 'water'
  | 'transport'
  | 'maintenance'
  | 'salaries'
  | 'supplier_payment'
  | 'other';

export interface Expense {
  id: number;
  category: ExpenseCategory;
  amount_cents: number;
  description: string;
  expense_date: string;
  user_id: number;
  user_name?: string;
  cash_session_id: number | null;
  cash_box_id?: number | null;
  cash_box_name?: string | null;
  supplier_payment_id: number | null;
  created_at: string;
}

export interface CashSession {
  id: number;
  user_id: number;
  user_name_snapshot: string;
  terminal_id: string;
  terminal_name_snapshot: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash_cents: number;
  opening_float_cents: number;
  cash_sales_cents: number;
  cash_returns_cents: number;
  cash_expenses_cents: number;
  supplier_payments_cents: number;
  expected_cash_cents: number;
  actual_cash_cents: number | null;
  difference_cents: number | null;
  status: 'open' | 'closed';
  destination_cash_box_id?: number | null;
  destination_cash_box_name_snapshot?: string | null;
  notes: string | null;
}

export type CashBoxTxType =
  | 'opening_balance'
  | 'deposit'
  | 'withdrawal'
  | 'transfer_in'
  | 'transfer_out'
  | 'cashier_closing_deposit'
  | 'purchase_payment'
  | 'expense_payment';

export interface CashBox {
  id: number;
  name: string;
  description: string | null;
  opening_balance_cents: number;
  current_balance_cents: number;
  is_active: number;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface CashBoxTransaction {
  id: number;
  cash_box_id: number;
  cash_box_name?: string;
  tx_type: CashBoxTxType;
  direction: 'in' | 'out';
  amount_cents: number;
  balance_before_cents: number;
  balance_after_cents: number;
  transfer_group_id: string | null;
  related_cash_box_id: number | null;
  related_cash_box_name?: string | null;
  source_type: string | null;
  source_id: number | null;
  source_label: string | null;
  user_id: number | null;
  user_name_snapshot: string;
  notes: string | null;
  created_at: string;
}

export interface CashBoxPeriodStats {
  cash_box_id: number;
  name: string;
  description: string | null;
  is_active: number;
  current_balance_cents: number;
  opening_balance_cents: number;
  total_inflows_cents: number;
  total_outflows_cents: number;
  deposits_count: number;
  withdrawals_count: number;
  transfers_in_count: number;
  transfers_out_count: number;
  transfers_count: number;
  closing_deposits_count: number;
  purchases_count: number;
  expenses_count: number;
  tx_count: number;
}

export interface CashBoxesStatsResponse {
  summary: {
    total_current_balance_cents: number;
    active_boxes_count: number;
    total_boxes_count: number;
    total_inflows_cents: number;
    total_outflows_cents: number;
    deposits_count: number;
    withdrawals_count: number;
    transfers_count: number;
    closing_deposits_count: number;
    purchases_count: number;
    expenses_count: number;
    tx_count: number;
  };
  boxes: CashBoxPeriodStats[];
}

export interface CashBoxTransactionsResponse {
  items: CashBoxTransaction[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CashSessionReport extends CashSession {
  sales_count: number;
  returns_count: number;
  expenses_count: number;
  net_sales_cents: number;
  cogs_cents: number;
  gross_profit_cents: number;
}

export interface DashboardTerminalStat {
  terminal_id: string;
  terminal_name: string;
  is_active: number;
  online: boolean;
  activeSession: CashSession | null;
  today: {
    total_sales_cents: number;
    total_returns_cents: number;
    net_sales_cents: number;
    cogs_cents: number;
    gross_profit_cents: number;
    total_expenses_cents: number;
    paid_purchase_cost_cents: number;
    sales_count: number;
    returns_count: number;
    sessions_count: number;
  };
}

export interface ApplicationSettings {
  store_name: string;
  store_address: string;
  store_phone: string;
  store_logo_url: string;
  currency: string;
  default_language: Language;
  receipt_paper_width: '58mm' | '80mm';
  receipt_footer_fr: string;
  receipt_footer_ar: string;
  allow_negative_stock: string; // 'true' | 'false'
  costing_policy: 'last_cost' | 'weighted_average' | 'keep_existing';
  expiry_alert_days: string;
  invoice_prefix: string;
  return_prefix: string;
  purchase_prefix: string;
  auto_backup_enabled: string; // 'true' | 'false'
  auto_backup_interval_hours: string;
  loyalty_enabled: string; // 'true' | 'false'
  loyalty_earn_amount_dzd: string;
  loyalty_min_redeem_points: string;
  loyalty_point_value_cents: string;
  loyalty_allow_earn: string; // 'true' | 'false'
  loyalty_allow_redeem: string; // 'true' | 'false'
  payroll_default_minute_rate_cents: string;
  payroll_default_work_hours_per_day: string;
  github_repo?: string;
  github_branch?: string;
  github_installed_sha?: string;
  github_last_checked_at?: string;
}

export interface LoyaltySettingsPayload {
  loyalty_enabled: boolean;
  loyalty_earn_amount_dzd: number;
  loyalty_min_redeem_points: number;
  loyalty_point_value_cents: number;
  loyalty_allow_earn: boolean;
  loyalty_allow_redeem: boolean;
}

export interface LoyaltyCustomer {
  id: number;
  full_name: string;
  phone: string;
  address: string | null;
  card_number: string;
  card_barcode: string;
  points_balance: number;
  total_points_earned: number;
  total_points_redeemed: number;
  is_active: number;
  notes: string | null;
  registered_at: string;
  created_at: string;
  updated_at: string;
}

export type LoyaltyTxType =
  | 'earn'
  | 'redeem'
  | 'return_reversal'
  | 'sale_void_reversal'
  | 'sale_void_redeem_restore'
  | 'manual_adjust'
  | 'card_reissue';

export interface LoyaltyTransaction {
  id: number;
  customer_id: number;
  tx_type: LoyaltyTxType;
  points_delta: number;
  balance_before: number;
  balance_after: number;
  eligible_amount_cents: number;
  discount_cents: number;
  sale_id: number | null;
  return_invoice_id: number | null;
  reward_id: number | null;
  reference_label: string | null;
  user_id: number | null;
  user_name_snapshot: string;
  notes: string | null;
  created_at: string;
}

export interface LoyaltyReward {
  id: number;
  name_fr: string;
  name_ar: string;
  description: string | null;
  points_cost: number;
  discount_cents: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface LoyaltyCustomerDetail {
  customer: LoyaltyCustomer;
  transactions: LoyaltyTransaction[];
}

// ============================================================================
// EMPLOYEE PAYROLL (GESTION DE LA PAIE DES EMPLOYÉS)
// ============================================================================

export type PayrollPayMode = 'per_minute' | 'monthly_fixed';
export type PayrollAdjustmentType = 'absence' | 'advance' | 'deduction';
export type PayrollPaymentKind = 'full' | 'partial';
export type PayrollPaymentSource = 'cash_box' | 'cash_register';

export interface PayrollSettingsPayload {
  payroll_default_minute_rate_cents: number;
  payroll_default_work_hours_per_day: number;
}

export interface EmployeePayrollProfile {
  user_id: number;
  pay_mode: PayrollPayMode;
  monthly_salary_cents: number;
  minute_rate_cents: number | null;
  job_title: string | null;
  is_active: number;
  notes: string | null;
  updated_at: string;
}

export interface EmployeeAttendanceRecord {
  id: number;
  user_id: number;
  user_name?: string;
  username?: string;
  user_role?: UserRole;
  work_date: string;
  clock_in_at: string;
  clock_out_at: string | null;
  break_minutes: number;
  worked_minutes: number;
  minute_rate_cents_snapshot: number;
  earned_cents: number;
  status: 'open' | 'closed';
  notes: string | null;
  recorded_by_user_id: number | null;
  recorded_by_name_snapshot: string;
  created_at: string;
  updated_at: string;
}

export interface EmployeePayrollAdjustment {
  id: number;
  user_id: number;
  user_name?: string;
  username?: string;
  user_role?: UserRole;
  period_month: string;
  entry_type: PayrollAdjustmentType;
  entry_date: string;
  amount_cents: number;
  absence_days: number;
  cash_box_id: number | null;
  cash_box_name?: string | null;
  cash_session_id: number | null;
  expense_id: number | null;
  notes: string | null;
  recorded_by_user_id: number | null;
  recorded_by_name_snapshot: string;
  created_at: string;
}

export interface EmployeeSalaryPayment {
  id: number;
  user_id: number;
  user_name_snapshot: string;
  username?: string;
  user_role?: UserRole;
  period_month: string;
  payment_date: string;
  amount_cents: number;
  payment_kind: PayrollPaymentKind;
  payment_source: PayrollPaymentSource;
  cash_box_id: number | null;
  cash_box_name_snapshot: string | null;
  cash_session_id: number | null;
  expense_id: number | null;
  notes: string | null;
  paid_by_user_id: number | null;
  paid_by_name_snapshot: string;
  created_at: string;
}

export interface EmployeePayrollSummaryRow {
  user_id: number;
  username: string;
  full_name: string;
  role: UserRole;
  user_is_active: number;
  pay_mode: PayrollPayMode;
  monthly_salary_cents: number;
  minute_rate_cents: number | null;
  effective_minute_rate_cents: number;
  job_title: string | null;
  profile_is_active: number;
  notes: string | null;
  period_month: string;
  shifts_count: number;
  open_shift: EmployeeAttendanceRecord | null;
  worked_minutes: number;
  base_earned_cents: number;
  absence_days: number;
  absence_deductions_cents: number;
  advances_cents: number;
  deductions_cents: number;
  net_salary_cents: number;
  net_payable_cents: number;
  paid_cents: number;
  remaining_due_cents: number;
  overpaid_cents: number;
}

export interface PayrollOverviewResponse {
  period_month: string;
  settings: PayrollSettingsPayload;
  totals: {
    employees_count: number;
    total_worked_minutes: number;
    total_base_earned_cents: number;
    total_absence_days: number;
    total_absence_deductions_cents: number;
    total_advances_cents: number;
    total_deductions_cents: number;
    total_net_salary_cents: number;
    total_paid_cents: number;
    total_remaining_due_cents: number;
  };
  employees: EmployeePayrollSummaryRow[];
}

export interface EmployeeMonthlyReportResponse {
  period_month: string;
  settings: PayrollSettingsPayload;
  summary: EmployeePayrollSummaryRow;
  attendance: EmployeeAttendanceRecord[];
  adjustments: EmployeePayrollAdjustment[];
  payments: EmployeeSalaryPayment[];
}

export interface UpdateCheckResult {
  repo: string;
  branch: string;
  currentVersion: string;
  installedSha: string | null;
  updateAvailable: boolean;
  reason: 'new_release' | 'new_commit' | 'up_to_date';
  checkedAt: string;
  release: {
    tagName: string;
    version: string;
    name: string;
    body: string;
    publishedAt: string | null;
    assetName: string | null;
    assetSize: number | null;
    htmlUrl: string;
  } | null;
  latestCommit: {
    sha: string;
    shortSha: string;
    message: string;
    authorName: string;
    date: string | null;
    htmlUrl: string;
  } | null;
  downloadFilename: string;
  downloadSizeBytes: number | null;
  hasPatchPackage?: boolean;
  canApplyInApp?: boolean;
}

export interface AuditLog {
  id: number;
  user_id: number | null;
  username_snapshot: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details_json: string | null;
  created_at: string;
}

export interface BackupEntry {
  id: number;
  filename: string;
  file_path: string;
  size_bytes: number;
  created_by: string;
  status: string;
  created_at: string;
}

export interface CsvImportError {
  rowNumber: number;
  name: string;
  barcode: string | null;
  reason: string;
}

export interface CsvImportResult {
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  categoriesCreated: number;
  totalErrors: number;
  errors: CsvImportError[];
}

export type TourId = 'welcome' | 'pos' | 'products' | 'inventory' | 'invoices' | 'reports';

export interface UserTourProgress {
  firstLoginCompleted: boolean;
  completedTours: TourId[];
  dismissedTours: TourId[];
  lastStepByTour: Partial<Record<TourId, number>>;
  updatedAt: string;
}

export type TourProgressStore = Record<string, UserTourProgress>;

export interface ProductRequest {
  id: number;
  product_name: string;
  notes: string | null;
  status: 'pending' | 'purchased';
  requested_by_user_id: number | null;
  requested_by_name: string;
  purchased_by_user_id: number | null;
  purchased_at: string | null;
  created_at: string;
}

export type NetworkConnectionMode = 'server' | 'client';

export interface NetworkConfig {
  mode: NetworkConnectionMode;
  serverUrl: string;
  terminalId: string;
  terminalName: string;
}

export interface TerminalInfo {
  id: number;
  terminal_code: string;
  name: string;
  ip_address: string | null;
  device_role?: 'server' | 'client';
  last_user_id: number | null;
  last_user_name: string | null;
  is_active: number;
  last_seen_at: string;
  created_at: string;
  online?: boolean;
  has_open_session?: boolean;
}

export interface NetworkAddressEntry {
  interfaceName: string;
  address: string;
  url: string;
}

export interface NetworkInfoResponse {
  port: number;
  hostname: string;
  urls: NetworkAddressEntry[];
  onlineTerminals: string[];
}

export interface CompanyAdminUser {
  username: string;
  role: 'company_admin';
  envManaged: boolean;
}

export interface CompanyAdminStatusResponse {
  needsClaim: boolean;
  envManaged: boolean;
}

export interface ServerNodeConfig {
  nodeRole: 'server' | 'client';
  publicServerIp: string;
  bindHost: string;
  port: number;
  targetServerUrl: string;
  notes: string;
  updatedAt: string;
}

export interface OnlineClientDetail {
  terminalId: string;
  terminalName: string;
  username: string;
  userId: number;
}

export type LicenseMode = 'trial' | 'licensed' | 'expired' | 'tampered';

export type LicenseBlockReason =
  | 'TRIAL_EXPIRED'
  | 'CLOCK_TAMPERED'
  | 'LICENSE_FILE_TAMPERED'
  | 'DEVICE_IDENTITY_MISMATCH'
  | 'DEVICE_LIMIT_REACHED'
  | null;

export interface ActiveLicenseDetails {
  licenseId: string;
  customerName: string;
  serverFingerprint: string;
  deviceKeyId?: string;
  devicePublicKeyHash?: string;
  maxDevices: number;
  issuedAt: string;
  activatedAt: string;
  notes?: string;
}

export interface LicenseStatusResponse {
  mode: LicenseMode;
  isTrial: boolean;
  isLicensed: boolean;
  isBlocked: boolean;
  blockReason: LicenseBlockReason;
  trialMinutesTotal: number;
  trialMinutesRemaining: number;
  trialDaysTotal: number;
  trialDaysRemaining: number;
  trialHoursRemaining: number;
  trialStartedAt: string;
  trialExpiresAt: string;
  clockTampered: boolean;
  tamperReason: string | null;
  serverFingerprint: string;
  serverRegistrationCode: string;
  deviceKeyId: string;
  deviceKeyBackend: 'windows-cng-tpm' | 'windows-cng-software' | 'local-sealed-ecdsa' | 'custom-adapter';
  tpmHardwareBacked: boolean;
  dpapiProtected: boolean;
  deviceIdentityVerified: boolean;
  maxDevices: number;
  usedDevices: number;
  remainingDevices: number;
  currentTerminalId: string;
  currentTerminalAllowed: boolean;
  license: ActiveLicenseDetails | null;
  lastCheckedAt: string;
}

export interface IssuedLicenseResponse {
  activationKey: string;
  payload: {
    licenseId: string;
    customerName: string;
    serverFingerprint: string;
    deviceKeyId?: string;
    devicePublicKeyHash?: string;
    maxDevices: number;
    issuedAt: string;
    notes?: string;
  };
}

export interface CompanyAdminOverview {
  serverConfig: ServerNodeConfig;
  networkInfo: {
    port: number;
    configuredPort: number;
    hostname: string;
    urls: NetworkAddressEntry[];
    onlineTerminals: string[];
  };
  database: DatabaseStatusResponse;
  terminals: TerminalInfo[];
  onlineClients: OnlineClientDetail[];
  wsClients: number;
  storeAdmins: User[];
  license: LicenseStatusResponse;
}

export type RealtimeEventType =
  | 'connected'
  | 'terminals:updated'
  | 'cash:changed'
  | 'cash_box:changed'
  | 'sale:created'
  | 'sale:voided'
  | 'return:created'
  | 'product:changed'
  | 'discount:changed'
  | 'purchase:changed'
  | 'expense:changed'
  | 'supplier:changed'
  | 'loyalty:changed'
  | 'payroll:changed'
  | 'settings:changed'
  | 'product_request:changed'
  | 'database:reconfigured'
  | 'database:restored';

export interface RealtimeMessage {
  event: RealtimeEventType;
  timestamp: string;
  terminalId?: string;
  actorName?: string;
  entityId?: number | string;
}

export type DatabaseEngine = 'sqlite' | 'postgres';

export interface DatabaseStatusResponse {
  activeEngine: DatabaseEngine;
  isPostgresEnvForced: boolean;
  dbStartupError?: string | null;
  config: {
    engine: DatabaseEngine;
    postgres: {
      host: string;
      port: number;
      database: string;
      user: string;
      hasPassword: boolean;
      ssl: boolean;
    };
  };
}

export interface PostgresTestRequest {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
  createDatabaseIfMissing?: boolean;
}

export interface PostgresTestResponse {
  ok: true;
  serverVersion: string;
  databaseCreated: boolean;
  existingUsersCount: number;
  existingProductsCount: number;
}

export interface DatabaseConfigureRequest {
  engine: DatabaseEngine;
  migrateData?: boolean;
  postgres?: PostgresTestRequest & { createDatabaseIfMissing?: boolean };
}

export interface DatabaseConfigureResponse {
  activeEngine: DatabaseEngine;
  migrated: boolean;
  migrationCounts: Record<string, number> | null;
  config: DatabaseStatusResponse['config'];
}

declare global {
  interface Window {
    omniposDesktop?: {
      isElectron: boolean;
      platform: string;
      getTourProgress?: () => Promise<TourProgressStore>;
      saveTourProgress?: (data: TourProgressStore) => Promise<boolean>;
      getNetworkConfig?: () => Promise<NetworkConfig>;
      saveNetworkConfig?: (config: NetworkConfig) => Promise<NetworkConfig>;
      relaunchApp?: () => Promise<boolean>;
    };
  }
}
