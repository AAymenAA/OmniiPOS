import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, verifyDatabaseIntegrity } from '../server/db.ts';
import { hasPermission, verifyPassword } from '../server/security.ts';
import * as svc from '../server/services/posService.ts';
import { translations } from '../src/i18n/translations.ts';
import { calculateTieredLinePricing } from '../src/utils/posCart.ts';

test('OmniPOS full business logic & integrity test suite (20 scenarios)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupDir = path.join(tmpDir, 'backups');
  const ctx = { db: createDatabase(dbPath), dbPath, backupDir };

  t.after(() => {
    try {
      ctx.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Scenario 19 & 20: Bootstrap Admin, Password Hashing, RBAC & Bilingual completeness
  const admin = svc.bootstrapAdmin(ctx.db, {
    username: 'admin',
    full_name: 'Admin Principal',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  assert.equal(admin.role, 'admin');

  const adminRow = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(admin.id) as {
    password_hash: string;
  };
  assert.notEqual(adminRow.password_hash, 'StrongPassword123');
  assert.equal(verifyPassword('StrongPassword123', adminRow.password_hash), true);

  const cashier = svc.createUser(ctx.db, admin, {
    username: 'cashier1',
    full_name: 'Karim Cashier',
    password: 'CashierPass123',
    role: 'cashier',
  });
  assert.equal(hasPermission('cashier', 'pos.sell'), true);
  assert.equal(hasPermission('cashier', 'products.edit_price'), false);
  assert.equal(hasPermission('cashier', 'settings.manage'), false);
  assert.equal(hasPermission('inventory_manager', 'products.manage'), true);
  assert.equal(hasPermission('manager', 'reports.view'), true);
  assert.equal(hasPermission('admin', 'backup.manage'), true);

  // Bilingual dictionary parity
  assert.ok(translations.ar.nav.pos.length > 0);
  assert.ok(translations.fr.nav.pos.length > 0);

  // Scenario 1 & 2: Add Products (Unit, Pack, No-Barcode, Decimal) & Register Initial Stock
  const cat = svc.createCategory(ctx.db, admin, { name_fr: 'Laiterie', name_ar: 'ألبان' }) as {
    id: number;
  };

  const milk = svc.createProduct(ctx.db, admin, {
    name_fr: 'Lait UHT 1L',
    name_ar: 'حليب 1 لتر',
    category_id: cat.id,
    unit_barcode: '6130001',
    purchase_price_cents: 10000, // 100 DA
    unit_selling_price_cents: 13000, // 130 DA
    has_pack: true,
    pack_barcode: '6130012',
    pack_selling_price_cents: 150000, // 1500 DA for pack of 12
    units_per_pack: 12,
    min_stock_qty: 10,
    initial_stock_qty: 30,
    allow_decimal: false,
  });

  const apples = svc.createProduct(ctx.db, admin, {
    name_fr: 'Pommes Vrac',
    name_ar: 'تفاح',
    category_id: cat.id,
    unit_barcode: null, // No barcode
    purchase_price_cents: 20000, // 200 DA/kg
    unit_selling_price_cents: 30000, // 300 DA/kg
    min_stock_qty: 5,
    initial_stock_qty: 10,
    allow_decimal: true,
  });

  const bread = svc.createProduct(ctx.db, admin, {
    name_fr: 'Pain Baguette',
    name_ar: 'خبز',
    category_id: cat.id,
    unit_barcode: null,
    purchase_price_cents: 1000,
    unit_selling_price_cents: 1500,
    min_stock_qty: 10,
    initial_stock_qty: 20,
    allow_decimal: false,
  });

  // Prevent duplicate barcode
  assert.throws(() => {
    svc.createProduct(ctx.db, admin, {
      name_fr: 'Duplicate Test',
      name_ar: 'مكرر',
      unit_barcode: '6130012', // collides with milk pack barcode
      purchase_price_cents: 1000,
      unit_selling_price_cents: 2000,
    });
  }, /already assigned/);

  // Cashier cannot modify prices
  assert.throws(() => {
    svc.updateProduct(
      ctx.db,
      cashier,
      milk.id,
      { unit_selling_price_cents: 5000 },
      hasPermission(cashier.role, 'products.edit_price')
    );
  }, /permission/i);

  // Scenario 13: Open Cash Session (10,000 DA opening + 2,000 DA float = 12,000 DA)
  const session = svc.openCashSession(ctx.db, cashier, {
    opening_cash_cents: 1000000,
    opening_float_cents: 200000,
    notes: 'Morning shift',
  });
  assert.equal(session.expected_cash_cents, 1200000);

  // Scenario 3, 4, 5, 6: Barcode scan sale, No-barcode sale, Pack sale (2 packs = 24 units), Decimal sale (1.5 kg)
  const barcodeMatch = svc.findProductByBarcode(ctx.db, '6130012');
  assert.equal(barcodeMatch?.matchedAs, 'pack');

  const sale = svc.createSale(ctx.db, cashier, {
    items: [
      { product_id: milk.id, qty: 2, is_pack: true, barcode_scanned: '6130012' }, // 2 * 1500 = 3000 DA, deducts 24 units
      { product_id: milk.id, qty: 1, is_pack: false, barcode_scanned: '6130001' }, // 130 DA, deducts 1 unit
      { product_id: apples.id, qty: 1.5, is_pack: false }, // 1.5 * 300 = 450 DA, deducts 1.5 kg
      { product_id: bread.id, qty: 2, is_pack: false }, // 2 * 15 = 30 DA, deducts 2 units
    ],
    amount_received_cents: 400000, // 4000 DA
  }) as unknown as { total_cents: number; change_cents: number };

  assert.equal(sale.total_cents, 361000); // 3610.00 DA
  assert.equal(sale.change_cents, 39000); // 390.00 DA

  const milkAfterSale = ctx.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(milk.id) as {
    stock_qty: number;
  };
  assert.equal(milkAfterSale.stock_qty, 5); // 30 - 24 - 1 = 5

  // Scenario 7: Prevent sales exceeding available stock
  assert.throws(() => {
    svc.createSale(ctx.db, cashier, {
      items: [{ product_id: milk.id, qty: 1, is_pack: true }], // needs 12, only 5 left
      amount_received_cents: 200000,
    });
  }, /Insufficient stock/);

  // Scenario 8 & 9: Register Purchase & Partial Supplier Payment
  const supplier = svc.createSupplier(ctx.db, admin, {
    name: 'Grossiste Centre',
    opening_balance_cents: 0,
  }) as { id: number };

  const purchase = svc.createPurchaseInvoice(ctx.db, admin, {
    supplier_id: supplier.id,
    supplier_ref: 'BL-2026-001',
    paid_cents: 50000, // Paid 500 DA out of 1000 DA
    pay_from_cash_register: true,
    items: [{ product_id: milk.id, qty: 10, unit_cost_cents: 10000 }],
  }) as unknown as { total_cents: number; remaining_cents: number; status: string };

  assert.equal(purchase.total_cents, 100000);
  assert.equal(purchase.remaining_cents, 50000);
  assert.equal(purchase.status, 'partial');

  const supAfterPur = ctx.db.prepare('SELECT current_balance_cents FROM suppliers WHERE id = ?').get(supplier.id) as {
    current_balance_cents: number;
  };
  assert.equal(supAfterPur.current_balance_cents, 50000);

  // Scenario 10 & 11: Sellable Return + Damaged Return
  const ret = svc.createReturn(ctx.db, cashier, {
    items: [
      { product_id: milk.id, qty: 1, condition: 'sellable' }, // +130 DA refund, +1 sellable stock
      { product_id: bread.id, qty: 2, condition: 'damaged' }, // +30 DA refund, +2 damaged_qty, 0 sellable stock change
    ],
  }) as unknown as { total_cents: number };
  assert.equal(ret.total_cents, 16000); // 160 DA

  const milkAfterRet = ctx.db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(milk.id) as {
    stock_qty: number;
  };
  assert.equal(milkAfterRet.stock_qty, 16); // 5 + 10 (purchase) + 1 (sellable return) = 16

  const breadAfterRet = ctx.db
    .prepare('SELECT stock_qty, damaged_qty FROM products WHERE id = ?')
    .get(bread.id) as { stock_qty: number; damaged_qty: number };
  assert.equal(breadAfterRet.stock_qty, 18); // 20 - 2 sale, NOT increased by damaged return
  assert.equal(breadAfterRet.damaged_qty, 2);

  // Scenario 12: Register General Expense (300 DA)
  svc.createExpense(ctx.db, admin, {
    category: 'electricity',
    amount_cents: 30000,
    description: 'Sonelgaz',
    deduct_from_cash_register: true,
  });

  // Scenario 14 & 15: Verify Exact Cash Formula & Close Cash Session with discrepancy
  // Opening (10000) + Float (2000) + Sales (3610) - Returns (160) - Expenses (300) - SupplierPayments (500) = 14650 DA = 1465000 cents
  const active = svc.getActiveCashSession(ctx.db);
  assert.ok(active);
  assert.equal(active.expected_cash_cents, 1465000);

  const closed = svc.closeCashSession(ctx.db, cashier, active.id, {
    actual_cash_cents: 1460000, // 50 DA shortage
  });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.difference_cents, -5000);

  // Scenario 16 & 17: Verify Dashboard Profit, Paid Purchases, Expenses & Reports Consistency
  const dash = svc.getDashboardMetrics(ctx.db);
  assert.equal(dash.kpis.total_sales_cents, 361000);
  assert.equal(dash.kpis.total_returns_cents, 16000);
  assert.equal(dash.kpis.net_sales_cents, 345000);
  assert.equal(dash.kpis.total_purchase_cost_cents, 100000);
  assert.equal(dash.kpis.paid_purchase_cost_cents, 50000);
  assert.equal(dash.kpis.total_expenses_cents, 30000);
  // COGS: (25 * 100 + 1.5 * 200 + 2 * 10) - (1 * 100 sellable return) = (2500 + 300 + 20) - 100 = 2720 DA = 272000 cents
  assert.equal(dash.kpis.cogs_cents, 272000);
  // Gross Profit: 3450 - 2720 = 730 DA = 73000 cents
  assert.equal(dash.kpis.gross_profit_cents, 73000);

  const rep = svc.getReports(ctx.db, {});
  assert.equal(rep.summary.paid_purchase_cost_cents, 50000);
  assert.equal(rep.expensesReport.length, 1);
  assert.equal(rep.expensesByCategory.length, 1);

  // Paying remaining 500 DA debt directly to supplier adds to paid_purchase_cost_cents
  svc.recordSupplierPayment(ctx.db, admin, {
    supplier_id: supplier.id,
    amount_cents: 50000,
    pay_from_cash_register: false,
    notes: 'Règlement solde fournisseur',
  });
  const supAfterDebtPay = ctx.db
    .prepare('SELECT current_balance_cents FROM suppliers WHERE id = ?')
    .get(supplier.id) as { current_balance_cents: number };
  assert.equal(supAfterDebtPay.current_balance_cents, 0);

  // Paying an additional 250 DA via Expenses -> supplier_payment also adds to paid_purchase_cost_cents (not expenses)
  svc.createExpense(ctx.db, admin, {
    category: 'supplier_payment',
    supplier_id: supplier.id,
    amount_cents: 25000,
    description: 'Avance fournisseur',
    deduct_from_cash_register: false,
  });

  const dashAfterSupPay = svc.getDashboardMetrics(ctx.db);
  assert.equal(dashAfterSupPay.kpis.paid_purchase_cost_cents, 125000); // 500 + 500 + 250 = 1250 DA
  assert.equal(dashAfterSupPay.kpis.total_expenses_cents, 30000); // unchanged at 300 DA
  const repAfterSupPay = svc.getReports(ctx.db, {});
  assert.equal(repAfterSupPay.summary.paid_purchase_cost_cents, 125000);
  assert.equal(repAfterSupPay.supplierPaymentsReport.length, 3);

  // Scenario 18: Database Backup & Restore Verification
  const backup = svc.createDatabaseBackup(ctx.db, backupDir, admin, 'test') as { filename: string; file_path: string };
  assert.ok(fs.existsSync(backup.file_path));

  // Add a product after backup, then restore and confirm DB reverts cleanly
  svc.createProduct(ctx.db, admin, {
    name_fr: 'Temp Product',
    name_ar: 'مؤقت',
    purchase_price_cents: 1000,
    unit_selling_price_cents: 2000,
  });
  assert.equal(svc.listProducts(ctx.db).length, 4);

  svc.restoreDatabaseFromBackup(ctx, backupDir, backup.filename, admin);
  assert.equal(verifyDatabaseIntegrity(ctx.db), true);
  assert.equal(svc.listProducts(ctx.db).length, 3);
});

test('OmniPOS CSV product import handles BOM, multiline quotes, duplicates, RBAC, and full real catalog CSV', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-csv-test-'));
  const dbPath = path.join(tmpDir, 'csv-test.db');
  const db = createDatabase(dbPath);

  t.after(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin CSV',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier = svc.createUser(db, admin, {
    username: 'cashier1',
    full_name: 'Cashier',
    password: 'CashierPass123',
    role: 'cashier',
  });

  const sampleCsv =
    '\uFEFFcodeart,designation,barcode,reference,purchase_price,sale_price,family,brand,sales_unit,vat_rate,stock_quantity,available_quantity\r\n' +
    '00001,"DANETTE  DANONE  CHOCOLAT\r\n",6130646000745,,31.5,35,Produits Laitiers,Danone,,0,1,1\r\n' +
    '00002,POMMES VRAC,2500019,REF-2,120,180,Fruits,,KG,0,2.75,2.75\r\n' +
    '00003,"KETCHUP ""LESIEUR""",613000999,,100,150,Sauces,,,0,-5,0\r\n' +
    '00004,DANETTE UPDATED,,REF-4,33,40,,,,0,5,5\r\n' +
    '00005,DANETTE DUPLICATE BARCODE,6130646000745,,32,38,Produits Laitiers,,,0,4,4\r\n';

  // RBAC: user without products.edit_price cannot request updatePricesExisting: true
  assert.throws(() => {
    svc.importProductsFromCsv(
      db,
      cashier,
      { csvText: sampleCsv, duplicateStrategy: 'update', updatePricesExisting: true },
      false
    );
  }, /permission/i);

  const res = svc.importProductsFromCsv(
    db,
    admin,
    {
      csvText: sampleCsv,
      duplicateStrategy: 'update',
      updatePricesExisting: true,
      importStock: true,
      clampNegativeStock: true,
      autoCreateCategories: true,
    },
    true
  );

  assert.equal(res.totalRows, 5);
  assert.equal(res.created, 4); // row 5 updated row 1 by matching barcode 6130646000745
  assert.equal(res.updated, 1);
  assert.equal(res.categoriesCreated, 3); // Produits Laitiers, Fruits, Sauces
  assert.equal(res.totalErrors, 0);

  const danette = svc.findProductByBarcode(db, '6130646000745')?.product;
  assert.ok(danette);
  assert.equal(danette.name_fr, 'DANETTE DUPLICATE BARCODE');
  assert.equal(danette.purchase_price_cents, 3200);
  assert.equal(danette.unit_selling_price_cents, 3800);
  assert.equal(danette.stock_qty, 4);

  const apples = svc.findProductByBarcode(db, '2500019')?.product;
  assert.ok(apples);
  assert.equal(apples.allow_decimal, 1);
  assert.equal(apples.stock_qty, 2.75);

  const ketchup = svc.findProductByBarcode(db, '613000999')?.product;
  assert.ok(ketchup);
  assert.equal(ketchup.name_fr, 'KETCHUP "LESIEUR"');
  assert.equal(ketchup.stock_qty, 0); // clamped from -5

  // Skip strategy preserves existing values on matching barcodes
  const skipRes = svc.importProductsFromCsv(
    db,
    admin,
    {
      csvText:
        'codeart,designation,barcode,purchase_price,sale_price,stock_quantity\n' +
        '00001,SHOULD NOT OVERWRITE,6130646000745,999,999,99\n',
      duplicateStrategy: 'skip',
    },
    true
  );
  assert.equal(skipRes.skipped, 1);
  assert.equal(skipRes.updated, 0);
  assert.equal(svc.findProductByBarcode(db, '6130646000745')?.product.unit_selling_price_cents, 3800);

  // Validate full 16,330-line real attached CSV file imports cleanly
  const realCsvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/products-gestium_sup_vip_market-20261201-120204_97e7257c.csv'
  );
  if (fs.existsSync(realCsvPath)) {
    const realCsvDbPath = path.join(tmpDir, 'real-csv.db');
    const realDb = createDatabase(realCsvDbPath);
    try {
      const realAdmin = svc.bootstrapAdmin(realDb, {
        username: 'admin',
        full_name: 'Admin Real CSV',
        password: 'StrongPassword123',
        seed_catalog: false,
      });
      const csvText = fs.readFileSync(realCsvPath, 'utf8');
      const realRes = svc.importProductsFromCsv(
        realDb,
        realAdmin,
        {
          csvText,
          duplicateStrategy: 'update',
          updatePricesExisting: true,
          importStock: true,
          clampNegativeStock: true,
          autoCreateCategories: true,
        },
        true
      );
      assert.ok(realRes.totalRows > 15000);
      assert.ok(realRes.created > 15000);
      assert.equal(realRes.totalErrors, 0);

      const firstItem = svc.findProductByBarcode(realDb, '6130646000745')?.product;
      assert.ok(firstItem);
      assert.equal(firstItem.name_fr, 'DANETTE DANONE CHOCOLAT');
      assert.equal(firstItem.purchase_price_cents, 3150);
      assert.equal(firstItem.unit_selling_price_cents, 3500);
      assert.equal(firstItem.stock_qty, 1);

      const olives = svc.findProductByBarcode(realDb, '2500019')?.product;
      assert.ok(olives);
      assert.equal(olives.name_ar, 'زيتون أسود');
    } finally {
      realDb.close();
    }
  }
});

