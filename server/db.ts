import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { ApplicationSettings } from '../src/types/omnipos.ts';
import { createSqliteClient, type DbClient } from './dbClient.ts';

export const DEFAULT_SETTINGS: ApplicationSettings = {
  store_name: 'OmniPOS Market',
  store_address: 'Alger, Algérie',
  store_phone: '+213 550 00 00 00',
  store_logo_url: '',
  currency: 'DZD',
  default_language: 'ar',
  receipt_paper_width: '80mm',
  receipt_footer_fr: 'Merci pour votre visite ! À bientôt.',
  receipt_footer_ar: 'شكراً لزيارتكم! نرحب بكم دائماً.',
  allow_negative_stock: 'false',
  costing_policy: 'last_cost',
  expiry_alert_days: '30',
  invoice_prefix: 'FAC',
  return_prefix: 'RET',
  purchase_prefix: 'ACH',
  auto_backup_enabled: 'true',
  auto_backup_interval_hours: '24',
  loyalty_enabled: 'true',
  loyalty_earn_amount_dzd: '100',
  loyalty_min_redeem_points: '0',
  loyalty_point_value_cents: '0',
  loyalty_allow_earn: 'true',
  loyalty_allow_redeem: 'true',
  payroll_default_minute_rate_cents: '0',
  payroll_default_work_hours_per_day: '8',
  github_repo: 'AAymenAA/OmniiPOS',
  github_branch: 'main',
  github_installed_sha: '',
  github_last_checked_at: '',
};