test('OmniPOS POS cart keeps quantity in units and applies tiered pack pricing automatically', (t) => {
  const product = {
    id: 42,
    name_fr: 'Eau 1.5L',
    name_ar: 'ماء 1.5 لتر',
    category_id: null,
    description: null,
    unit_barcode: '6130001',
    purchase_price_cents: 3000,
    unit_selling_price_cents: 5000, // 50 DA/unit
    has_pack: 1,
    pack_barcode: '6130006',
    pack_selling_price_cents: 25000, // 250 DA/pack of 6
    units_per_pack: 6,
    min_stock_qty: 5,
    stock_qty: 100,
    damaged_qty: 0,
    allow_decimal: 0,
    expiration_date: null,
    is_active: 1,
    created_at: '',
    updated_at: '',
  };

  const cases = [
    { qty: 1, packs: 0, rem: 1, totalCents: 5000 }, // 50 DA
    { qty: 5, packs: 0, rem: 5, totalCents: 25000 }, // 250 DA
    { qty: 6, packs: 1, rem: 0, totalCents: 25000 }, // 250 DA
    { qty: 7, packs: 1, rem: 1, totalCents: 30000 }, // 300 DA
    { qty: 12, packs: 2, rem: 0, totalCents: 50000 }, // 500 DA
    { qty: 13, packs: 2, rem: 1, totalCents: 55000 }, // 550 DA
    { qty: 18, packs: 3, rem: 0, totalCents: 75000 }, // 750 DA
  ];

  for (const c of cases) {
    const p = calculateTieredLinePricing(product, c.qty);
    assert.equal(p.qty, c.qty);
    assert.equal(p.packsCount, c.packs);
    assert.equal(p.remainderUnits, c.rem);
    assert.equal(p.lineTotalCents, c.totalCents);
  }

  // Verify end-to-end backend createSale matches exact tiered pricing & unit stock deduction
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-tiered-test-'));
  const dbPath = path.join(tmpDir, 'tiered.db');
  const db = createDatabase(dbPath);
  t.after(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Tiered',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const created = svc.createProduct(db, admin, {
    name_fr: 'Boisson 6x',
    name_ar: 'مشروب 6 وحدات',
    unit_barcode: '6130991',
    purchase_price_cents: 3000,
    unit_selling_price_cents: 5000,
    has_pack: true,
    pack_barcode: '6130996',
    pack_selling_price_cents: 25000,
    units_per_pack: 6,
    initial_stock_qty: 30,
  });
  svc.openCashSession(db, admin, { opening_cash_cents: 0 });

  // Sell 13 units -> 2 packs (2*250) + 1 unit (50) = 550 DA, stock becomes 30 - 13 = 17
  const sale = svc.createSale(db, admin, {
    items: [{ product_id: created.id, qty: 13, is_pack: false }],
    amount_received_cents: 60000,
  }) as unknown as {
    total_cents: number;
    change_cents: number;
    items: Array<{ qty: number; base_units_deducted: number; line_total_cents: number }>;
  };

  assert.equal(sale.total_cents, 55000);
  assert.equal(sale.change_cents, 5000);
  assert.equal(sale.items[0].qty, 13);
  assert.equal(sale.items[0].base_units_deducted, 13);
  assert.equal(sale.items[0].line_total_cents, 55000);

  const after = db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(created.id) as {
    stock_qty: number;
  };
  assert.equal(after.stock_qty, 17);
});

test('OmniPOS Redis Cache accelerates queries and automatically updates/invalidates on product, price, stock, sale, and CSV mutations', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-redis-test-'));
  const dbPath = path.join(tmpDir, 'redis-test.db');
  const backupDir = path.join(tmpDir, 'backups');

  // Redis-compatible store simulating live Redis EX/GET/SET/DEL/INCR commands
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  let simulateOutage = false;
  const redisClient = {
    status: 'ready',
    async get(key: string): Promise<string | null> {
      if (simulateOutage) throw new Error('ECONNREFUSED');
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key: string, value: string, _mode?: 'EX', ttlSeconds?: number): Promise<'OK'> {
      if (simulateOutage) throw new Error('ECONNREFUSED');
      store.set(key, {
        value,
        expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
      });
      return 'OK';
    },
    async del(...keys: string[]): Promise<number> {
      if (simulateOutage) throw new Error('ECONNREFUSED');
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    },
    async incr(key: string): Promise<number> {
      if (simulateOutage) throw new Error('ECONNREFUSED');
      const cur = store.get(key)?.value;
      const next = (cur ? Number.parseInt(cur, 10) : 0) + 1;
      store.set(key, { value: String(next), expiresAt: null });
      return next;
    },
  };

  const cache = new PosCache({ redisClient, keyPrefix: 'testpos' });
  const ctx = { db: createDatabase(dbPath), dbPath, backupDir, cache };
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter(ctx));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    try {
      ctx.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T>(endpoint: string, init?: RequestInit & { token?: string }): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (init?.token) headers.Authorization = `Bearer ${init.token}`;
    const res = await fetch(`${baseUrl}${endpoint}`, { ...init, headers });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  // Bootstrap admin & get token
  const boot = await api<{ token: string }>('/setup/bootstrap', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      full_name: 'Admin Redis',
      password: 'StrongPassword123',
      seed_catalog: false,
    }),
  });
  assert.equal(boot.status, 201);
  const token = boot.data.token;

  const cachedActiveProducts = await api<Array<{ id: number }>>('/products?active=true', { token });
  assert.equal(cachedActiveProducts.status, 200);
  assert.equal(cachedActiveProducts.data.length, 0);

  // Create product via API (write-through warms barcode cache)
  const created = await api<{ id: number; unit_selling_price_cents: number; stock_qty: number }>('/products', {
    method: 'POST',
    token,
    body: JSON.stringify({
      name_fr: 'Huile 1L',
      name_ar: 'زيت 1 لتر',
      unit_barcode: '6130555001',
      purchase_price_cents: 10000,
      unit_selling_price_cents: 13000,
      initial_stock_qty: 20,
    }),
  });
  assert.equal(created.status, 201);
  const productId = created.data.id;

  const activeProductsAfterCreate = await api<
    Array<{ id: number; name_fr: string; unit_barcode: string; category_name_fr: string | null }>
  >('/products?active=true', { token });
  assert.equal(activeProductsAfterCreate.status, 200);
  assert.equal(activeProductsAfterCreate.data.length, 1);
  assert.equal(activeProductsAfterCreate.data[0].id, productId);
  assert.equal(activeProductsAfterCreate.data[0].name_fr, 'Huile 1L');
  assert.equal(activeProductsAfterCreate.data[0].unit_barcode, '6130555001');

  // Barcode scan should immediately HIT Redis from write-through warming
  const hitsBeforeBarcode = cache.getStats().hits;
  const scan1 = await api<{ product: { unit_selling_price_cents: number; stock_qty: number } }>(
    '/products/barcode/6130555001',
    { token }
  );
  assert.equal(scan1.status, 200);
  assert.equal(scan1.data.product.unit_selling_price_cents, 13000);
  assert.equal(cache.getStats().hits, hitsBeforeBarcode + 1);

  // Products list: 1st call misses & populates Redis, 2nd call hits Redis
  const missesBeforeList = cache.getStats().misses;
  const list1 = await api<Array<{ id: number; unit_selling_price_cents: number; stock_qty: number }>>('/products', {
    token,
  });
  assert.equal(list1.status, 200);
  assert.equal(list1.data.length, 1);
  assert.equal(cache.getStats().misses, missesBeforeList + 1);

  const hitsBeforeList = cache.getStats().hits;
  const list2 = await api<Array<{ id: number; unit_selling_price_cents: number }>>('/products', { token });
  assert.equal(list2.status, 200);
  assert.equal(cache.getStats().hits, hitsBeforeList + 1);

  // Update product price -> must immediately invalidate list cache & write-through update barcode cache
  const updatedPrice = await api<{ unit_selling_price_cents: number }>(`/products/${productId}`, {
    method: 'PUT',
    token,
    body: JSON.stringify({ unit_selling_price_cents: 19500 }),
  });
  assert.equal(updatedPrice.status, 200);
  assert.equal(updatedPrice.data.unit_selling_price_cents, 19500);

  const scanAfterPrice = await api<{ product: { unit_selling_price_cents: number } }>(
    '/products/barcode/6130555001',
    { token }
  );
  assert.equal(scanAfterPrice.data.product.unit_selling_price_cents, 19500);

  const listAfterPrice = await api<Array<{ unit_selling_price_cents: number }>>('/products', { token });
  assert.equal(listAfterPrice.data[0].unit_selling_price_cents, 19500);

  // Adjust stock -> must invalidate/update cached stock everywhere
  const adjusted = await api<{ new_stock: number }>('/inventory/adjust', {
    method: 'POST',
    token,
    body: JSON.stringify({ product_id: productId, movement_type: 'addition', quantity: 10, notes: 'Restock' }),
  });
  assert.equal(adjusted.status, 201);
  assert.equal(adjusted.data.new_stock, 30);

  const scanAfterAdjust = await api<{ product: { stock_qty: number } }>('/products/barcode/6130555001', { token });
  assert.equal(scanAfterAdjust.data.product.stock_qty, 30);

  const listAfterAdjust = await api<Array<{ stock_qty: number }>>('/products', { token });
  assert.equal(listAfterAdjust.data[0].stock_qty, 30);

  // Prime dashboard & reports cache, then open cash session & make a sale
  const dash1 = await api<{ kpis: { total_sales_cents: number } }>('/dashboard', { token });
  assert.equal(dash1.data.kpis.total_sales_cents, 0);
  const hitsBeforeDash = cache.getStats().hits;
  await api('/dashboard', { token });
  assert.equal(cache.getStats().hits, hitsBeforeDash + 1);

  await api('/cash-sessions/open', {
    method: 'POST',
    token,
    body: JSON.stringify({ opening_cash_cents: 0 }),
  });

  const sale = await api<{ total_cents: number }>('/sales', {
    method: 'POST',
    token,
    body: JSON.stringify({
      items: [{ product_id: productId, qty: 4, is_pack: false }],
      amount_received_cents: 100000,
    }),
  });
  assert.equal(sale.status, 201);
  assert.equal(sale.data.total_cents, 78000); // 4 * 195 DA = 780 DA

  // Stock, cash session, and dashboard must immediately reflect the sale (no stale data!)
  const scanAfterSale = await api<{ product: { stock_qty: number } }>('/products/barcode/6130555001', { token });
  assert.equal(scanAfterSale.data.product.stock_qty, 26);

  const dashAfterSale = await api<{ kpis: { total_sales_cents: number } }>('/dashboard', { token });
  assert.equal(dashAfterSale.data.kpis.total_sales_cents, 78000);

  const cashAfterSale = await api<{ session: { expected_cash_cents: number } }>('/cash-sessions/active', { token });
  assert.equal(cashAfterSale.data.session.expected_cash_cents, 78000);

  // CSV import invalidates bulk catalog & barcode caches
  const csvRes = await api<{ created: number }>('/products/import-csv', {
    method: 'POST',
    token,
    body: JSON.stringify({
      csvText: 'codeart,designation,barcode,purchase_price,sale_price,stock_quantity\n1,NEW CSV ITEM,6130999888,40,65,12\n',
      duplicateStrategy: 'update',
    }),
  });
  assert.equal(csvRes.status, 201);
  assert.equal(csvRes.data.created, 1);

  const scanCsv = await api<{ product: { name_fr: string; unit_selling_price_cents: number } }>(
    '/products/barcode/6130999888',
    { token }
  );
  assert.equal(scanCsv.status, 200);
  assert.equal(scanCsv.data.product.name_fr, 'NEW CSV ITEM');
  assert.equal(scanCsv.data.product.unit_selling_price_cents, 6500);

  // Resilience: if Redis throws ECONNREFUSED, POS continues operating seamlessly via fallback
  simulateOutage = true;
  const fallbackList = await api<Array<{ id: number }>>('/products', { token });
  assert.equal(fallbackList.status, 200);
  assert.equal(fallbackList.data.length, 2);

  const fallbackSale = await api<{ total_cents: number }>('/sales', {
    method: 'POST',
    token,
    body: JSON.stringify({
      items: [{ product_id: productId, qty: 1, is_pack: false }],
      amount_received_cents: 20000,
    }),
  });
  assert.equal(fallbackSale.status, 201);

  const fallbackScan = await api<{ product: { stock_qty: number } }>('/products/barcode/6130555001', { token });
  assert.equal(fallbackScan.status, 200);
  assert.equal(fallbackScan.data.product.stock_qty, 25);
});