export function createRawSqliteDatabase(dbFilePath: string): DatabaseSync {
  if (dbFilePath !== ':memory:') {
    const dir = path.dirname(dbFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(dbFilePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA cache_size = -16000;');
  if (dbFilePath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA wal_autocheckpoint = 1000;');
  }

  initializeSchema(db);
  return db;
}

export function createDatabase(dbFilePath: string): DbClient {
  const sqliteDb = createRawSqliteDatabase(dbFilePath);
  return createSqliteClient(sqliteDb);
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'manager', 'cashier', 'inventory_manager')),
      is_active INTEGER NOT NULL DEFAULT 1,
      custom_permissions TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_fr TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_fr TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      description TEXT,
      unit_barcode TEXT,
      purchase_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(purchase_price_cents >= 0),
      unit_selling_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(unit_selling_price_cents >= 0),
      has_pack INTEGER NOT NULL DEFAULT 0,
      pack_barcode TEXT,
      pack_selling_price_cents INTEGER CHECK(pack_selling_price_cents IS NULL OR pack_selling_price_cents >= 0),
      units_per_pack INTEGER NOT NULL DEFAULT 1 CHECK(units_per_pack >= 1),
      min_stock_qty REAL NOT NULL DEFAULT 5 CHECK(min_stock_qty >= 0),
      stock_qty REAL NOT NULL DEFAULT 0,
      damaged_qty REAL NOT NULL DEFAULT 0 CHECK(damaged_qty >= 0),
      allow_decimal INTEGER NOT NULL DEFAULT 0,
      expiration_date TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_unit_barcode
      ON products(unit_barcode) WHERE unit_barcode IS NOT NULL AND unit_barcode != '';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_pack_barcode
      ON products(pack_barcode) WHERE pack_barcode IS NOT NULL AND pack_barcode != '';

    CREATE INDEX IF NOT EXISTS idx_products_name_fr ON products(name_fr);
    CREATE INDEX IF NOT EXISTS idx_products_name_ar ON products(name_ar);
    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);

    CREATE TABLE IF NOT EXISTS product_barcodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      barcode TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_product_barcodes_product ON product_barcodes(product_id);

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      address TEXT,
      email TEXT,
      notes TEXT,
      opening_balance_cents INTEGER NOT NULL DEFAULT 0,
      current_balance_cents INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS terminals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      terminal_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      ip_address TEXT,
      device_role TEXT NOT NULL DEFAULT 'client' CHECK(device_role IN ('server', 'client')),
      last_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      last_user_name TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_terminals_code ON terminals(terminal_code);

    CREATE TABLE IF NOT EXISTS cash_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      user_name_snapshot TEXT NOT NULL,
      terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN',
      terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale',
      opened_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT,
      opening_cash_cents INTEGER NOT NULL DEFAULT 0,
      opening_float_cents INTEGER NOT NULL DEFAULT 0,
      cash_sales_cents INTEGER NOT NULL DEFAULT 0,
      cash_returns_cents INTEGER NOT NULL DEFAULT 0,
      cash_expenses_cents INTEGER NOT NULL DEFAULT 0,
      supplier_payments_cents INTEGER NOT NULL DEFAULT 0,
      expected_cash_cents INTEGER NOT NULL DEFAULT 0,
      actual_cash_cents INTEGER,
      difference_cents INTEGER,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
      destination_cash_box_id INTEGER,
      destination_cash_box_name_snapshot TEXT,
      notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_cash_sessions_status ON cash_sessions(status);

    CREATE TABLE IF NOT EXISTS purchase_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      supplier_ref TEXT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      total_cents INTEGER NOT NULL CHECK(total_cents >= 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents >= 0),
      remaining_cents INTEGER NOT NULL DEFAULT 0 CHECK(remaining_cents >= 0),
      costing_policy TEXT NOT NULL DEFAULT 'last_cost',
      status TEXT NOT NULL CHECK(status IN ('paid', 'partial', 'unpaid')),
      invoice_date TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_supplier_ref
      ON purchase_invoices(supplier_id, supplier_ref)
      WHERE supplier_ref IS NOT NULL AND supplier_ref != '';

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name_snapshot TEXT NOT NULL,
      qty REAL NOT NULL CHECK(qty > 0),
      unit_cost_cents INTEGER NOT NULL CHECK(unit_cost_cents >= 0),
      line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0)
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      purchase_invoice_id INTEGER REFERENCES purchase_invoices(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      cash_session_id INTEGER REFERENCES cash_sessions(id),
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      payment_date TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      cashier_name_snapshot TEXT NOT NULL,
      cash_session_id INTEGER REFERENCES cash_sessions(id),
      terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN',
      terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale',
      total_cents INTEGER NOT NULL CHECK(total_cents >= 0),
      amount_received_cents INTEGER NOT NULL CHECK(amount_received_cents >= 0),
      change_cents INTEGER NOT NULL CHECK(change_cents >= 0),
      payment_method TEXT NOT NULL DEFAULT 'cash' CHECK(payment_method IN ('cash')),
      idempotency_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_sales_user_id ON sales(user_id);

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name_snapshot TEXT NOT NULL,
      barcode_scanned TEXT,
      is_pack INTEGER NOT NULL DEFAULT 0,
      units_per_pack_snapshot INTEGER NOT NULL DEFAULT 1,
      qty REAL NOT NULL CHECK(qty > 0),
      base_units_deducted REAL NOT NULL CHECK(base_units_deducted > 0),
      unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
      unit_cost_cents_snapshot INTEGER NOT NULL DEFAULT 0,
      line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0)
    );

    CREATE TABLE IF NOT EXISTS return_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_number TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      user_name_snapshot TEXT NOT NULL,
      cash_session_id INTEGER REFERENCES cash_sessions(id),
      terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN',
      terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale',
      total_cents INTEGER NOT NULL CHECK(total_cents >= 0),
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_returns_created_at ON return_invoices(created_at);

    CREATE TABLE IF NOT EXISTS return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_invoice_id INTEGER NOT NULL REFERENCES return_invoices(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name_snapshot TEXT NOT NULL,
      qty REAL NOT NULL CHECK(qty > 0),
      unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
      line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0),
      condition TEXT NOT NULL CHECK(condition IN ('sellable', 'damaged'))
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      movement_type TEXT NOT NULL CHECK(movement_type IN (
        'initial', 'addition', 'reduction', 'adjustment',
        'purchase', 'sale', 'return_sellable', 'return_damaged',
        'damaged', 'lost', 'transfer'
      )),
      quantity_delta REAL NOT NULL,
      previous_stock REAL NOT NULL,
      new_stock REAL NOT NULL,
      reference_type TEXT,
      reference_id INTEGER,
      user_id INTEGER NOT NULL REFERENCES users(id),
      user_name_snapshot TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL CHECK(category IN (
        'rent', 'electricity', 'water', 'transport',
        'maintenance', 'salaries', 'supplier_payment', 'other'
      )),
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      description TEXT NOT NULL,
      expense_date TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      cash_session_id INTEGER REFERENCES cash_sessions(id),
      supplier_payment_id INTEGER REFERENCES supplier_payments(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);

    CREATE TABLE IF NOT EXISTS cash_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cash_session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
      movement_type TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      reference_type TEXT,
      reference_id INTEGER,
      user_id INTEGER NOT NULL REFERENCES users(id),
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS application_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      username_snapshot TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS backup_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_name TEXT NOT NULL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'purchased')),
      requested_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      requested_by_name TEXT NOT NULL,
      purchased_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      purchased_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_products_active_stock ON products(is_active, stock_qty);
    CREATE INDEX IF NOT EXISTS idx_products_active_expiry ON products(is_active, expiration_date);
    CREATE INDEX IF NOT EXISTS idx_cash_sessions_opened_at ON cash_sessions(opened_at);
    CREATE INDEX IF NOT EXISTS idx_purchase_invoices_date ON purchase_invoices(invoice_date);
    CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier ON purchase_invoices(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_purchase_items_invoice ON purchase_items(purchase_invoice_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_payments_date ON supplier_payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier ON supplier_payments(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id);
    CREATE INDEX IF NOT EXISTS idx_return_items_invoice ON return_items(return_invoice_id);
    CREATE INDEX IF NOT EXISTS idx_return_items_product ON return_items(product_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_sp_date ON expenses(supplier_payment_id, expense_date);
    CREATE INDEX IF NOT EXISTS idx_product_requests_status ON product_requests(status, id DESC);

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN',
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires ON refresh_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS cash_boxes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      opening_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK(opening_balance_cents >= 0),
      current_balance_cents INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cash_box_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cash_box_id INTEGER NOT NULL REFERENCES cash_boxes(id),
      tx_type TEXT NOT NULL CHECK(tx_type IN (
        'opening_balance',
        'deposit',
        'withdrawal',
        'transfer_in',
        'transfer_out',
        'cashier_closing_deposit',
        'purchase_payment',
        'expense_payment'
      )),
      direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      balance_before_cents INTEGER NOT NULL,
      balance_after_cents INTEGER NOT NULL,
      transfer_group_id TEXT,
      related_cash_box_id INTEGER REFERENCES cash_boxes(id),
      source_type TEXT,
      source_id INTEGER,
      source_label TEXT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_name_snapshot TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_cash_boxes_active ON cash_boxes(is_active, name);
    CREATE INDEX IF NOT EXISTS idx_cash_box_tx_box_id ON cash_box_transactions(cash_box_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_cash_box_tx_type ON cash_box_transactions(tx_type);
    CREATE INDEX IF NOT EXISTS idx_cash_box_tx_created ON cash_box_transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_cash_box_tx_transfer_group ON cash_box_transactions(transfer_group_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_box_tx_closing_unique
      ON cash_box_transactions(source_type, source_id)
      WHERE tx_type = 'cashier_closing_deposit' AND source_type = 'cash_session' AND source_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS loyalty_customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      address TEXT,
      card_number TEXT NOT NULL UNIQUE,
      card_barcode TEXT NOT NULL UNIQUE,
      points_balance INTEGER NOT NULL DEFAULT 0 CHECK(points_balance >= 0),
      total_points_earned INTEGER NOT NULL DEFAULT 0 CHECK(total_points_earned >= 0),
      total_points_redeemed INTEGER NOT NULL DEFAULT 0 CHECK(total_points_redeemed >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      registered_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_loyalty_customers_phone ON loyalty_customers(phone);
    CREATE INDEX IF NOT EXISTS idx_loyalty_customers_card_number ON loyalty_customers(card_number);
    CREATE INDEX IF NOT EXISTS idx_loyalty_customers_barcode ON loyalty_customers(card_barcode);
    CREATE INDEX IF NOT EXISTS idx_loyalty_customers_active_name ON loyalty_customers(is_active, full_name);

    CREATE TABLE IF NOT EXISTS loyalty_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name_fr TEXT NOT NULL,
      name_ar TEXT NOT NULL,
      description TEXT,
      points_cost INTEGER NOT NULL CHECK(points_cost > 0),
      discount_cents INTEGER NOT NULL DEFAULT 0 CHECK(discount_cents >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES loyalty_customers(id) ON DELETE CASCADE,
      tx_type TEXT NOT NULL CHECK(tx_type IN (
        'earn',
        'redeem',
        'return_reversal',
        'sale_void_reversal',
        'sale_void_redeem_restore',
        'manual_adjust',
        'card_reissue'
      )),
      points_delta INTEGER NOT NULL,
      balance_before INTEGER NOT NULL CHECK(balance_before >= 0),
      balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
      eligible_amount_cents INTEGER NOT NULL DEFAULT 0,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      return_invoice_id INTEGER REFERENCES return_invoices(id) ON DELETE SET NULL,
      reward_id INTEGER REFERENCES loyalty_rewards(id) ON DELETE SET NULL,
      reference_label TEXT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_name_snapshot TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_loyalty_tx_customer ON loyalty_transactions(customer_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_loyalty_tx_sale ON loyalty_transactions(sale_id);
    CREATE INDEX IF NOT EXISTS idx_loyalty_tx_return ON loyalty_transactions(return_invoice_id);
    CREATE INDEX IF NOT EXISTS idx_loyalty_tx_created ON loyalty_transactions(created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_sale_earn_unique
      ON loyalty_transactions(sale_id) WHERE tx_type = 'earn' AND sale_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_sale_redeem_unique
      ON loyalty_transactions(sale_id) WHERE tx_type = 'redeem' AND sale_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_sale_void_unique
      ON loyalty_transactions(sale_id) WHERE tx_type = 'sale_void_reversal' AND sale_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_sale_void_restore_unique
      ON loyalty_transactions(sale_id) WHERE tx_type = 'sale_void_redeem_restore' AND sale_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_return_unique
      ON loyalty_transactions(return_invoice_id) WHERE tx_type = 'return_reversal' AND return_invoice_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS employee_payroll_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      pay_mode TEXT NOT NULL DEFAULT 'monthly_fixed' CHECK(pay_mode IN ('per_minute', 'monthly_fixed')),
      monthly_salary_cents INTEGER NOT NULL DEFAULT 0 CHECK(monthly_salary_cents >= 0),
      minute_rate_cents INTEGER CHECK(minute_rate_cents IS NULL OR minute_rate_cents >= 0),
      job_title TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employee_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      work_date TEXT NOT NULL,
      clock_in_at TEXT NOT NULL,
      clock_out_at TEXT,
      break_minutes INTEGER NOT NULL DEFAULT 0 CHECK(break_minutes >= 0),
      worked_minutes INTEGER NOT NULL DEFAULT 0 CHECK(worked_minutes >= 0),
      minute_rate_cents_snapshot INTEGER NOT NULL DEFAULT 0 CHECK(minute_rate_cents_snapshot >= 0),
      earned_cents INTEGER NOT NULL DEFAULT 0 CHECK(earned_cents >= 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
      notes TEXT,
      recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      recorded_by_name_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON employee_attendance(user_id, work_date DESC);
    CREATE INDEX IF NOT EXISTS idx_attendance_date ON employee_attendance(work_date DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_open_unique
      ON employee_attendance(user_id) WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS employee_payroll_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period_month TEXT NOT NULL,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('absence', 'advance', 'deduction')),
      entry_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0 CHECK(amount_cents >= 0),
      absence_days REAL NOT NULL DEFAULT 0 CHECK(absence_days >= 0),
      cash_box_id INTEGER REFERENCES cash_boxes(id) ON DELETE SET NULL,
      cash_session_id INTEGER REFERENCES cash_sessions(id) ON DELETE SET NULL,
      expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
      notes TEXT,
      recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      recorded_by_name_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_adj_user_period ON employee_payroll_adjustments(user_id, period_month);
    CREATE INDEX IF NOT EXISTS idx_payroll_adj_period ON employee_payroll_adjustments(period_month, entry_date DESC);

    CREATE TABLE IF NOT EXISTS employee_salary_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name_snapshot TEXT NOT NULL,
      period_month TEXT NOT NULL,
      payment_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      payment_kind TEXT NOT NULL CHECK(payment_kind IN ('full', 'partial')),
      payment_source TEXT NOT NULL CHECK(payment_source IN ('cash_box', 'cash_register')),
      cash_box_id INTEGER REFERENCES cash_boxes(id) ON DELETE SET NULL,
      cash_box_name_snapshot TEXT,
      cash_session_id INTEGER REFERENCES cash_sessions(id) ON DELETE SET NULL,
      expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
      notes TEXT,
      paid_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      paid_by_name_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_salary_pay_user_period ON employee_salary_payments(user_id, period_month);
    CREATE INDEX IF NOT EXISTS idx_salary_pay_period ON employee_salary_payments(period_month, payment_date DESC);

    CREATE TABLE IF NOT EXISTS product_discounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      name TEXT,
      discount_type TEXT NOT NULL CHECK(discount_type IN ('percentage', 'fixed_amount')),
      discount_value REAL NOT NULL CHECK(discount_value > 0),
      starts_at TEXT NOT NULL,
      ends_at TEXT,
      max_quantity REAL,
      used_quantity REAL NOT NULL DEFAULT 0 CHECK(used_quantity >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_name_snapshot TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_product_discounts_product_active ON product_discounts(product_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_product_discounts_ends_at ON product_discounts(ends_at);
  `);

  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userColumns.some((col) => col.name === 'custom_permissions')) {
    db.exec('ALTER TABLE users ADD COLUMN custom_permissions TEXT;');
  }

  const productColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
  if (!productColumns.some((col) => col.name === 'is_favorite')) {
    db.exec('ALTER TABLE products ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;');
  }
  if (!productColumns.some((col) => col.name === 'loyalty_enabled')) {
    db.exec('ALTER TABLE products ADD COLUMN loyalty_enabled INTEGER NOT NULL DEFAULT 1;');
  }

  const cashColumns = db.prepare('PRAGMA table_info(cash_sessions)').all() as Array<{ name: string }>;
  if (!cashColumns.some((col) => col.name === 'terminal_id')) {
    db.exec("ALTER TABLE cash_sessions ADD COLUMN terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN';");
  }
  if (!cashColumns.some((col) => col.name === 'terminal_name_snapshot')) {
    db.exec("ALTER TABLE cash_sessions ADD COLUMN terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale';");
  }
  if (!cashColumns.some((col) => col.name === 'destination_cash_box_id')) {
    db.exec('ALTER TABLE cash_sessions ADD COLUMN destination_cash_box_id INTEGER REFERENCES cash_boxes(id);');
  }
  if (!cashColumns.some((col) => col.name === 'destination_cash_box_name_snapshot')) {
    db.exec('ALTER TABLE cash_sessions ADD COLUMN destination_cash_box_name_snapshot TEXT;');
  }

  const purchaseColumns = db.prepare('PRAGMA table_info(purchase_invoices)').all() as Array<{ name: string }>;
  if (!purchaseColumns.some((col) => col.name === 'cash_box_id')) {
    db.exec('ALTER TABLE purchase_invoices ADD COLUMN cash_box_id INTEGER REFERENCES cash_boxes(id);');
  }

  const supplierPayColumns = db.prepare('PRAGMA table_info(supplier_payments)').all() as Array<{ name: string }>;
  if (!supplierPayColumns.some((col) => col.name === 'cash_box_id')) {
    db.exec('ALTER TABLE supplier_payments ADD COLUMN cash_box_id INTEGER REFERENCES cash_boxes(id);');
  }

  const expenseColumns = db.prepare('PRAGMA table_info(expenses)').all() as Array<{ name: string }>;
  if (!expenseColumns.some((col) => col.name === 'cash_box_id')) {
    db.exec('ALTER TABLE expenses ADD COLUMN cash_box_id INTEGER REFERENCES cash_boxes(id);');
  }

  const saleColumns = db.prepare('PRAGMA table_info(sales)').all() as Array<{ name: string }>;
  if (!saleColumns.some((col) => col.name === 'terminal_id')) {
    db.exec("ALTER TABLE sales ADD COLUMN terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN';");
  }
  if (!saleColumns.some((col) => col.name === 'terminal_name_snapshot')) {
    db.exec("ALTER TABLE sales ADD COLUMN terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale';");
  }
  if (!saleColumns.some((col) => col.name === 'idempotency_key')) {
    db.exec('ALTER TABLE sales ADD COLUMN idempotency_key TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'customer_id')) {
    db.exec('ALTER TABLE sales ADD COLUMN customer_id INTEGER REFERENCES loyalty_customers(id) ON DELETE SET NULL;');
  }
  if (!saleColumns.some((col) => col.name === 'customer_name_snapshot')) {
    db.exec('ALTER TABLE sales ADD COLUMN customer_name_snapshot TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'customer_card_number_snapshot')) {
    db.exec('ALTER TABLE sales ADD COLUMN customer_card_number_snapshot TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'subtotal_cents')) {
    db.exec('ALTER TABLE sales ADD COLUMN subtotal_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleColumns.some((col) => col.name === 'loyalty_eligible_cents')) {
    db.exec('ALTER TABLE sales ADD COLUMN loyalty_eligible_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleColumns.some((col) => col.name === 'loyalty_points_earned')) {
    db.exec('ALTER TABLE sales ADD COLUMN loyalty_points_earned INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleColumns.some((col) => col.name === 'loyalty_points_redeemed')) {
    db.exec('ALTER TABLE sales ADD COLUMN loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleColumns.some((col) => col.name === 'loyalty_discount_cents')) {
    db.exec('ALTER TABLE sales ADD COLUMN loyalty_discount_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleColumns.some((col) => col.name === 'loyalty_points_balance_after')) {
    db.exec('ALTER TABLE sales ADD COLUMN loyalty_points_balance_after INTEGER;');
  }
  if (!saleColumns.some((col) => col.name === 'status')) {
    db.exec("ALTER TABLE sales ADD COLUMN status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('completed', 'voided'));");
  }
  if (!saleColumns.some((col) => col.name === 'voided_at')) {
    db.exec('ALTER TABLE sales ADD COLUMN voided_at TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'voided_by_user_id')) {
    db.exec('ALTER TABLE sales ADD COLUMN voided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;');
  }
  if (!saleColumns.some((col) => col.name === 'voided_by_name_snapshot')) {
    db.exec('ALTER TABLE sales ADD COLUMN voided_by_name_snapshot TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'void_reason')) {
    db.exec('ALTER TABLE sales ADD COLUMN void_reason TEXT;');
  }

  const returnColumns = db.prepare('PRAGMA table_info(return_invoices)').all() as Array<{ name: string }>;
  if (!returnColumns.some((col) => col.name === 'terminal_id')) {
    db.exec("ALTER TABLE return_invoices ADD COLUMN terminal_id TEXT NOT NULL DEFAULT 'POS-MAIN';");
  }
  if (!returnColumns.some((col) => col.name === 'terminal_name_snapshot')) {
    db.exec("ALTER TABLE return_invoices ADD COLUMN terminal_name_snapshot TEXT NOT NULL DEFAULT 'Caisse Principale';");
  }
  if (!returnColumns.some((col) => col.name === 'customer_id')) {
    db.exec('ALTER TABLE return_invoices ADD COLUMN customer_id INTEGER REFERENCES loyalty_customers(id) ON DELETE SET NULL;');
  }
  if (!returnColumns.some((col) => col.name === 'customer_name_snapshot')) {
    db.exec('ALTER TABLE return_invoices ADD COLUMN customer_name_snapshot TEXT;');
  }
  if (!returnColumns.some((col) => col.name === 'sale_id')) {
    db.exec('ALTER TABLE return_invoices ADD COLUMN sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL;');
  }
  if (!returnColumns.some((col) => col.name === 'loyalty_points_reversed')) {
    db.exec('ALTER TABLE return_invoices ADD COLUMN loyalty_points_reversed INTEGER NOT NULL DEFAULT 0;');
  }

  const terminalColumns = db.prepare('PRAGMA table_info(terminals)').all() as Array<{ name: string }>;
  if (!terminalColumns.some((col) => col.name === 'device_role')) {
    db.exec("ALTER TABLE terminals ADD COLUMN device_role TEXT NOT NULL DEFAULT 'client';");
  }

  db.exec('CREATE INDEX IF NOT EXISTS idx_cash_sessions_terminal_status ON cash_sessions(terminal_id, status);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sales_terminal_id ON sales(terminal_id);');
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_idempotency_key ON sales(idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';"
  );
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_favorite ON products(is_favorite);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_stock_min ON products(stock_qty, min_stock_qty);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_stock_movements_product_id ON stock_movements(product_id, id DESC);');

  const insertSetting = db.prepare(
    'INSERT INTO application_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING'
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, String(v));
  }
  db.prepare(
    "UPDATE application_settings SET value = ? WHERE key = 'github_repo' AND TRIM(value) = ''"
  ).run('AAymenAA/OmniiPOS');

  migrateProductForeignKeysNullable(db);

  const saleItemColumns = db.prepare('PRAGMA table_info(sale_items)').all() as Array<{ name: string }>;
  if (!saleItemColumns.some((col) => col.name === 'loyalty_enabled_snapshot')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN loyalty_enabled_snapshot INTEGER NOT NULL DEFAULT 1;');
  }
  if (!saleItemColumns.some((col) => col.name === 'discount_id')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN discount_id INTEGER REFERENCES product_discounts(id) ON DELETE SET NULL;');
  }
  if (!saleItemColumns.some((col) => col.name === 'original_unit_price_cents')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN original_unit_price_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleItemColumns.some((col) => col.name === 'discounted_qty')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN discounted_qty REAL NOT NULL DEFAULT 0;');
  }
  if (!saleItemColumns.some((col) => col.name === 'discount_amount_cents')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN discount_amount_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!saleItemColumns.some((col) => col.name === 'discount_label_snapshot')) {
    db.exec('ALTER TABLE sale_items ADD COLUMN discount_label_snapshot TEXT;');
  }
  if (!saleColumns.some((col) => col.name === 'promo_discount_cents')) {
    db.exec('ALTER TABLE sales ADD COLUMN promo_discount_cents INTEGER NOT NULL DEFAULT 0;');
  }
  const returnItemColumns = db.prepare('PRAGMA table_info(return_items)').all() as Array<{ name: string }>;
  if (!returnItemColumns.some((col) => col.name === 'loyalty_enabled_snapshot')) {
    db.exec('ALTER TABLE return_items ADD COLUMN loyalty_enabled_snapshot INTEGER NOT NULL DEFAULT 1;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_sales_customer_id ON sales(customer_id);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_returns_customer_id ON return_invoices(customer_id);');
}

function tableNeedsNullableProductFk(db: DatabaseSync, tableName: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string; notnull: number }>;
  const prodCol = cols.find((c) => c.name === 'product_id');
  if (!prodCol || prodCol.notnull === 1) return true;
  const fks = db.prepare(`PRAGMA foreign_key_list(${tableName})`).all() as Array<{
    from: string;
    on_delete: string;
  }>;
  const prodFk = fks.find((fk) => fk.from === 'product_id');
  return !prodFk || prodFk.on_delete.toUpperCase() !== 'SET NULL';
}

function migrateProductForeignKeysNullable(db: DatabaseSync): void {
  const needsPurchase = tableNeedsNullableProductFk(db, 'purchase_items');
  const needsSale = tableNeedsNullableProductFk(db, 'sale_items');
  const needsReturn = tableNeedsNullableProductFk(db, 'return_items');
  if (!needsPurchase && !needsSale && !needsReturn) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    runTransaction(db, () => {
      if (needsPurchase) {
        db.exec(`
          CREATE TABLE purchase_items_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
            product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
            product_name_snapshot TEXT NOT NULL,
            qty REAL NOT NULL CHECK(qty > 0),
            unit_cost_cents INTEGER NOT NULL CHECK(unit_cost_cents >= 0),
            line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0)
          );
          INSERT INTO purchase_items_migrated (id, purchase_invoice_id, product_id, product_name_snapshot, qty, unit_cost_cents, line_total_cents)
            SELECT id, purchase_invoice_id, product_id, product_name_snapshot, qty, unit_cost_cents, line_total_cents FROM purchase_items;
          DROP TABLE purchase_items;
          ALTER TABLE purchase_items_migrated RENAME TO purchase_items;
          CREATE INDEX IF NOT EXISTS idx_purchase_items_invoice ON purchase_items(purchase_invoice_id);
        `);
      }

      if (needsSale) {
        db.exec(`
          CREATE TABLE sale_items_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
            product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
            product_name_snapshot TEXT NOT NULL,
            barcode_scanned TEXT,
            is_pack INTEGER NOT NULL DEFAULT 0,
            units_per_pack_snapshot INTEGER NOT NULL DEFAULT 1,
            qty REAL NOT NULL CHECK(qty > 0),
            base_units_deducted REAL NOT NULL CHECK(base_units_deducted > 0),
            unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
            unit_cost_cents_snapshot INTEGER NOT NULL DEFAULT 0,
            line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0)
          );
          INSERT INTO sale_items_migrated (id, sale_id, product_id, product_name_snapshot, barcode_scanned, is_pack, units_per_pack_snapshot, qty, base_units_deducted, unit_price_cents, unit_cost_cents_snapshot, line_total_cents)
            SELECT id, sale_id, product_id, product_name_snapshot, barcode_scanned, is_pack, units_per_pack_snapshot, qty, base_units_deducted, unit_price_cents, unit_cost_cents_snapshot, line_total_cents FROM sale_items;
          DROP TABLE sale_items;
          ALTER TABLE sale_items_migrated RENAME TO sale_items;
          CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
          CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id);
        `);
      }

      if (needsReturn) {
        db.exec(`
          CREATE TABLE return_items_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            return_invoice_id INTEGER NOT NULL REFERENCES return_invoices(id) ON DELETE CASCADE,
            product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
            product_name_snapshot TEXT NOT NULL,
            qty REAL NOT NULL CHECK(qty > 0),
            unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
            line_total_cents INTEGER NOT NULL CHECK(line_total_cents >= 0),
            condition TEXT NOT NULL CHECK(condition IN ('sellable', 'damaged'))
          );
          INSERT INTO return_items_migrated (id, return_invoice_id, product_id, product_name_snapshot, qty, unit_price_cents, line_total_cents, condition)
            SELECT id, return_invoice_id, product_id, product_name_snapshot, qty, unit_price_cents, line_total_cents, condition FROM return_items;
          DROP TABLE return_items;
          ALTER TABLE return_items_migrated RENAME TO return_items;
          CREATE INDEX IF NOT EXISTS idx_return_items_invoice ON return_items(return_invoice_id);
          CREATE INDEX IF NOT EXISTS idx_return_items_product ON return_items(product_id);
        `);
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function runTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

export function verifyDatabaseIntegrity(db: DatabaseSync): boolean {
  const row = db.prepare('PRAGMA integrity_check;').get() as { integrity_check: string } | undefined;
  return row?.integrity_check === 'ok';
}