test('OmniPOS price inputs enforce whole-number dinars without decimals or commas', async () => {
  const { centsToInput, inputToCents, sanitizeIntegerInput } = await import('../src/utils/format.ts');
  assert.equal(centsToInput(15000), '150');
  assert.equal(centsToInput(0), '0');
  assert.equal(centsToInput(null), '');
  assert.equal(inputToCents('250'), 25000);
  assert.equal(inputToCents('250.75'), 25100);
  assert.equal(inputToCents('250,4'), 25000);
  assert.equal(sanitizeIntegerInput('1250'), '1250');
  assert.equal(sanitizeIntegerInput('125.75'), '126');
  assert.equal(sanitizeIntegerInput('125,40'), '125');
  assert.equal(sanitizeIntegerInput('-500', true), '-500');
  assert.equal(sanitizeIntegerInput('-500', false), '500');
});

test('OmniPOS Numeric Keypad helpers support 0-9, decimal, Backspace, Clear, barcode mode, and typed sanitization', async () => {
  const { applyBarcodeKeypadKey, applyKeypadKey, sanitizeTypedNumericValue } = await import(
    '../src/utils/keypad.ts'
  );

  // Building decimal quantity via keypad presses
  let val = '0';
  val = applyKeypadKey(val, '1', { allowDecimal: true });
  assert.equal(val, '1'); // replaces leading 0
  val = applyKeypadKey(val, '2', { allowDecimal: true });
  assert.equal(val, '12');
  val = applyKeypadKey(val, '.', { allowDecimal: true });
  assert.equal(val, '12.');
  val = applyKeypadKey(val, '.', { allowDecimal: true }); // duplicate decimal ignored
  assert.equal(val, '12.');
  val = applyKeypadKey(val, '5', { allowDecimal: true });
  assert.equal(val, '12.5');
  val = applyKeypadKey(val, 'BACKSPACE', { allowDecimal: true });
  assert.equal(val, '12.');
  val = applyKeypadKey(val, 'CLEAR', { allowDecimal: true });
  assert.equal(val, '');
  val = applyKeypadKey(val, '.', { allowDecimal: true });
  assert.equal(val, '0.');

  // Integer-only price mode ignores decimal key
  assert.equal(applyKeypadKey('25', '.', { allowDecimal: false }), '25');
  assert.equal(applyKeypadKey('25', ',', { allowDecimal: false }), '25');
  assert.equal(applyKeypadKey('25', '0', { allowDecimal: false }), '250');

  // Barcode keypad mode preserves leading zeros and ignores decimal dot
  let code = '';
  code = applyBarcodeKeypadKey(code, '0');
  code = applyBarcodeKeypadKey(code, '0');
  code = applyBarcodeKeypadKey(code, '6');
  code = applyBarcodeKeypadKey(code, '1');
  code = applyBarcodeKeypadKey(code, '.');
  assert.equal(code, '0061');
  code = applyBarcodeKeypadKey(code, 'BACKSPACE');
  assert.equal(code, '006');
  code = applyBarcodeKeypadKey(code, 'CLEAR');
  assert.equal(code, '');

  // Typed keyboard input sanitization (comma normalized to dot, invalid chars stripped)
  assert.equal(sanitizeTypedNumericValue('1,25', { allowDecimal: true }), '1.25');
  assert.equal(sanitizeTypedNumericValue('1..5a', { allowDecimal: true }), '1.5');
  assert.equal(sanitizeTypedNumericValue('.75', { allowDecimal: true }), '0.75');
  assert.equal(sanitizeTypedNumericValue('150.75', { allowDecimal: false }), '151');
  assert.equal(sanitizeTypedNumericValue('-450', { allowDecimal: false, allowNegative: true }), '-450');
});

test('OmniPOS groups and sorts no-barcode products by category with uncategorized last', async () => {
  const { groupNoBarcodeProductsByCategory, groupProductsByCategory } = await import('../src/utils/posCart.ts');
  const makeProd = (
    id: number,
    nameFr: string,
    nameAr: string,
    catId: number | null,
    catFr: string | null,
    catAr: string | null,
    unitBarcode: string | null = null,
    packBarcode: string | null = null
  ) => ({
    id,
    name_fr: nameFr,
    name_ar: nameAr,
    category_id: catId,
    category_name_fr: catFr ?? undefined,
    category_name_ar: catAr ?? undefined,
    description: null,
    unit_barcode: unitBarcode,
    purchase_price_cents: 1000,
    unit_selling_price_cents: 1500,
    has_pack: 0,
    pack_barcode: packBarcode,
    pack_selling_price_cents: null,
    units_per_pack: 1,
    min_stock_qty: 1,
    stock_qty: 10,
    damaged_qty: 0,
    allow_decimal: 0,
    expiration_date: null,
    is_active: 1,
    created_at: '',
    updated_at: '',
  });

  const sample = [
    makeProd(1, 'Avec Code', 'بباركود', 1, 'Fruits', 'فواكه', '613001'),
    makeProd(2, 'Sac Plastique', 'كيس', null, null, null, null, null),
    makeProd(3, 'Tomate', 'طماطم', 2, 'Légumes', 'خضروات', null, null),
    makeProd(4, 'Banane', 'موز', 1, 'Fruits', 'فواكه', null, null),
    makeProd(5, 'Abricot', 'مشمش', 1, 'Fruits', 'فواكه', null, null),
    makeProd(6, 'Pack Seulement', 'حزمة', 1, 'Fruits', 'فواكه', null, '613099'),
  ];

  const groupsFr = groupNoBarcodeProductsByCategory(sample, 'fr', 'Sans catégorie');
  assert.equal(groupsFr.length, 3);
  assert.deepEqual(
    groupsFr.map((g) => g.categoryName),
    ['Fruits', 'Légumes', 'Sans catégorie']
  );
  assert.deepEqual(
    groupsFr[0].products.map((p) => p.name_fr),
    ['Abricot', 'Banane']
  );

  const allGroups = groupProductsByCategory(sample, 'fr', 'Sans catégorie');
  assert.equal(allGroups.reduce((count, group) => count + group.products.length, 0), sample.length);
  assert.deepEqual(
    allGroups[0].products.map((product) => product.name_fr),
    ['Abricot', 'Avec Code', 'Banane', 'Pack Seulement']
  );

  const groupsAr = groupNoBarcodeProductsByCategory(sample, 'ar', 'بدون فئة');
  assert.equal(groupsAr.length, 3);
  assert.equal(groupsAr[2].categoryName, 'بدون فئة');
  assert.deepEqual(
    groupsAr.slice(0, 2).map((g) => g.categoryName),
    ['خضروات', 'فواكه']
  );
});

test('OmniPOS Interactive Guided Tour enforces RBAC, bilingual Arabic/French parity, real DOM anchors, and local progress persistence', async () => {
  const {
    TOUR_DEFINITIONS,
    getFilteredTourSteps,
    getLocalizedStepCopy,
    isTourAvailableForPermissions,
  } = await import('../src/tours/tourDefinitions.ts');
  const {
    applyTourStepProgress,
    createEmptyUserTourProgress,
    getTourUserKey,
    markTourCompleted,
    markTourSkipped,
  } = await import('../src/utils/tourStorage.ts');

  // 1. All 6 required tours exist with full Arabic & French translations
  const expectedIds = ['welcome', 'pos', 'products', 'inventory', 'invoices', 'reports'];
  assert.deepEqual(
    TOUR_DEFINITIONS.map((d) => d.id),
    expectedIds
  );
  assert.ok(translations.ar.tour.next.length > 0);
  assert.ok(translations.fr.tour.next.length > 0);
  assert.ok(translations.ar.tour.previous.length > 0);
  assert.ok(translations.fr.tour.previous.length > 0);
  assert.ok(translations.ar.tour.skip.length > 0);
  assert.ok(translations.fr.tour.skip.length > 0);
  assert.ok(translations.ar.tour.finish.length > 0);
  assert.ok(translations.fr.tour.finish.length > 0);

  // 2. Verify every targetSelector in every step exists in src/ as a real data-tour attribute
  const srcFiles: string[] = [];
  const collectTsx = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collectTsx(full);
      else if (entry.name.endsWith('.tsx')) srcFiles.push(fs.readFileSync(full, 'utf8'));
    }
  };
  collectTsx(path.resolve(process.cwd(), 'src'));
  const combinedUiSource = srcFiles.join('\n');

  for (const tour of TOUR_DEFINITIONS) {
    assert.ok(tour.title.ar.trim().length > 0);
    assert.ok(tour.title.fr.trim().length > 0);
    for (const step of tour.steps) {
      assert.ok(step.title.ar.trim().length > 0);
      assert.ok(step.title.fr.trim().length > 0);
      assert.ok(step.description.ar.trim().length > 0);
      assert.ok(step.description.fr.trim().length > 0);
      const match = step.targetSelector.match(/\[data-tour="([^"]+)"\]/);
      assert.ok(match, `Invalid selector format: ${step.targetSelector}`);
      const attrName = match[1];
      const hasStaticOrDynamicAnchor =
        combinedUiSource.includes(`data-tour="${attrName}"`) ||
        (attrName.startsWith('nav-') && combinedUiSource.includes('data-tour={`nav-${item.key}`}'));
      assert.equal(hasStaticOrDynamicAnchor, true, `Missing UI element for ${step.targetSelector}`);
    }
  }

  // 3. RBAC filtering: Admin gets all 6 tours and management steps; Cashier only gets allowed tours & read-only product copy
  const adminHasPerm = (p: import('../src/types/omnipos.ts').PermissionKey) => hasPermission('admin', p);
  const cashierHasPerm = (p: import('../src/types/omnipos.ts').PermissionKey) => hasPermission('cashier', p);
  const invHasPerm = (p: import('../src/types/omnipos.ts').PermissionKey) =>
    hasPermission('inventory_manager', p);

  const adminTours = TOUR_DEFINITIONS.filter((t) => isTourAvailableForPermissions(t, adminHasPerm, 'admin')).map(
    (t) => t.id
  );
  assert.deepEqual(adminTours, ['welcome', 'pos', 'products', 'inventory', 'invoices', 'reports']);

  const cashierTours = TOUR_DEFINITIONS.filter((t) =>
    isTourAvailableForPermissions(t, cashierHasPerm, 'cashier')
  ).map((t) => t.id);
  assert.deepEqual(cashierTours, ['welcome', 'pos', 'products', 'invoices']);

  const invTours = TOUR_DEFINITIONS.filter((t) =>
    isTourAvailableForPermissions(t, invHasPerm, 'inventory_manager')
  ).map((t) => t.id);
  assert.deepEqual(invTours, ['welcome', 'products', 'inventory', 'reports']);

  const prodTour = TOUR_DEFINITIONS.find((t) => t.id === 'products')!;
  const adminProdStepIds = getFilteredTourSteps(prodTour, adminHasPerm, 'admin').map((s) => s.id);
  const cashierProdStepIds = getFilteredTourSteps(prodTour, cashierHasPerm, 'cashier').map((s) => s.id);
  assert.ok(adminProdStepIds.includes('products-manage'));
  assert.ok(!cashierProdStepIds.includes('products-manage'));

  const cashierTableStep = getFilteredTourSteps(prodTour, cashierHasPerm, 'cashier').find(
    (s) => s.id === 'products-table'
  )!;
  const cashierCopyAr = getLocalizedStepCopy(cashierTableStep, 'ar', 'cashier');
  assert.ok(cashierCopyAr.description.includes('دون حق') || cashierCopyAr.description.includes('بسرعة'));

  // 4. Progress persistence helpers (first login flag, skip, complete, per-user key)
  assert.equal(getTourUserKey({ id: 2, username: 'Cashier1' }), '2:cashier1');
  let prog = createEmptyUserTourProgress();
  assert.equal(prog.firstLoginCompleted, false);

  prog = applyTourStepProgress(prog, 'welcome', 2);
  assert.equal(prog.lastStepByTour.welcome, 2);

  prog = markTourSkipped(prog, 'welcome', 2);
  assert.equal(prog.firstLoginCompleted, true);
  assert.deepEqual(prog.dismissedTours, ['welcome']);

  prog = markTourCompleted(prog, 'welcome');
  assert.equal(prog.firstLoginCompleted, true);
  assert.deepEqual(prog.completedTours, ['welcome']);
  assert.deepEqual(prog.dismissedTours, []);
  assert.equal(prog.lastStepByTour.welcome, undefined);
});

test('OmniPOS supports default favorites flag on products', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-fav-'));
  const dbPath = path.join(tmpDir, 'fav.db');
  const db = createDatabase(dbPath);

  t.after(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  const regularProd = svc.createProduct(db, admin, {
    name_fr: 'Eau 1.5L',
    name_ar: 'ماء 1.5 لتر',
    purchase_price_cents: 2500,
    unit_selling_price_cents: 3500,
  });
  assert.equal(regularProd.is_favorite, 0);

  const favProd = svc.createProduct(db, admin, {
    name_fr: 'Café Moulu',
    name_ar: 'قهوة مطحونة',
    purchase_price_cents: 45000,
    unit_selling_price_cents: 55000,
    is_favorite: true,
  });
  assert.equal(favProd.is_favorite, 1);

  const updatedRegular = svc.updateProduct(
    db,
    admin,
    regularProd.id,
    { is_favorite: true },
    true
  );
  assert.equal(updatedRegular.is_favorite, 1);

  const removedFav = svc.updateProduct(
    db,
    admin,
    favProd.id,
    { is_favorite: false },
    true
  );
  assert.equal(removedFav.is_favorite, 0);

  assert.ok(translations.ar.prod.favorites.length > 0);
  assert.ok(translations.fr.prod.favorites.length > 0);
  assert.ok(translations.ar.prod.addToFavorites.length > 0);
  assert.ok(translations.fr.prod.addToFavorites.length > 0);
});




