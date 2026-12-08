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

  t.after(async () => {
    try {
      await ctx.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Scenario 19 & 20: Bootstrap Admin, Password Hashing, RBAC & Bilingual completeness
  const admin = await svc.bootstrapAdmin(ctx.db, {
    username: 'admin',
    full_name: 'Admin Principal',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  assert.equal(admin.role, 'admin');

  const adminRow = (await ctx.db.get<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = ?',
    admin.id
  ))!;
  assert.notEqual(adminRow.password_hash, 'StrongPassword123');
  assert.equal(verifyPassword('StrongPassword123', adminRow.password_hash), true);

  const cashier = await svc.createUser(ctx.db, admin, {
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
  const cat = (await svc.createCategory(ctx.db, admin, { name_fr: 'Laiterie', name_ar: 'ألبان' })) as {
    id: number;
  };

  const milk = await svc.createProduct(ctx.db, admin, {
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

  const apples = await svc.createProduct(ctx.db, admin, {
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

  const bread = await svc.createProduct(ctx.db, admin, {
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
  await assert.rejects(async () => {
    await svc.createProduct(ctx.db, admin, {
      name_fr: 'Duplicate Test',
      name_ar: 'مكرر',
      unit_barcode: '6130012', // collides with milk pack barcode
      purchase_price_cents: 1000,
      unit_selling_price_cents: 2000,
    });
  }, /already assigned/);

  // Cashier cannot modify prices
  await assert.rejects(async () => {
    await svc.updateProduct(
      ctx.db,
      cashier,
      milk.id,
      { unit_selling_price_cents: 5000 },
      hasPermission(cashier.role, 'products.edit_price')
    );
  }, /permission/i);

  // Scenario 13: Open Cash Session (10,000 DA opening + 2,000 DA float = 12,000 DA)
  const session = await svc.openCashSession(ctx.db, cashier, {
    opening_cash_cents: 1000000,
    opening_float_cents: 200000,
    notes: 'Morning shift',
  });
  assert.equal(session.expected_cash_cents, 1200000);

  // Scenario 3, 4, 5, 6: Barcode scan sale, No-barcode sale, Pack sale (2 packs = 24 units), Decimal sale (1.5 kg)
  const barcodeMatch = await svc.findProductByBarcode(ctx.db, '6130012');
  assert.equal(barcodeMatch?.matchedAs, 'pack');

  const sale = (await svc.createSale(ctx.db, cashier, {
    items: [
      { product_id: milk.id, qty: 2, is_pack: true, barcode_scanned: '6130012' }, // 2 * 1500 = 3000 DA, deducts 24 units
      { product_id: milk.id, qty: 1, is_pack: false, barcode_scanned: '6130001' }, // 130 DA, deducts 1 unit
      { product_id: apples.id, qty: 1.5, is_pack: false }, // 1.5 * 300 = 450 DA, deducts 1.5 kg
      { product_id: bread.id, qty: 2, is_pack: false }, // 2 * 15 = 30 DA, deducts 2 units
    ],
    amount_received_cents: 400000, // 4000 DA
  })) as unknown as { total_cents: number; change_cents: number };

  assert.equal(sale.total_cents, 361000); // 3610.00 DA
  assert.equal(sale.change_cents, 39000); // 390.00 DA

  const milkAfterSale = (await ctx.db.get<{ stock_qty: number }>(
    'SELECT stock_qty FROM products WHERE id = ?',
    milk.id
  ))!;
  assert.equal(milkAfterSale.stock_qty, 5); // 30 - 24 - 1 = 5

  // Scenario 7: Prevent sales exceeding available stock
  await assert.rejects(async () => {
    await svc.createSale(ctx.db, cashier, {
      items: [{ product_id: milk.id, qty: 1, is_pack: true }], // needs 12, only 5 left
      amount_received_cents: 200000,
    });
  }, /Insufficient stock/);

  // Scenario 8 & 9: Register Purchase & Partial Supplier Payment
  const supplier = (await svc.createSupplier(ctx.db, admin, {
    name: 'Grossiste Centre',
    opening_balance_cents: 0,
  })) as { id: number };

  const purchase = (await svc.createPurchaseInvoice(ctx.db, admin, {
    supplier_id: supplier.id,
    supplier_ref: 'BL-2026-001',
    paid_cents: 50000, // Paid 500 DA out of 1000 DA
    pay_from_cash_register: true,
    items: [{ product_id: milk.id, qty: 10, unit_cost_cents: 10000 }],
  })) as unknown as { total_cents: number; remaining_cents: number; status: string };

  assert.equal(purchase.total_cents, 100000);
  assert.equal(purchase.remaining_cents, 50000);
  assert.equal(purchase.status, 'partial');

  const supAfterPur = (await ctx.db.get<{ current_balance_cents: number }>(
    'SELECT current_balance_cents FROM suppliers WHERE id = ?',
    supplier.id
  ))!;
  assert.equal(supAfterPur.current_balance_cents, 50000);

  // Scenario 10 & 11: Sellable Return + Damaged Return
  const ret = (await svc.createReturn(ctx.db, cashier, {
    items: [
      { product_id: milk.id, qty: 1, condition: 'sellable' }, // +130 DA refund, +1 sellable stock
      { product_id: bread.id, qty: 2, condition: 'damaged' }, // +30 DA refund, +2 damaged_qty, 0 sellable stock change
    ],
  })) as unknown as { total_cents: number };
  assert.equal(ret.total_cents, 16000); // 160 DA

  const milkAfterRet = (await ctx.db.get<{ stock_qty: number }>(
    'SELECT stock_qty FROM products WHERE id = ?',
    milk.id
  ))!;
  assert.equal(milkAfterRet.stock_qty, 16); // 5 + 10 (purchase) + 1 (sellable return) = 16

  const breadAfterRet = (await ctx.db.get<{ stock_qty: number; damaged_qty: number }>(
    'SELECT stock_qty, damaged_qty FROM products WHERE id = ?',
    bread.id
  ))!;
  assert.equal(breadAfterRet.stock_qty, 18); // 20 - 2 sale, NOT increased by damaged return
  assert.equal(breadAfterRet.damaged_qty, 2);

  // Scenario 12: Register General Expense (300 DA)
  await svc.createExpense(ctx.db, admin, {
    category: 'electricity',
    amount_cents: 30000,
    description: 'Sonelgaz',
    deduct_from_cash_register: true,
  });

  // Scenario 14 & 15: Verify Exact Cash Formula & Close Cash Session with discrepancy
  // Opening (10000) + Float (2000) + Sales (3610) - Returns (160) - Expenses (300) - SupplierPayments (500) = 14650 DA = 1465000 cents
  const active = await svc.getActiveCashSession(ctx.db);
  assert.ok(active);
  assert.equal(active.expected_cash_cents, 1465000);

  await assert.rejects(
    () =>
      svc.closeCashSession(ctx.db, cashier, active.id, {
        actual_cash_cents: 1460000,
      }),
    /administrator/i
  );

  const closed = await svc.closeCashSession(ctx.db, admin, active.id, {
    actual_cash_cents: 1460000, // 50 DA shortage
  });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.difference_cents, -5000);

  // Scenario 16 & 17: Verify Dashboard Profit, Paid Purchases, Expenses & Reports Consistency
  const dash = await svc.getDashboardMetrics(ctx.db);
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

  const rep = await svc.getReports(ctx.db, {});
  assert.equal(rep.summary.paid_purchase_cost_cents, 50000);
  assert.equal(rep.expensesReport.length, 1);
  assert.equal(rep.expensesByCategory.length, 1);

  // Paying remaining 500 DA debt directly to supplier adds to paid_purchase_cost_cents
  await svc.recordSupplierPayment(ctx.db, admin, {
    supplier_id: supplier.id,
    amount_cents: 50000,
    pay_from_cash_register: false,
    notes: 'Règlement solde fournisseur',
  });
  const supAfterDebtPay = (await ctx.db.get<{ current_balance_cents: number }>(
    'SELECT current_balance_cents FROM suppliers WHERE id = ?',
    supplier.id
  ))!;
  assert.equal(supAfterDebtPay.current_balance_cents, 0);

  // Paying an additional 250 DA via Expenses -> supplier_payment also adds to paid_purchase_cost_cents (not expenses)
  await svc.createExpense(ctx.db, admin, {
    category: 'supplier_payment',
    supplier_id: supplier.id,
    amount_cents: 25000,
    description: 'Avance fournisseur',
    deduct_from_cash_register: false,
  });

  const dashAfterSupPay = await svc.getDashboardMetrics(ctx.db);
  assert.equal(dashAfterSupPay.kpis.paid_purchase_cost_cents, 125000); // 500 + 500 + 250 = 1250 DA
  assert.equal(dashAfterSupPay.kpis.total_expenses_cents, 30000); // unchanged at 300 DA
  const repAfterSupPay = await svc.getReports(ctx.db, {});
  assert.equal(repAfterSupPay.summary.paid_purchase_cost_cents, 125000);
  assert.equal(repAfterSupPay.supplierPaymentsReport.length, 3);

  // Scenario 18: Database Backup & Restore Verification
  const backup = (await svc.createDatabaseBackup(ctx.db, backupDir, admin, 'test')) as {
    filename: string;
    file_path: string;
  };
  assert.ok(fs.existsSync(backup.file_path));

  // Add a product after backup, then restore and confirm DB reverts cleanly
  await svc.createProduct(ctx.db, admin, {
    name_fr: 'Temp Product',
    name_ar: 'مؤقت',
    purchase_price_cents: 1000,
    unit_selling_price_cents: 2000,
  });
  assert.equal((await svc.listProducts(ctx.db)).length, 4);

  await svc.restoreDatabaseFromBackup(ctx, backupDir, backup.filename, admin);
  const rawAfterRestore = ctx.db.getRawSqliteDb();
  assert.ok(rawAfterRestore);
  assert.equal(verifyDatabaseIntegrity(rawAfterRestore), true);
  assert.equal((await svc.listProducts(ctx.db)).length, 3);
});

test('OmniPOS CSV product import handles BOM, multiline quotes, duplicates, RBAC, and full real catalog CSV', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-csv-test-'));
  const dbPath = path.join(tmpDir, 'csv-test.db');
  const db = createDatabase(dbPath);

  t.after(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin CSV',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(db, admin, {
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
  await assert.rejects(async () => {
    await svc.importProductsFromCsv(
      db,
      cashier,
      { csvText: sampleCsv, duplicateStrategy: 'update', updatePricesExisting: true },
      false
    );
  }, /permission/i);

  const res = await svc.importProductsFromCsv(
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

  const danette = (await svc.findProductByBarcode(db, '6130646000745'))?.product;
  assert.ok(danette);
  assert.equal(danette.name_fr, 'DANETTE DUPLICATE BARCODE');
  assert.equal(danette.purchase_price_cents, 3200);
  assert.equal(danette.unit_selling_price_cents, 3800);
  assert.equal(danette.stock_qty, 4);

  const apples = (await svc.findProductByBarcode(db, '2500019'))?.product;
  assert.ok(apples);
  assert.equal(apples.allow_decimal, 1);
  assert.equal(apples.stock_qty, 2.75);

  const ketchup = (await svc.findProductByBarcode(db, '613000999'))?.product;
  assert.ok(ketchup);
  assert.equal(ketchup.name_fr, 'KETCHUP "LESIEUR"');
  assert.equal(ketchup.stock_qty, 0); // clamped from -5

  // Skip strategy preserves existing values on matching barcodes
  const skipRes = await svc.importProductsFromCsv(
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
  assert.equal((await svc.findProductByBarcode(db, '6130646000745'))?.product.unit_selling_price_cents, 3800);

  // Validate full 16,330-line real attached CSV file imports cleanly
  const realCsvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/products-gestium_sup_vip_market-20261201-120204_97e7257c.csv'
  );
  if (fs.existsSync(realCsvPath)) {
    const realCsvDbPath = path.join(tmpDir, 'real-csv.db');
    const realDb = createDatabase(realCsvDbPath);
    try {
      const realAdmin = await svc.bootstrapAdmin(realDb, {
        username: 'admin',
        full_name: 'Admin Real CSV',
        password: 'StrongPassword123',
        seed_catalog: false,
      });
      const csvText = fs.readFileSync(realCsvPath, 'utf8');
      const realRes = await svc.importProductsFromCsv(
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

      const firstItem = (await svc.findProductByBarcode(realDb, '6130646000745'))?.product;
      assert.ok(firstItem);
      assert.equal(firstItem.name_fr, 'DANETTE DANONE CHOCOLAT');
      assert.equal(firstItem.purchase_price_cents, 3150);
      assert.equal(firstItem.unit_selling_price_cents, 3500);
      assert.equal(firstItem.stock_qty, 1);

      const olives = (await svc.findProductByBarcode(realDb, '2500019'))?.product;
      assert.ok(olives);
      assert.equal(olives.name_ar, 'زيتون أسود');
    } finally {
      await realDb.close();
    }
  }
});

test('OmniPOS POS cart keeps quantity in units and applies tiered pack pricing automatically', async (t) => {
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
  t.after(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Tiered',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const created = await svc.createProduct(db, admin, {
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
  await svc.openCashSession(db, admin, { opening_cash_cents: 0 });

  // Sell 13 units -> 2 packs (2*250) + 1 unit (50) = 550 DA, stock becomes 30 - 13 = 17
  const sale = (await svc.createSale(db, admin, {
    items: [{ product_id: created.id, qty: 13, is_pack: false }],
    amount_received_cents: 60000,
  })) as unknown as {
    total_cents: number;
    change_cents: number;
    items: Array<{ qty: number; base_units_deducted: number; line_total_cents: number }>;
  };

  assert.equal(sale.total_cents, 55000);
  assert.equal(sale.change_cents, 5000);
  assert.equal(sale.items[0].qty, 13);
  assert.equal(sale.items[0].base_units_deducted, 13);
  assert.equal(sale.items[0].line_total_cents, 55000);

  const after = (await db.get<{ stock_qty: number }>('SELECT stock_qty FROM products WHERE id = ?', created.id))!;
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
      await ctx.db.close();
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

test('OmniPOS price inputs support decimals and commas with exact cent precision', async () => {
  const { centsToInput, inputToCents, sanitizeIntegerInput } = await import('../src/utils/format.ts');
  assert.equal(centsToInput(15000), '150');
  assert.equal(centsToInput(3150), '31.5');
  assert.equal(centsToInput(1234), '12.34');
  assert.equal(centsToInput(0), '0');
  assert.equal(centsToInput(null), '');
  assert.equal(inputToCents('250'), 25000);
  assert.equal(inputToCents('250.75'), 25075);
  assert.equal(inputToCents('250,4'), 25040);
  assert.equal(inputToCents('31,50'), 3150);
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

test('OmniPOS supports default favorites flag on products', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-fav-'));
  const dbPath = path.join(tmpDir, 'fav.db');
  const db = createDatabase(dbPath);

  t.after(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  const regularProd = await svc.createProduct(db, admin, {
    name_fr: 'Eau 1.5L',
    name_ar: 'ماء 1.5 لتر',
    purchase_price_cents: 2500,
    unit_selling_price_cents: 3500,
  });
  assert.equal(regularProd.is_favorite, 0);

  const favProd = await svc.createProduct(db, admin, {
    name_fr: 'Café Moulu',
    name_ar: 'قهوة مطحونة',
    purchase_price_cents: 45000,
    unit_selling_price_cents: 55000,
    is_favorite: true,
  });
  assert.equal(favProd.is_favorite, 1);

  const updatedRegular = await svc.updateProduct(
    db,
    admin,
    regularProd.id,
    { is_favorite: true },
    true
  );
  assert.equal(updatedRegular.is_favorite, 1);

  const removedFav = await svc.updateProduct(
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

test('OmniPOS supports multiple additional barcodes per product', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-extra-barcodes-'));
  const dbPath = path.join(tmpDir, 'barcodes.db');
  const db = createDatabase(dbPath);

  t.after(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  const item = await svc.createProduct(db, admin, {
    name_fr: 'Huile 1L',
    name_ar: 'زيت 1 لتر',
    unit_barcode: '6131001',
    extra_barcodes: ['6131002', '6131003', '6131002'],
    purchase_price_cents: 12000,
    unit_selling_price_cents: 15000,
  });

  assert.deepEqual(item.extra_barcodes, ['6131002', '6131003']);

  assert.equal((await svc.findProductByBarcode(db, '6131001'))?.product.id, item.id);
  assert.equal((await svc.findProductByBarcode(db, '6131002'))?.product.id, item.id);
  assert.equal((await svc.findProductByBarcode(db, '6131003'))?.matchedAs, 'unit');

  // Cannot assign an extra barcode already used by another product
  await assert.rejects(async () => {
    await svc.createProduct(db, admin, {
      name_fr: 'Autre Produit',
      name_ar: 'منتج آخر',
      unit_barcode: '6131002',
      purchase_price_cents: 1000,
      unit_selling_price_cents: 2000,
    });
  }, /already assigned/);

  await assert.rejects(async () => {
    await svc.createProduct(db, admin, {
      name_fr: 'Autre Produit 2',
      name_ar: 'منتج آخر 2',
      unit_barcode: '6139999',
      extra_barcodes: ['6131003'],
      purchase_price_cents: 1000,
      unit_selling_price_cents: 2000,
    });
  }, /already assigned/);

  // Updating extra barcodes removes old ones and adds new ones
  const updated = await svc.updateProduct(
    db,
    admin,
    item.id,
    { extra_barcodes: ['6131004'] },
    true
  );
  assert.deepEqual(updated.extra_barcodes, ['6131004']);
  assert.equal(await svc.findProductByBarcode(db, '6131002'), null);
  assert.equal((await svc.findProductByBarcode(db, '6131004'))?.product.id, item.id);

  assert.ok(translations.ar.prod.additionalBarcodes.length > 0);
  assert.ok(translations.fr.prod.additionalBarcodes.length > 0);
});

test('OmniPOS POS waiting queue holds, resumes, and auto-swaps active invoices without losing items', async () => {
  const {
    holdCartToQueue,
    resumeHeldInvoice,
    summarizeHeldInvoice,
    updateHeldInvoiceLabel,
    removeHeldInvoice,
  } = await import('../src/utils/posQueue.ts');

  const prodA = {
    id: 101,
    name_fr: 'Produit A',
    name_ar: 'منتج أ',
    category_id: null,
    description: null,
    unit_barcode: '111',
    purchase_price_cents: 5000,
    unit_selling_price_cents: 8000,
    has_pack: 0,
    pack_barcode: null,
    pack_selling_price_cents: null,
    units_per_pack: 1,
    min_stock_qty: 1,
    stock_qty: 20,
    damaged_qty: 0,
    allow_decimal: 0,
    expiration_date: null,
    is_active: 1,
    created_at: '',
    updated_at: '',
  };

  const prodB = {
    ...prodA,
    id: 102,
    name_fr: 'Produit B',
    name_ar: 'منتج ب',
    unit_barcode: '222',
    unit_selling_price_cents: 12000,
  };

  const customerACart = [
    { key: '101', product: prodA, isPack: false, qty: 2, unitPriceCents: 8000, barcodeScanned: '111' },
  ];
  const customerBCart = [
    { key: '102', product: prodB, isPack: false, qty: 1, unitPriceCents: 12000, barcodeScanned: '222' },
  ];

  // Hold Customer A's invoice
  const hold1 = holdCartToQueue([], customerACart, 'Client 1');
  assert.equal(hold1.queue.length, 1);
  assert.equal(hold1.held.ticketNumber, 1);
  assert.equal(summarizeHeldInvoice(hold1.held).totalCents, 16000);

  // Update label
  const relabeled = updateHeldInvoiceLabel(hold1.queue, hold1.held.id, 'Ahmed');
  assert.equal(relabeled[0].label, 'Ahmed');

  // Resume Customer A while Customer B already has an item in active cart -> Customer B is auto-held!
  const resumed = resumeHeldInvoice(relabeled, hold1.held.id, customerBCart, [
    { ...prodA, stock_qty: 18 },
    prodB,
  ]);
  assert.equal(resumed.cart.length, 1);
  assert.equal(resumed.cart[0].product.id, 101);
  assert.equal(resumed.cart[0].qty, 2);
  assert.equal(resumed.cart[0].product.stock_qty, 18);
  assert.ok(resumed.autoHeld);
  assert.equal(resumed.queue.length, 1);
  assert.equal(resumed.queue[0].items[0].product.id, 102);

  // Remove remaining held invoice
  const cleared = removeHeldInvoice(resumed.queue, resumed.queue[0].id);
  assert.equal(cleared.length, 0);

  assert.ok(translations.ar.pos.waitingQueue.length > 0);
  assert.ok(translations.fr.pos.waitingQueue.length > 0);
});

test('OmniPOS deleteProduct deletes unused products cleanly and protects invoice-linked products', async (t) => {
  const { PosCache } = await import('../server/cache/posCache.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-delete-prod-test-'));
  const dbPath = path.join(tmpDir, 'delete-prod.db');
  const db = createDatabase(dbPath);
  const cache = new PosCache();
  t.after(async () => {
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Delete',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  // 1. Product with initial stock (creates stock_movements) and extra barcodes -> should delete cleanly
  const unusedProd = await svc.createProduct(db, admin, {
    name_fr: 'Produit Supprimable',
    name_ar: 'منتج قابل للحذف',
    unit_barcode: '613777001',
    extra_barcodes: ['613777002'],
    purchase_price_cents: 1000,
    unit_selling_price_cents: 1500,
    initial_stock_qty: 12,
  });

  // Warm cache before deletion
  await cache.getProducts(false, () => svc.listProducts(db, true));
  await cache.getProductByBarcode('613777001', () => svc.findProductByBarcode(db, '613777001'));

  const deletedRes = await svc.deleteProduct(db, admin, unusedProd.id);
  assert.deepEqual(deletedRes, { deleted: true, id: unusedProd.id });
  await cache.onProductDeleted();

  assert.equal(await svc.getProductById(db, unusedProd.id), undefined);
  assert.equal(await svc.findProductByBarcode(db, '613777001'), null);
  assert.equal(await svc.findProductByBarcode(db, '613777002'), null);
  const cachedList = await cache.getProducts(false, () => svc.listProducts(db, true));
  assert.equal(cachedList.some((p) => p.id === unusedProd.id), false);

  // Deleting again returns 404
  await assert.rejects(
    () => svc.deleteProduct(db, admin, unusedProd.id),
    (err: unknown) => err instanceof svc.AppError && err.status === 404
  );

  // 2. Product referenced by a sale can be deleted cleanly while preserving historical invoice snapshots & reports
  const soldProd = await svc.createProduct(db, admin, {
    name_fr: 'Produit Vendu',
    name_ar: 'منتج مباع',
    unit_barcode: '613888001',
    purchase_price_cents: 2000,
    unit_selling_price_cents: 3000,
    initial_stock_qty: 10,
  });
  await svc.openCashSession(db, admin, { opening_cash_cents: 10000 });
  const sale = (await svc.createSale(db, admin, {
    items: [{ product_id: soldProd.id, is_pack: false, qty: 1 }],
    amount_received_cents: 3000,
  })) as unknown as { id: number };

  const soldDeleteRes = await svc.deleteProduct(db, admin, soldProd.id);
  assert.deepEqual(soldDeleteRes, { deleted: true, id: soldProd.id });
  assert.equal(await svc.getProductById(db, soldProd.id), undefined);
  assert.equal(await svc.findProductByBarcode(db, '613888001'), null);

  const preservedSale = (await svc.getSaleById(db, Number(sale.id))) as unknown as {
    total_cents: number;
    items: Array<{ product_id: number | null; product_name_snapshot: string; line_total_cents: number }>;
  };
  assert.equal(preservedSale.total_cents, 3000);
  assert.equal(preservedSale.items.length, 1);
  assert.equal(preservedSale.items[0].product_id, null);
  assert.equal(preservedSale.items[0].product_name_snapshot, 'Produit Vendu');
  assert.equal(preservedSale.items[0].line_total_cents, 3000);

  const reportAfterDelete = await svc.getReports(db, {});
  assert.equal(
    reportAfterDelete.salesByProduct.some(
      (r) => r.name_fr === 'Produit Vendu' && Number(r.revenue_cents) === 3000
    ),
    true
  );

  assert.ok(translations.ar.prod.confirmDeleteProduct.length > 0);
  assert.ok(translations.fr.prod.confirmDeleteProduct.length > 0);
});

test('OmniPOS persists active POS cart across exits/restarts until cleared and reconciles product updates', async () => {
  const {
    getActiveCartStorageKey,
    loadActiveCart,
    saveActiveCart,
    reconcileCartWithProducts,
  } = await import('../src/utils/posCart.ts');

  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };

  try {
    const key = getActiveCartStorageKey(7);
    assert.equal(key, 'omnipos:pos-active-cart:7');
    assert.deepEqual(loadActiveCart(key), []);

    const prod1 = {
      id: 1,
      name_fr: 'Lait 1L',
      name_ar: 'حليب 1 لتر',
      category_id: null,
      description: null,
      unit_barcode: '613001',
      purchase_price_cents: 8000,
      unit_selling_price_cents: 10000,
      has_pack: 0,
      pack_barcode: null,
      pack_selling_price_cents: null,
      units_per_pack: 1,
      min_stock_qty: 1,
      stock_qty: 20,
      damaged_qty: 0,
      allow_decimal: 0,
      expiration_date: null,
      is_active: 1,
      created_at: '',
      updated_at: '',
    };
    const prod2 = {
      ...prod1,
      id: 2,
      name_fr: 'Sucre 1kg',
      name_ar: 'سكر 1 كغ',
      unit_barcode: '613002',
      unit_selling_price_cents: 11500,
    };

    const initialCart = [
      { key: '1', product: prod1, isPack: false, qty: 3, unitPriceCents: 10000, barcodeScanned: '613001' },
      { key: '2', product: prod2, isPack: false, qty: 1, unitPriceCents: 11500, barcodeScanned: '613002' },
    ];

    saveActiveCart(key, initialCart);
    const restored = loadActiveCart(key);
    assert.equal(restored.length, 2);
    assert.equal(restored[0].qty, 3);
    assert.equal(restored[1].product.id, 2);

    // Reconcile after returning to POS: prod1 has updated price/stock, prod2 was deleted/deactivated
    const updatedProd1 = { ...prod1, unit_selling_price_cents: 12000, stock_qty: 15 };
    const reconciled = reconcileCartWithProducts(restored, [updatedProd1]);
    assert.equal(reconciled.length, 1);
    assert.equal(reconciled[0].product.unit_selling_price_cents, 12000);
    assert.equal(reconciled[0].unitPriceCents, 12000);
    assert.equal(reconciled[0].product.stock_qty, 15);
    assert.equal(reconciled[0].qty, 3);

    // Explicitly clearing cart removes storage entry
    saveActiveCart(key, []);
    assert.equal(store.has(key), false);
    assert.deepEqual(loadActiveCart(key), []);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('OmniPOS listInventoryStock and listStockMovementsPage paginate, summarize, and filter efficiently', async (t) => {
  const { PosCache } = await import('../server/cache/posCache.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-inv-page-test-'));
  const dbPath = path.join(tmpDir, 'inv-page.db');
  const db = createDatabase(dbPath);
  const cache = new PosCache();
  t.after(async () => {
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Inv',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  const p1 = await svc.createProduct(db, admin, {
    name_fr: 'Cafe Arabica',
    name_ar: 'قهوة عربية',
    unit_barcode: '613111001',
    extra_barcodes: ['613111099'],
    purchase_price_cents: 10000,
    unit_selling_price_cents: 15000,
    min_stock_qty: 5,
    initial_stock_qty: 10,
  });
  await svc.createProduct(db, admin, {
    name_fr: 'The Vert',
    name_ar: 'شاي أخضر',
    unit_barcode: '613222001',
    purchase_price_cents: 5000,
    unit_selling_price_cents: 8000,
    min_stock_qty: 10,
    initial_stock_qty: 3, // low stock
  });
  await svc.createProduct(db, admin, {
    name_fr: 'Sucre Roux',
    name_ar: 'سكر بني',
    unit_barcode: '613333001',
    purchase_price_cents: 4000,
    unit_selling_price_cents: 6000,
    min_stock_qty: 5,
    initial_stock_qty: 0, // low stock
  });

  const page1 = await cache.getInventoryStock(
    { search: '', alertsOnly: false, page: 1, pageSize: 2 },
    () => svc.listInventoryStock(db, { page: 1, pageSize: 2 })
  );
  assert.equal(page1.total, 3);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.items.length, 2);
  // Summary valuation: (10*10000 + 3*5000 + 0) = 115000 cost, (10*15000 + 3*8000 + 0) = 174000 retail
  assert.equal(page1.summary.total_cost_valuation_cents, 115000);
  assert.equal(page1.summary.total_retail_valuation_cents, 174000);
  assert.equal(page1.summary.low_stock_count, 2);

  const alertsPage = await svc.listInventoryStock(db, { alertsOnly: true, page: 1, pageSize: 50 });
  assert.equal(alertsPage.total, 2);

  // Search by extra barcode finds p1
  const barcodeMatch = await svc.listInventoryStock(db, { search: '613111099', page: 1, pageSize: 50 });
  assert.equal(barcodeMatch.total, 1);
  assert.equal(barcodeMatch.items[0].id, p1.id);

  // Paginated stock movements
  await svc.adjustStock(db, admin, { product_id: p1.id, movement_type: 'addition', quantity: 5, notes: 'Restock' });
  const movesPage1 = await svc.listStockMovementsPage(db, { page: 1, pageSize: 2 });
  assert.equal(movesPage1.total, 3); // 2 initial movements (>0 qty) + 1 adjustment
  assert.equal(movesPage1.totalPages, 2);
  assert.equal(movesPage1.items.length, 2);

  const movesSearch = await svc.listStockMovementsPage(db, { search: 'Restock', page: 1, pageSize: 50 });
  assert.equal(movesSearch.total, 1);
});

test('OmniPOS POS focus guards prevent barcode auto-refocus and scanner hijack while editing quantity', async () => {
  const {
    resolveKeypadBaseValue,
    shouldAcceptGlobalScannerKey,
    shouldRefocusBarcodeAfterLookupError,
  } = await import('../src/utils/posFocus.ts');

  const qtyTarget = { type: 'qty' as const, key: '42' };
  const barcodeTarget = { type: 'barcode' as const };

  // Global hardware scanner buffer stays active on non-input elements when in barcode mode
  assert.equal(shouldAcceptGlobalScannerKey('BUTTON', barcodeTarget), true);
  assert.equal(shouldAcceptGlobalScannerKey('BODY', barcodeTarget), true);
  assert.equal(shouldAcceptGlobalScannerKey('INPUT', barcodeTarget), false);

  // While editing a quantity, global scanner buffer must NEVER hijack keyboard digits
  assert.equal(shouldAcceptGlobalScannerKey('BUTTON', qtyTarget), false);
  assert.equal(shouldAcceptGlobalScannerKey('BODY', qtyTarget), false);
  assert.equal(shouldAcceptGlobalScannerKey('INPUT', qtyTarget), false);

  // Async barcode lookup errors must NEVER steal focus back if user switched to qty or another input
  assert.equal(shouldRefocusBarcodeAfterLookupError(qtyTarget, 'INPUT', false), false);
  assert.equal(shouldRefocusBarcodeAfterLookupError(qtyTarget, 'BUTTON', false), false);
  assert.equal(shouldRefocusBarcodeAfterLookupError(barcodeTarget, 'INPUT', false), false);
  assert.equal(shouldRefocusBarcodeAfterLookupError(barcodeTarget, 'INPUT', true), true);
  assert.equal(shouldRefocusBarcodeAfterLookupError(barcodeTarget, 'BODY', false), true);

  // Calculatrice respects full text selection (replaces initial selected value cleanly)
  assert.equal(resolveKeypadBaseValue('1', 0, 1, true), '');
  assert.equal(resolveKeypadBaseValue('12', 2, 2, true), '12');
  assert.equal(resolveKeypadBaseValue('1', 0, 1, false), '1');
});

test('OmniPOS form defaults start empty, preserve edit values, validate required fields, and keep bilingual placeholders/validation keys', async () => {
  const {
    createEmptyProductForm,
    createEditProductForm,
    validateNumericInput,
    validateProductForm,
    validateRequiredText,
  } = await import('../src/utils/formValidation.ts');

  const emptyForm = createEmptyProductForm();
  assert.equal(emptyForm.name_fr, '');
  assert.equal(emptyForm.name_ar, '');
  assert.equal(emptyForm.purchase_price, '');
  assert.equal(emptyForm.unit_selling_price, '');
  assert.equal(emptyForm.pack_selling_price, '');
  assert.equal(emptyForm.units_per_pack, '');
  assert.equal(emptyForm.min_stock_qty, '');
  assert.equal(emptyForm.initial_stock_qty, '');
  assert.equal(emptyForm.category_id, '');

  // Validation rejects blank required fields clearly
  const missingNameErr = validateProductForm(emptyForm, { isEditing: false, canEditPrice: true }, translations.ar);
  assert.ok(missingNameErr && missingNameErr.includes(translations.ar.validation.requiredField));

  const missingPriceErr = validateProductForm(
    { ...emptyForm, name_fr: 'Lait 1L' },
    { isEditing: false, canEditPrice: true },
    translations.fr
  );
  assert.ok(missingPriceErr && missingPriceErr.includes(translations.fr.validation.requiredField));

  const missingMinStockErr = validateProductForm(
    { ...emptyForm, name_fr: 'Lait 1L', purchase_price: '80', unit_selling_price: '100' },
    { isEditing: false, canEditPrice: true },
    translations.ar
  );
  assert.ok(missingMinStockErr && missingMinStockErr.includes(translations.ar.validation.requiredField));

  // Valid minimal product passes (optional initial_stock_qty may remain blank)
  assert.equal(
    validateProductForm(
      { ...emptyForm, name_fr: 'Lait 1L', purchase_price: '80', unit_selling_price: '100', min_stock_qty: '0' },
      { isEditing: false, canEditPrice: true },
      translations.ar
    ),
    null
  );

  // Pack mode validates units_per_pack >= 2 and pack_selling_price
  const packErr = validateProductForm(
    {
      ...emptyForm,
      name_fr: 'Eau Pack',
      purchase_price: '20',
      unit_selling_price: '30',
      min_stock_qty: '5',
      has_pack: true,
      units_per_pack: '',
    },
    { isEditing: false, canEditPrice: true },
    translations.fr
  );
  assert.ok(packErr && packErr.includes(translations.fr.prod.unitsPerPack));

  // Editing an existing product preserves stored database values without clearing them
  const editForm = createEditProductForm({
    id: 7,
    name_fr: 'Huile 1L',
    name_ar: 'زيت 1 لتر',
    category_id: 2,
    category_name_fr: 'Epicerie',
    category_name_ar: 'بقالة',
    description: null,
    unit_barcode: '6130007',
    extra_barcodes: [],
    purchase_price_cents: 15000,
    unit_selling_price_cents: 18500,
    has_pack: 1,
    pack_barcode: '61300079',
    pack_selling_price_cents: 105000,
    units_per_pack: 6,
    stock_qty: 24,
    damaged_qty: 0,
    min_stock_qty: 0,
    allow_decimal: 0,
    expiration_date: null,
    is_active: 1,
    is_favorite: 0,
    created_at: '',
    updated_at: '',
  });
  assert.equal(editForm.name_fr, 'Huile 1L');
  assert.equal(editForm.purchase_price, '150');
  assert.equal(editForm.unit_selling_price, '185');
  assert.equal(editForm.pack_selling_price, '1050');
  assert.equal(editForm.units_per_pack, '6');
  assert.equal(editForm.min_stock_qty, '0');
  assert.equal(editForm.category_id, '2');

  // Text and numeric helper validation
  assert.ok(validateRequiredText('   ', translations.ar.fullName, translations.ar));
  assert.equal(validateRequiredText('Amine', translations.ar.fullName, translations.ar), null);
  assert.ok(validateNumericInput('', translations.ar.exp.amount, translations.ar, { required: true, strictPositive: true }));
  assert.ok(validateNumericInput('0', translations.ar.exp.amount, translations.ar, { required: true, strictPositive: true }));
  assert.equal(validateNumericInput('', translations.ar.sup.openingBalance, translations.ar, { required: false, min: 0 }), null);
  assert.equal(validateNumericInput('250.5', translations.ar.exp.amount, translations.ar, { required: true, strictPositive: true }), null);
  assert.equal(validateNumericInput('250,75', translations.ar.exp.amount, translations.ar, { required: true, strictPositive: true }), null);

  // Decimal prices in existing products are preserved without rounding when editing
  const decimalEditForm = createEditProductForm({
    id: 8,
    name_fr: 'Danette',
    name_ar: 'دانييت',
    category_id: 2,
    description: null,
    unit_barcode: '6130008',
    extra_barcodes: [],
    purchase_price_cents: 3150,
    unit_selling_price_cents: 3575,
    has_pack: 1,
    pack_barcode: null,
    pack_selling_price_cents: 21450,
    units_per_pack: 6,
    stock_qty: 10,
    damaged_qty: 0,
    min_stock_qty: 2,
    allow_decimal: 0,
    expiration_date: null,
    is_active: 1,
    is_favorite: 0,
    created_at: '',
    updated_at: '',
  });
  assert.equal(decimalEditForm.purchase_price, '31.5');
  assert.equal(decimalEditForm.unit_selling_price, '35.75');
  assert.equal(decimalEditForm.pack_selling_price, '214.5');
  assert.equal(
    validateProductForm(
      {
        ...decimalEditForm,
        purchase_price: '31,5',
        unit_selling_price: '35,75',
        pack_selling_price: '214,50',
      },
      { isEditing: true, canEditPrice: true },
      translations.ar
    ),
    null
  );

  // Bilingual placeholder & validation dictionary parity
  const placeholderKeysFr = Object.keys(translations.fr.placeholders).sort();
  const placeholderKeysAr = Object.keys(translations.ar.placeholders).sort();
  assert.deepEqual(placeholderKeysAr, placeholderKeysFr);
  for (const key of placeholderKeysFr) {
    assert.ok((translations.fr.placeholders as Record<string, string>)[key].trim().length > 0);
    assert.ok((translations.ar.placeholders as Record<string, string>)[key].trim().length > 0);
  }

  const validationKeysFr = Object.keys(translations.fr.validation).sort();
  const validationKeysAr = Object.keys(translations.ar.validation).sort();
  assert.deepEqual(validationKeysAr, validationKeysFr);
  for (const key of validationKeysFr) {
    assert.ok((translations.fr.validation as Record<string, string>)[key].trim().length > 0);
    assert.ok((translations.ar.validation as Record<string, string>)[key].trim().length > 0);
  }
});

test('OmniPOS admin-only data management: reset negative stock, reset all stock, delete all products preserving historical invoices', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-datamanagement-'));
  const dbPath = path.join(tmpDir, 'dm.db');
  const db = createDatabase(dbPath);
  t.after(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin DM',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const manager = await svc.createUser(db, admin, {
    username: 'mgr1',
    full_name: 'Manager One',
    password: 'ManagerPass123',
    role: 'manager',
  });
  await svc.updateSettings(db, admin, { allow_negative_stock: 'true' });

  const pPos = await svc.createProduct(db, admin, {
    name_fr: 'Produit Positif',
    name_ar: 'منتج موجب',
    unit_barcode: '6139001',
    extra_barcodes: ['61390011'],
    purchase_price_cents: 10000,
    unit_selling_price_cents: 15000,
    min_stock_qty: 2,
    initial_stock_qty: 10,
  });
  const pNeg = await svc.createProduct(db, admin, {
    name_fr: 'Produit Negatif',
    name_ar: 'منتج سالب',
    unit_barcode: '6139002',
    purchase_price_cents: 5000,
    unit_selling_price_cents: 8000,
    min_stock_qty: 2,
    initial_stock_qty: 1,
  });
  const pZero = await svc.createProduct(db, admin, {
    name_fr: 'Produit Zero',
    name_ar: 'منتج صفر',
    unit_barcode: '6139003',
    purchase_price_cents: 2000,
    unit_selling_price_cents: 4000,
    min_stock_qty: 1,
    initial_stock_qty: 0,
  });

  // Open cash session and record real sale (which drives pNeg negative), return, and purchase
  await svc.openCashSession(db, admin, { opening_cash_cents: 50000 });
  const sale = (await svc.createSale(db, admin, {
    items: [
      { product_id: pPos.id, qty: 2, is_pack: false },
      { product_id: pNeg.id, qty: 5, is_pack: false }, // 1 - 5 = -4
    ],
    amount_received_cents: 100000,
  })) as unknown as { id: number; invoice_number: string };

  const sup = (await svc.createSupplier(db, admin, { name: 'Fournisseur Test' })) as { id: number };
  const purchase = (await svc.createPurchaseInvoice(db, admin, {
    supplier_id: sup.id,
    items: [{ product_id: pPos.id, qty: 2, unit_cost_cents: 10000 }],
    paid_cents: 20000,
  })) as unknown as { id: number };
  const ret = (await svc.createReturn(db, admin, {
    items: [{ product_id: pPos.id, qty: 1, condition: 'sellable' }],
  })) as unknown as { id: number };

  assert.equal((await svc.getProductById(db, pNeg.id))?.stock_qty, -4);
  assert.equal((await svc.getProductById(db, pPos.id))?.stock_qty, 11); // 10 - 2 + 2 + 1

  // Non-admin must be rejected on all 3 data management operations
  await assert.rejects(() => svc.resetNegativeStockToZero(db, manager), /Administrator access required/);
  await assert.rejects(() => svc.resetAllStockToZero(db, manager), /Administrator access required/);
  await assert.rejects(() => svc.deleteAllProducts(db, manager), /Administrator access required/);

  // 1) Reset ONLY negative stock -> 0
  const negRes = await svc.resetNegativeStockToZero(db, admin);
  assert.equal(negRes.affectedCount, 1);
  assert.equal((await svc.getProductById(db, pNeg.id))?.stock_qty, 0);
  assert.equal((await svc.getProductById(db, pPos.id))?.stock_qty, 11);
  assert.equal((await svc.getProductById(db, pZero.id))?.stock_qty, 0);

  // 2) Reset ALL stock -> 0
  const allRes = await svc.resetAllStockToZero(db, admin);
  assert.equal(allRes.affectedCount, 1); // Only pPos was non-zero
  assert.equal((await svc.getProductById(db, pPos.id))?.stock_qty, 0);
  assert.equal((await svc.getProductById(db, pNeg.id))?.stock_qty, 0);
  assert.equal((await svc.getProductById(db, pZero.id))?.stock_qty, 0);

  // 3) Delete ALL products physically while preserving historical invoices
  const delRes = await svc.deleteAllProducts(db, admin);
  assert.equal(delRes.deletedCount, 3);
  assert.equal((await svc.listProducts(db, true)).length, 0);
  assert.equal((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM product_barcodes'))?.c, 0);
  assert.equal((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM stock_movements'))?.c, 0);

  // Previous sale, purchase, and return invoices remain completely intact with snapshot lines
  const preservedSale = (await svc.getSaleById(db, sale.id)) as {
    id: number;
    invoice_number: string;
    items: Array<{ product_id: number | null; product_name_snapshot: string; qty: number }>;
  };
  assert.equal(preservedSale.invoice_number, sale.invoice_number);
  assert.equal(preservedSale.items.length, 2);
  assert.equal(preservedSale.items[0].product_id, null);
  assert.ok(preservedSale.items[0].product_name_snapshot.length > 0);

  const preservedPurchase = (await svc.getPurchaseById(db, purchase.id)) as {
    items: Array<{ product_id: number | null; product_name_snapshot: string }>;
  };
  assert.equal(preservedPurchase.items.length, 1);
  assert.equal(preservedPurchase.items[0].product_id, null);

  const preservedReturn = (await svc.getReturnById(db, ret.id)) as {
    items: Array<{ product_id: number | null; product_name_snapshot: string }>;
  };
  assert.equal(preservedReturn.items.length, 1);
  assert.equal(preservedReturn.items[0].product_id, null);

  // Dashboard and reports still execute cleanly with deleted products
  const dash = await svc.getDashboardMetrics(db);
  assert.ok(dash.bestSelling.length >= 1);
  const reports = await svc.getReports(db, {});
  assert.ok(reports.salesByProduct.length >= 1);

  // Legacy DB migration check: pre-existing NOT NULL FK on sale_items gets migrated cleanly
  const legacyPath = path.join(tmpDir, 'legacy.db');
  const legacyRaw = new DatabaseSync(legacyPath);
  legacyRaw.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name_fr TEXT NOT NULL, name_ar TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, name_fr TEXT NOT NULL, name_ar TEXT NOT NULL, category_id INTEGER, description TEXT, unit_barcode TEXT, purchase_price_cents INTEGER NOT NULL DEFAULT 0, unit_selling_price_cents INTEGER NOT NULL DEFAULT 0, has_pack INTEGER NOT NULL DEFAULT 0, pack_barcode TEXT, pack_selling_price_cents INTEGER, units_per_pack INTEGER NOT NULL DEFAULT 1, min_stock_qty REAL NOT NULL DEFAULT 5, stock_qty REAL NOT NULL DEFAULT 0, damaged_qty REAL NOT NULL DEFAULT 0, allow_decimal INTEGER NOT NULL DEFAULT 0, expiration_date TEXT, is_active INTEGER NOT NULL DEFAULT 1, is_favorite INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, address TEXT, email TEXT, notes TEXT, opening_balance_cents INTEGER NOT NULL DEFAULT 0, current_balance_cents INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE cash_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, user_name_snapshot TEXT NOT NULL, opened_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT, opening_cash_cents INTEGER NOT NULL DEFAULT 0, opening_float_cents INTEGER NOT NULL DEFAULT 0, cash_sales_cents INTEGER NOT NULL DEFAULT 0, cash_returns_cents INTEGER NOT NULL DEFAULT 0, cash_expenses_cents INTEGER NOT NULL DEFAULT 0, supplier_payments_cents INTEGER NOT NULL DEFAULT 0, expected_cash_cents INTEGER NOT NULL DEFAULT 0, actual_cash_cents INTEGER, difference_cents INTEGER, status TEXT NOT NULL DEFAULT 'open', notes TEXT);
    CREATE TABLE purchase_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL, supplier_ref TEXT, user_id INTEGER NOT NULL, total_cents INTEGER NOT NULL, paid_cents INTEGER NOT NULL DEFAULT 0, remaining_cents INTEGER NOT NULL DEFAULT 0, costing_policy TEXT NOT NULL DEFAULT 'last_cost', status TEXT NOT NULL, invoice_date TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE purchase_items (id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), product_name_snapshot TEXT NOT NULL, qty REAL NOT NULL, unit_cost_cents INTEGER NOT NULL, line_total_cents INTEGER NOT NULL);
    CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, cashier_name_snapshot TEXT NOT NULL, cash_session_id INTEGER, total_cents INTEGER NOT NULL, amount_received_cents INTEGER NOT NULL, change_cents INTEGER NOT NULL, payment_method TEXT NOT NULL DEFAULT 'cash', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE sale_items (id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), product_name_snapshot TEXT NOT NULL, barcode_scanned TEXT, is_pack INTEGER NOT NULL DEFAULT 0, units_per_pack_snapshot INTEGER NOT NULL DEFAULT 1, qty REAL NOT NULL, base_units_deducted REAL NOT NULL, unit_price_cents INTEGER NOT NULL, unit_cost_cents_snapshot INTEGER NOT NULL DEFAULT 0, line_total_cents INTEGER NOT NULL);
    CREATE TABLE return_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, user_name_snapshot TEXT NOT NULL, cash_session_id INTEGER, total_cents INTEGER NOT NULL, notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE return_items (id INTEGER PRIMARY KEY AUTOINCREMENT, return_invoice_id INTEGER NOT NULL REFERENCES return_invoices(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), product_name_snapshot TEXT NOT NULL, qty REAL NOT NULL, unit_price_cents INTEGER NOT NULL, line_total_cents INTEGER NOT NULL, condition TEXT NOT NULL);
    INSERT INTO users (username, full_name, password_hash, role) VALUES ('legacyadmin', 'Legacy Admin', 'x:y', 'admin');
    INSERT INTO products (name_fr, name_ar, purchase_price_cents, unit_selling_price_cents) VALUES ('Legacy Prod', 'منتج قديم', 100, 200);
    INSERT INTO sales (invoice_number, user_id, cashier_name_snapshot, total_cents, amount_received_cents, change_cents) VALUES ('FAC-OLD', 1, 'Legacy Admin', 200, 200, 0);
    INSERT INTO sale_items (sale_id, product_id, product_name_snapshot, qty, base_units_deducted, unit_price_cents, line_total_cents) VALUES (1, 1, 'Legacy Prod', 1, 1, 200, 200);
  `);
  legacyRaw.close();

  const migratedDb = createDatabase(legacyPath);
  const legacyAdmin = { ...admin, id: 1 };
  const migDel = await svc.deleteAllProducts(migratedDb, legacyAdmin);
  assert.equal(migDel.deletedCount, 1);
  assert.equal((await svc.listSales(migratedDb)).length, 1);
  assert.equal(((await svc.getSaleById(migratedDb, 1)) as { items: unknown[] }).items.length, 1);
  await migratedDb.close();
});

test('OmniPOS Electron userData isolation and clean full-uninstall cleanup preserve updates and license keys unless confirmed', async (t) => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const {
    cleanupElectronUserData,
    configureElectronStoragePaths,
  } = req('../electron/cleanup.cjs') as {
    cleanupElectronUserData: (
      dir: string,
      opts?: { isUpdate?: boolean; deleteLicense?: boolean; extraDirs?: string[] }
    ) => { wiped: boolean; preservedUpdate: boolean; deletedEntries: string[]; preservedLicenseEntries: string[] };
    configureElectronStoragePaths: (dir: string, env?: Record<string, string | undefined>) => {
      userDataDir: string;
      dbPath: string;
      backupDir: string;
    };
  };

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-electron-cleanup-'));
  const userDataDir = path.join(tmpRoot, 'OmniPOS');
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // 1) Storage paths resolve cleanly inside userData
  const envCopy: Record<string, string | undefined> = {};
  const storageCfg = configureElectronStoragePaths(userDataDir, envCopy);
  assert.equal(storageCfg.dbPath, path.join(userDataDir, 'data', 'omnipos.db'));
  assert.equal(storageCfg.backupDir, path.join(userDataDir, 'backups'));

  // Populate realistic DB, WAL, backups, Local Storage, Cache, tour progress, and a license file
  const db = createDatabase(storageCfg.dbPath);
  await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Desktop Owner',
    password: 'DesktopPassword123',
    seed_catalog: true,
  });
  await db.close();

  fs.mkdirSync(storageCfg.backupDir, { recursive: true });
  fs.writeFileSync(path.join(storageCfg.backupDir, 'omnipos-backup.db'), 'backup-data');
  fs.mkdirSync(path.join(userDataDir, 'Local Storage', 'leveldb'), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'Local Storage', 'leveldb', '000003.log'), 'cart-data');
  fs.mkdirSync(path.join(userDataDir, 'IndexedDB'), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'omnipos-tour-progress.json'), '{"completedTours":["pos"]}');
  fs.writeFileSync(path.join(userDataDir, 'Preferences'), '{"theme":"dark"}');
  const licensePath = path.join(userDataDir, 'license.lic');
  fs.writeFileSync(licensePath, 'LICENSE-KEY-1234');

  // 2) Update mode MUST NOT delete anything
  const updateResult = cleanupElectronUserData(userDataDir, { isUpdate: true });
  assert.equal(updateResult.wiped, false);
  assert.equal(updateResult.preservedUpdate, true);
  assert.equal(fs.existsSync(storageCfg.dbPath), true);
  assert.equal(fs.existsSync(licensePath), true);

  // 3) Full uninstall without deleteLicense wipes DB, backups, storage, settings, and preserves license
  const uninstallResult = cleanupElectronUserData(userDataDir, { isUpdate: false, deleteLicense: false });
  assert.equal(uninstallResult.wiped, true);
  assert.equal(fs.existsSync(storageCfg.dbPath), false);
  assert.equal(fs.existsSync(storageCfg.backupDir), false);
  assert.equal(fs.existsSync(path.join(userDataDir, 'Local Storage')), false);
  assert.equal(fs.existsSync(path.join(userDataDir, 'omnipos-tour-progress.json')), false);
  assert.equal(fs.existsSync(path.join(userDataDir, 'Preferences')), false);
  assert.equal(fs.existsSync(licensePath), true);

  // Reinstall starts completely clean with needsSetup === true and zero products/invoices
  const freshDb = createDatabase(storageCfg.dbPath);
  assert.equal((await svc.getSetupStatus(freshDb)).needsSetup, true);
  assert.equal((await svc.listProducts(freshDb, true)).length, 0);
  assert.equal((await svc.listSales(freshDb)).length, 0);
  await freshDb.close();

  // 4) Full uninstall WITH independent license deletion confirmation wipes everything cleanly
  const fullWipe = cleanupElectronUserData(userDataDir, { isUpdate: false, deleteLicense: true });
  assert.equal(fullWipe.wiped, true);
  assert.equal(fs.existsSync(licensePath), false);
  assert.equal(fs.existsSync(userDataDir), false);
});

test('OmniPOS Dashboard Today/Session modes reset on close & Reports include enriched per-session statistics', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-dash-sessions-'));
  const dbPath = path.join(tmpDir, 'dash-sessions.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  const cache = new PosCache();

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Sessions',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const token = createAuthToken(admin);

  const apiFetch = async <T = unknown>(method: string, route: string, body?: unknown): Promise<T> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as T & { error?: string };
    assert.ok(res.ok, `Expected OK on ${method} ${route}, got ${res.status}: ${json?.error}`);
    return json;
  };

  const prod = await svc.createProduct(db, admin, {
    name_fr: 'Huile 1L',
    name_ar: 'زيت 1 لتر',
    unit_barcode: '613444001',
    purchase_price_cents: 10000, // 100 DA
    unit_selling_price_cents: 15000, // 150 DA
    min_stock_qty: 2,
    initial_stock_qty: 50,
  });

  // 1) Before opening any session: mode=session shows all zeros and no active session
  const dashBefore = await apiFetch<{
    mode: string;
    activeCashSession: unknown;
    kpis: Record<string, number>;
    bestSelling: unknown[];
    recentSales: unknown[];
  }>('GET', '/dashboard?mode=session');
  assert.equal(dashBefore.mode, 'session');
  assert.equal(dashBefore.activeCashSession, null);
  assert.equal(dashBefore.kpis.total_sales_cents, 0);
  assert.equal(dashBefore.kpis.net_sales_cents, 0);
  assert.equal(dashBefore.kpis.gross_profit_cents, 0);
  assert.equal(dashBefore.kpis.sales_count, 0);
  assert.equal(dashBefore.bestSelling.length, 0);
  assert.equal(dashBefore.recentSales.length, 0);

  // 2) Open Session #1 (100 DA opening), sell 4 units (600 DA), return 1 sellable unit (-150 DA), expense 50 DA
  const session1 = await apiFetch<{ id: number }>('POST', '/cash-sessions/open', {
    opening_cash_cents: 10000,
    opening_float_cents: 0,
  });
  await apiFetch('POST', '/sales', {
    items: [{ product_id: prod.id, qty: 4, is_pack: false }],
    amount_received_cents: 60000,
  });
  await apiFetch('POST', '/returns', {
    items: [{ product_id: prod.id, qty: 1, condition: 'sellable' }],
  });
  await apiFetch('POST', '/expenses', {
    category: 'transport',
    amount_cents: 5000,
    description: 'Livraison session 1',
    deduct_from_cash_register: true,
  });

  const dashS1 = await apiFetch<{
    mode: string;
    activeCashSession: { id: number } | null;
    kpis: Record<string, number>;
    bestSelling: Array<{ total_units: number }>;
    recentSales: Array<{ id: number }>;
  }>('GET', '/dashboard?mode=session');
  assert.equal(dashS1.mode, 'session');
  assert.equal(dashS1.activeCashSession?.id, session1.id);
  assert.equal(dashS1.kpis.total_sales_cents, 60000);
  assert.equal(dashS1.kpis.total_returns_cents, 15000);
  assert.equal(dashS1.kpis.net_sales_cents, 45000);
  assert.equal(dashS1.kpis.cogs_cents, 30000); // 4*100 - 1*100 = 300 DA
  assert.equal(dashS1.kpis.gross_profit_cents, 15000); // 450 - 300 = 150 DA
  assert.equal(dashS1.kpis.total_expenses_cents, 5000);
  assert.equal(dashS1.kpis.sales_count, 1);
  assert.equal(dashS1.kpis.returns_count, 1);
  assert.equal(dashS1.bestSelling.length, 1);
  assert.equal(dashS1.recentSales.length, 1);

  // 3) Close Session #1 -> mode=session MUST reset all metrics to 0, while mode=today preserves today's totals!
  await apiFetch('POST', `/cash-sessions/${session1.id}/close`, {
    actual_cash_cents: 50000, // expected = 10000 + 60000 - 15000 - 5000 = 50000
    notes: 'Clôture session 1',
  });

  const dashAfterClose = await apiFetch<{
    mode: string;
    activeCashSession: unknown;
    kpis: Record<string, number>;
    bestSelling: unknown[];
    recentSales: unknown[];
  }>('GET', '/dashboard?mode=session');
  assert.equal(dashAfterClose.activeCashSession, null);
  assert.equal(dashAfterClose.kpis.total_sales_cents, 0);
  assert.equal(dashAfterClose.kpis.total_returns_cents, 0);
  assert.equal(dashAfterClose.kpis.net_sales_cents, 0);
  assert.equal(dashAfterClose.kpis.gross_profit_cents, 0);
  assert.equal(dashAfterClose.kpis.total_expenses_cents, 0);
  assert.equal(dashAfterClose.kpis.sales_count, 0);
  assert.equal(dashAfterClose.bestSelling.length, 0);
  assert.equal(dashAfterClose.recentSales.length, 0);

  const dashTodayAfterClose = await apiFetch<{
    mode: string;
    kpis: Record<string, number>;
  }>('GET', '/dashboard?mode=today');
  assert.equal(dashTodayAfterClose.mode, 'today');
  assert.equal(dashTodayAfterClose.kpis.total_sales_cents, 60000);
  assert.equal(dashTodayAfterClose.kpis.net_sales_cents, 45000);

  // 4) Open Session #2 -> isolated session stats (2 units = 300 DA) while Today sums Session 1 + Session 2 (900 DA)
  const session2 = await apiFetch<{ id: number }>('POST', '/cash-sessions/open', {
    opening_cash_cents: 20000,
  });
  await apiFetch('POST', '/sales', {
    items: [{ product_id: prod.id, qty: 2, is_pack: false }],
    amount_received_cents: 30000,
  });

  const dashS2 = await apiFetch<{
    activeCashSession: { id: number } | null;
    kpis: Record<string, number>;
    recentSales: Array<{ id: number }>;
  }>('GET', '/dashboard?mode=session');
  assert.equal(dashS2.activeCashSession?.id, session2.id);
  assert.equal(dashS2.kpis.total_sales_cents, 30000);
  assert.equal(dashS2.kpis.net_sales_cents, 30000);
  assert.equal(dashS2.kpis.gross_profit_cents, 10000);
  assert.equal(dashS2.kpis.sales_count, 1);
  assert.equal(dashS2.kpis.total_expenses_cents, 0);
  assert.equal(dashS2.recentSales.length, 1);

  const dashTodayCombined = await apiFetch<{ kpis: Record<string, number> }>('GET', '/dashboard?mode=today');
  assert.equal(dashTodayCombined.kpis.total_sales_cents, 90000);
  assert.equal(dashTodayCombined.kpis.net_sales_cents, 75000);
  assert.equal(dashTodayCombined.kpis.sales_count, 2);

  // 5) Reports endpoint includes enriched cashSessions with opened_at, closed_at, counts, net sales, COGS, and profit
  const todayStr = new Date().toISOString().slice(0, 10);
  const reports = await apiFetch<{
    cashSessions: Array<{
      id: number;
      status: string;
      opened_at: string;
      closed_at: string | null;
      sales_count: number;
      returns_count: number;
      expenses_count: number;
      cash_sales_cents: number;
      cash_returns_cents: number;
      net_sales_cents: number;
      cogs_cents: number;
      gross_profit_cents: number;
      expected_cash_cents: number;
      actual_cash_cents: number | null;
      difference_cents: number | null;
    }>;
  }>('GET', `/reports?startDate=${todayStr}&endDate=${todayStr}`);

  assert.equal(reports.cashSessions.length, 2);
  const repS2 = reports.cashSessions.find((s) => s.id === session2.id)!;
  const repS1 = reports.cashSessions.find((s) => s.id === session1.id)!;

  assert.equal(repS2.status, 'open');
  assert.ok(repS2.opened_at);
  assert.equal(repS2.closed_at, null);
  assert.equal(repS2.sales_count, 1);
  assert.equal(repS2.returns_count, 0);
  assert.equal(repS2.net_sales_cents, 30000);
  assert.equal(repS2.cogs_cents, 20000);
  assert.equal(repS2.gross_profit_cents, 10000);
  assert.equal(repS2.expected_cash_cents, 50000); // 200 opening + 300 sales

  assert.equal(repS1.status, 'closed');
  assert.ok(repS1.opened_at);
  assert.ok(repS1.closed_at);
  assert.equal(repS1.sales_count, 1);
  assert.equal(repS1.returns_count, 1);
  assert.equal(repS1.expenses_count, 1);
  assert.equal(repS1.net_sales_cents, 45000);
  assert.equal(repS1.cogs_cents, 30000);
  assert.equal(repS1.gross_profit_cents, 15000);
  assert.equal(repS1.expected_cash_cents, 50000);
  assert.equal(repS1.actual_cash_cents, 50000);
  assert.equal(repS1.difference_cents, 0);

  // Bilingual translations sanity check
  assert.ok(translations.ar.dash.todayStats.length > 0);
  assert.ok(translations.fr.dash.todayStats.length > 0);
  assert.ok(translations.ar.dash.sessionStats.length > 0);
  assert.ok(translations.fr.dash.sessionStats.length > 0);
  assert.ok(translations.ar.rep.sessionsReport.length > 0);
  assert.ok(translations.fr.rep.sessionsReport.length > 0);
  assert.ok(translations.ar.rep.closedStatus.length > 0);
  assert.ok(translations.fr.rep.closedStatus.length > 0);
});

test('OmniPOS importDatabaseFromBuffer & POST /api/backups/import validate SQLite backups, enforce RBAC, and restore data cleanly', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { DatabaseSync } = await import('node:sqlite');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-import-backup-'));
  const sourceDbPath = path.join(tmpDir, 'source.db');
  const sourceBackupDir = path.join(tmpDir, 'source-backups');
  const targetDbPath = path.join(tmpDir, 'target.db');
  const targetBackupDir = path.join(tmpDir, 'target-backups');

  // 1) Create a realistic source backup containing products and settings
  const sourceDb = createDatabase(sourceDbPath);
  const sourceAdmin = await svc.bootstrapAdmin(sourceDb, {
    username: 'admin',
    full_name: 'Old Install Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  await svc.updateSettings(sourceDb, sourceAdmin, { store_name: 'Magasin Restaure' });
  await svc.createProduct(sourceDb, sourceAdmin, {
    name_fr: 'Couscous 1kg',
    name_ar: 'كسكس 1 كغ',
    unit_barcode: '613999111',
    purchase_price_cents: 12000,
    unit_selling_price_cents: 15000,
    initial_stock_qty: 30,
  });
  const sourceBackup = (await svc.createDatabaseBackup(sourceDb, sourceBackupDir, sourceAdmin, 'manual')) as {
    file_path: string;
  };
  const backupBytes = fs.readFileSync(sourceBackup.file_path);
  await sourceDb.close();

  // 2) Boot a fresh "new installation" target DB + HTTP API
  const ctx = {
    db: createDatabase(targetDbPath),
    dbPath: targetDbPath,
    backupDir: targetBackupDir,
    cache: new PosCache(),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter(ctx));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ctx.cache.close();
    try {
      await ctx.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const targetAdmin = await svc.bootstrapAdmin(ctx.db, {
    username: 'admin',
    full_name: 'Fresh Admin',
    password: 'FreshPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(ctx.db, targetAdmin, {
    username: 'cashier_imp',
    full_name: 'Cashier',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const adminToken = createAuthToken(targetAdmin);
  const cashierToken = createAuthToken(cashier);

  // Cashier without backup.manage is rejected (403)
  const forbiddenRes = await fetch(`http://127.0.0.1:${port}/api/backups/import`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'Content-Type': 'application/octet-stream',
      'X-Backup-Filename': 'backup.db',
    },
    body: backupBytes,
  });
  assert.equal(forbiddenRes.status, 403);

  // Non-SQLite file is rejected (400)
  const invalidHeaderRes = await fetch(`http://127.0.0.1:${port}/api/backups/import`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/octet-stream',
      'X-Backup-Filename': 'fake.db',
    },
    body: Buffer.from('NOT A SQLITE FILE AT ALL '.repeat(10)),
  });
  assert.equal(invalidHeaderRes.status, 400);

  // Random SQLite DB missing OmniPOS schema is rejected (400)
  const alienPath = path.join(tmpDir, 'alien.db');
  const alienDb = new DatabaseSync(alienPath);
  alienDb.exec("CREATE TABLE foo (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO foo VALUES (1, 'x');");
  alienDb.close();
  const alienRes = await fetch(`http://127.0.0.1:${port}/api/backups/import`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/octet-stream',
      'X-Backup-Filename': 'alien.db',
    },
    body: fs.readFileSync(alienPath),
  });
  assert.equal(alienRes.status, 400);

  // Warm cache on empty fresh DB before import
  const beforeProducts = await ctx.cache.getProducts(false, () => svc.listProducts(ctx.db, true));
  assert.equal(beforeProducts.length, 0);

  // Valid OmniPOS .db import succeeds, invalidates cache, and restores products + settings
  const importRes = await fetch(`http://127.0.0.1:${port}/api/backups/import`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/octet-stream',
      'X-Backup-Filename': encodeURIComponent('my_old_backup.db'),
    },
    body: backupBytes,
  });
  assert.equal(importRes.status, 200);
  const importJson = (await importRes.json()) as { restored: boolean; filename: string };
  assert.equal(importJson.restored, true);
  assert.ok(importJson.filename.endsWith('.db'));

  const restoredProducts = await ctx.cache.getProducts(false, () => svc.listProducts(ctx.db, true));
  assert.equal(restoredProducts.length, 1);
  assert.equal(restoredProducts[0].name_fr, 'Couscous 1kg');
  assert.equal((await svc.getSettings(ctx.db)).store_name, 'Magasin Restaure');
  assert.ok((await svc.listBackups(ctx.db)).length >= 1);

  assert.ok(translations.ar.set.importBackup.length > 0);
  assert.ok(translations.fr.set.importBackup.length > 0);
});

test('OmniPOS GitHub update checker validates repo/branch, blocks unsafe hosts, detects releases & commits, and proxies downloads safely', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const {
    compareSemver,
    extractSafeTarGz,
    isAllowedGitHubDownloadUrl,
    parseGitHubRepo,
    validateGitHubBranch,
  } = await import('../server/services/updateService.ts');
  const zlib = await import('node:zlib');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');

  // 1) Validation & SSRF protection checks
  assert.deepEqual(parseGitHubRepo('aymen/omnipos'), { owner: 'aymen', repo: 'omnipos', fullName: 'aymen/omnipos' });
  assert.deepEqual(parseGitHubRepo('https://github.com/aymen/omnipos.git'), {
    owner: 'aymen',
    repo: 'omnipos',
    fullName: 'aymen/omnipos',
  });
  assert.throws(() => parseGitHubRepo('https://evil.example.com/aymen/omnipos'));
  assert.throws(() => parseGitHubRepo('../etc/passwd'));
  assert.equal(validateGitHubBranch('main'), 'main');
  assert.throws(() => validateGitHubBranch('main/../secret'));

  assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);

  assert.equal(isAllowedGitHubDownloadUrl('https://api.github.com/repos/a/b/releases/latest'), true);
  assert.equal(isAllowedGitHubDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/1'), true);
  assert.equal(isAllowedGitHubDownloadUrl('http://api.github.com/repos/a/b'), false);
  assert.equal(isAllowedGitHubDownloadUrl('http://127.0.0.1:8080/internal'), false);
  assert.equal(isAllowedGitHubDownloadUrl('https://169.254.169.254/latest/meta-data'), false);

  // 2) Mocked GitHub API + Express HTTP test
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-updates-'));
  const dbPath = path.join(tmpDir, 'updates.db');
  const backupDir = path.join(tmpDir, 'backups');
  const liveAppDir = path.join(tmpDir, 'live-app');
  const db = createDatabase(dbPath);
  const cache = new PosCache();

  // Helper to construct a valid USTAR .tar.gz archive in pure JS
  const buildTarGz = (entries: Array<{ name: string; content: string }>) => {
    const blocks: Buffer[] = [];
    for (const entry of entries) {
      const data = Buffer.from(entry.content, 'utf8');
      const header = Buffer.alloc(512, 0);
      header.write(entry.name, 0, 100, 'utf8');
      header.write('0000644\0', 100, 8, 'utf8');
      header.write('0000000\0', 108, 8, 'utf8');
      header.write('0000000\0', 116, 8, 'utf8');
      header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'utf8');
      header.write('00000000000\0', 136, 12, 'utf8');
      header.fill(0x20, 148, 156);
      header.write('0', 156, 1, 'utf8');
      header.write('ustar\0', 257, 6, 'utf8');
      header.write('00', 263, 2, 'utf8');
      let sum = 0;
      for (let i = 0; i < 512; i++) sum += header[i];
      header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
      blocks.push(header);
      if (data.length > 0) {
        const pad = (512 - (data.length % 512)) % 512;
        blocks.push(data);
        if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
      }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(blocks));
  };

  // Traversal inside tar.gz must be rejected
  const evilTarGz = buildTarGz([{ name: '../evil.txt', content: 'hack' }]);
  assert.throws(() => extractSafeTarGz(evilTarGz, path.join(tmpDir, 'evil-out')));

  const validPatchTarGz = buildTarGz([
    { name: 'package.json', content: JSON.stringify({ name: 'omnipos', version: '1.2.0' }) },
    { name: 'server.cjs', content: 'module.exports = {};\n'.repeat(10) },
    { name: 'dist/index.html', content: '<html><body>v1.2.0</body></html>' },
  ]);

  let scenario: 'release_newer' | 'up_to_date_commit' | 'newer_commit' = 'up_to_date_commit';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.endsWith('/releases/latest')) {
      if (scenario === 'release_newer') {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            name: 'OmniPOS v1.2.0',
            body: 'Ajout mise à jour auto',
            published_at: '2026-12-04T12:00:00Z',
            html_url: 'https://github.com/aymen/omnipos/releases/tag/v1.2.0',
            assets: [
              {
                name: 'OmniPOS-Setup-1.2.0.exe',
                size: 16,
                browser_download_url: 'https://objects.githubusercontent.com/assets/OmniPOS-Setup-1.2.0.exe',
              },
              {
                name: 'omnipos-patch-1.2.0.tar.gz',
                size: validPatchTarGz.length,
                browser_download_url: 'https://objects.githubusercontent.com/assets/omnipos-patch-1.2.0.tar.gz',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }

    if (url.includes('/commits/')) {
      const sha = scenario === 'newer_commit' ? 'bbbbbbb2222222' : 'aaaaaaa1111111';
      return new Response(
        JSON.stringify({
          sha,
          html_url: `https://github.com/aymen/omnipos/commit/${sha}`,
          commit: {
            message: scenario === 'newer_commit' ? 'Fix POS thermal alignment' : 'Initial baseline',
            author: { name: 'Aymen', date: '2026-12-04T13:00:00Z' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.startsWith('https://objects.githubusercontent.com/assets/OmniPOS-Setup-1.2.0.exe')) {
      return new Response(Buffer.from('MOCK_EXE_BINARY_'), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }

    if (url.startsWith('https://objects.githubusercontent.com/assets/omnipos-patch-1.2.0.tar.gz')) {
      return new Response(validPatchTarGz, {
        status: 200,
        headers: { 'Content-Type': 'application/gzip' },
      });
    }

    if (url.includes('/zipball/')) {
      const reqHeaders = new Headers(init?.headers);
      const accept = reqHeaders.get('accept') || '';
      if (accept === 'application/octet-stream') {
        return new Response(
          JSON.stringify({ message: "Unsupported 'Accept' header: 'application/octet-stream'" }),
          { status: 415, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://codeload.github.com/aymen/omnipos/legacy.zip/main' },
      });
    }

    if (url.startsWith('https://codeload.github.com/aymen/omnipos/legacy.zip/main')) {
      return new Response(Buffer.from('MOCK_ZIP_ARCHIVE'), {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }

    return new Response('Not Found', { status: 404 });
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({ db, dbPath, backupDir, cache, fetchImpl: mockFetch, localCommitSha: null, liveAppDir })
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Updates',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier_upd',
    full_name: 'Cashier',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const adminToken = createAuthToken(admin);
  const cashierToken = createAuthToken(cashier);

  // Cashier forbidden (403)
  const forbiddenCheck = await fetch(`http://127.0.0.1:${port}/api/updates/check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'aymen/omnipos' }),
  });
  assert.equal(forbiddenCheck.status, 403);

  // First check initializes baseline commit SHA -> up_to_date
  scenario = 'up_to_date_commit';
  const check1Res = await fetch(`http://127.0.0.1:${port}/api/updates/check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'aymen/omnipos', branch: 'main' }),
  });
  assert.equal(check1Res.status, 200);
  const check1 = (await check1Res.json()) as {
    updateAvailable: boolean;
    reason: string;
    installedSha: string;
  };
  assert.equal(check1.updateAvailable, false);
  assert.equal(check1.reason, 'up_to_date');
  assert.equal(check1.installedSha, 'aaaaaaa1111111');

  // New commit pushed to GitHub -> detected automatically!
  scenario = 'newer_commit';
  const check2Res = await fetch(`http://127.0.0.1:${port}/api/updates/check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'aymen/omnipos', branch: 'main' }),
  });
  assert.equal(check2Res.status, 200);
  const check2 = (await check2Res.json()) as {
    updateAvailable: boolean;
    reason: string;
    latestCommit: { shortSha: string; message: string };
    downloadFilename: string;
  };
  assert.equal(check2.updateAvailable, true);
  assert.equal(check2.reason, 'new_commit');
  assert.equal(check2.latestCommit.shortSha, 'bbbbbbb');
  assert.ok(check2.downloadFilename.endsWith('.zip'));

  // Downloading commit zipball must redirect cleanly through codeload.github.com without HTTP 415
  const zipDlRes = await fetch(
    `http://127.0.0.1:${port}/api/updates/download?repo=aymen%2Fomnipos&branch=main`,
    {
      headers: { Authorization: `Bearer ${adminToken}` },
    }
  );
  assert.equal(zipDlRes.status, 200);
  assert.equal(await zipDlRes.text(), 'MOCK_ZIP_ARCHIVE');

  // New GitHub Release -> detected with .exe installer asset and streamed via /updates/download
  scenario = 'release_newer';
  const check3Res = await fetch(`http://127.0.0.1:${port}/api/updates/check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'aymen/omnipos', branch: 'main' }),
  });
  assert.equal(check3Res.status, 200);
  const check3 = (await check3Res.json()) as {
    updateAvailable: boolean;
    reason: string;
    downloadFilename: string;
    hasPatchPackage: boolean;
    canApplyInApp: boolean;
  };
  assert.equal(check3.updateAvailable, true);
  assert.equal(check3.reason, 'new_release');
  assert.equal(check3.downloadFilename, 'OmniPOS-Setup-1.2.0.exe');
  assert.equal(check3.hasPatchPackage, true);
  assert.equal(check3.canApplyInApp, true);

  // In-app one-click apply extracts live-app cleanly without full .exe reinstall
  const applyRes = await fetch(`http://127.0.0.1:${port}/api/updates/apply`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'aymen/omnipos', branch: 'main' }),
  });
  assert.equal(applyRes.status, 200);
  const applyJson = (await applyRes.json()) as { applied: boolean; version: string; relaunchRequired: boolean };
  assert.equal(applyJson.applied, true);
  assert.equal(applyJson.version, '1.2.0');
  assert.equal(applyJson.relaunchRequired, true);
  assert.equal(fs.existsSync(path.join(liveAppDir, 'dist', 'index.html')), true);
  assert.equal(fs.existsSync(path.join(liveAppDir, 'server.cjs')), true);

  const dlRes = await fetch(
    `http://127.0.0.1:${port}/api/updates/download?repo=aymen%2Fomnipos&branch=main`,
    {
      headers: { Authorization: `Bearer ${adminToken}` },
    }
  );
  assert.equal(dlRes.status, 200);
  assert.ok((dlRes.headers.get('content-disposition') || '').includes('OmniPOS-Setup-1.2.0.exe'));
  const downloadedText = await dlRes.text();
  assert.equal(downloadedText, 'MOCK_EXE_BINARY_');

  assert.ok(translations.ar.set.checkUpdatesBtn.length > 0);
  assert.ok(translations.fr.set.checkUpdatesBtn.length > 0);
  assert.ok(translations.ar.set.downloadUpdateBtn.length > 0);
  assert.ok(translations.fr.set.downloadUpdateBtn.length > 0);
  assert.ok(translations.ar.set.applyUpdateBtn.length > 0);
  assert.ok(translations.fr.set.applyUpdateBtn.length > 0);
  assert.ok(translations.ar.set.updateBadge.length > 0);
  assert.ok(translations.fr.set.updateBadge.length > 0);
});

test('OmniPOS persists POS selected categories (including favorites) per user across page navigation', async () => {
  const {
    getPosCatalogPrefsStorageKey,
    loadPosCatalogPrefs,
    savePosCatalogPrefs,
  } = await import('../src/utils/posCart.ts');

  const backing = new Map<string, string>();
  const mockStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
    removeItem: (key) => {
      backing.delete(key);
    },
  };

  const user1Key = getPosCatalogPrefsStorageKey(1);
  const user2Key = getPosCatalogPrefsStorageKey(2);
  assert.notEqual(user1Key, user2Key);

  // Default state before anything saved
  assert.deepEqual(loadPosCatalogPrefs(user1Key, mockStorage), {
    selectedCategories: [],
    sortMode: 'alpha',
    viewMode: 'grid',
  });

  // Selecting favorites persists across remounts and stays isolated per user
  savePosCatalogPrefs(
    user1Key,
    { selectedCategories: ['favorites'], sortMode: 'price_asc', viewMode: 'list' },
    mockStorage
  );
  assert.deepEqual(loadPosCatalogPrefs(user1Key, mockStorage), {
    selectedCategories: ['favorites'],
    sortMode: 'price_asc',
    viewMode: 'list',
  });
  assert.deepEqual(loadPosCatalogPrefs(user2Key, mockStorage), {
    selectedCategories: [],
    sortMode: 'alpha',
    viewMode: 'grid',
  });

  // Multiple category keys + deduplication/sanitization
  savePosCatalogPrefs(
    user1Key,
    { selectedCategories: ['favorites', '3', '3', ''], sortMode: 'stock_desc', viewMode: 'grid' },
    mockStorage
  );
  assert.deepEqual(loadPosCatalogPrefs(user1Key, mockStorage), {
    selectedCategories: ['favorites', '3'],
    sortMode: 'stock_desc',
    viewMode: 'grid',
  });

  // Resetting to All + defaults cleans storage cleanly
  savePosCatalogPrefs(
    user1Key,
    { selectedCategories: [], sortMode: 'alpha', viewMode: 'grid' },
    mockStorage
  );
  assert.equal(backing.has(user1Key), false);
});

test('OmniPOS Products barcode lookup retains product filter while clearing input for next barcode scan', async () => {
  const {
    productHasExactBarcode,
    productMatchesBarcode,
    resolveBarcodeLookupTransition,
    shouldTreatTextSearchEnterAsBarcode,
  } = await import('../src/utils/productSearch.ts');

  const sampleProducts = [
    {
      id: 1,
      name_fr: 'Lait',
      name_ar: 'حليب',
      category_id: 1,
      description: null,
      unit_barcode: '613000111222',
      extra_barcodes: ['613000999888'],
      purchase_price_cents: 8000,
      unit_selling_price_cents: 10000,
      has_pack: 1,
      pack_barcode: '613000333444',
      pack_selling_price_cents: 115000,
      units_per_pack: 12,
      min_stock_qty: 2,
      stock_qty: 24,
      damaged_qty: 0,
      allow_decimal: 0,
      expiration_date: null,
      is_active: 1,
      created_at: '',
      updated_at: '',
    },
  ];

  // Lookup finds product across unit, pack, or extra barcodes AND clears inputValue immediately
  const hit1 = resolveBarcodeLookupTransition(sampleProducts, ' 613000111222 ');
  assert.deepEqual(hit1, {
    committedBarcode: '613000111222',
    inputValue: '',
    found: true,
  });
  assert.equal(productMatchesBarcode(sampleProducts[0], hit1.committedBarcode), true);
  assert.equal(productHasExactBarcode(sampleProducts[0], hit1.committedBarcode), true);

  const hitExtra = resolveBarcodeLookupTransition(sampleProducts, '613000999888');
  assert.deepEqual(hitExtra, {
    committedBarcode: '613000999888',
    inputValue: '',
    found: true,
  });

  // Unknown barcode still clears inputValue so next scan isn't appended
  const miss = resolveBarcodeLookupTransition(sampleProducts, '999999999999');
  assert.deepEqual(miss, {
    committedBarcode: '999999999999',
    inputValue: '',
    found: false,
  });

  // Text search box distinguishes normal name search vs scanned barcode
  assert.equal(shouldTreatTextSearchEnterAsBarcode(sampleProducts, 'حليب'), false);
  assert.equal(shouldTreatTextSearchEnterAsBarcode(sampleProducts, '613000111222'), true);
  assert.equal(shouldTreatTextSearchEnterAsBarcode(sampleProducts, '123456'), true);
});

test('OmniPOS POS layout sizing clamps, respects RTL/LTR pointer drag, snaps height, and persists per user', async () => {
  const {
    DEFAULT_POS_LAYOUT,
    MAX_CATALOG_WIDTH_PERCENT,
    MAX_KEYPAD_HEIGHT_PX,
    MIN_CATALOG_WIDTH_PERCENT,
    MIN_KEYPAD_HEIGHT_PX,
    clampPosLayout,
    computeCatalogWidthPercentFromPointer,
    computeKeypadHeightFromPointer,
    getCatalogWidthClass,
    getKeypadHeightClass,
    getPosLayoutStorageKey,
    isDefaultPosLayout,
    loadPosLayoutPrefs,
    savePosLayoutPrefs,
    snapKeypadHeightPx,
  } = await import('../src/utils/posLayout.ts');

  // Clamping boundaries
  assert.deepEqual(clampPosLayout({ catalogWidthPercent: 10, keypadHeightPx: 40 }), {
    catalogWidthPercent: MIN_CATALOG_WIDTH_PERCENT,
    keypadHeightPx: MIN_KEYPAD_HEIGHT_PX,
  });
  assert.deepEqual(clampPosLayout({ catalogWidthPercent: 95, keypadHeightPx: 500 }), {
    catalogWidthPercent: MAX_CATALOG_WIDTH_PERCENT,
    keypadHeightPx: MAX_KEYPAD_HEIGHT_PX,
  });
  assert.deepEqual(clampPosLayout(null), DEFAULT_POS_LAYOUT);

  // LTR vs RTL pointer drag width calculation
  const rect = { left: 100, right: 1100, width: 1000 };
  assert.equal(computeCatalogWidthPercentFromPointer(rect, 500, false), 40);
  assert.equal(computeCatalogWidthPercentFromPointer(rect, 700, true), 40);
  assert.equal(computeCatalogWidthPercentFromPointer(rect, 200, false), MIN_CATALOG_WIDTH_PERCENT);
  assert.equal(computeCatalogWidthPercentFromPointer(rect, 200, true), MAX_CATALOG_WIDTH_PERCENT);

  // Keypad pointer height & snapping + static Tailwind classes
  assert.equal(computeKeypadHeightFromPointer({ top: 120 }, 260), 140);
  assert.equal(computeKeypadHeightFromPointer({ top: 120 }, 150), MIN_KEYPAD_HEIGHT_PX);
  assert.equal(snapKeypadHeightPx(140), 138);
  assert.equal(getCatalogWidthClass(46), 'lg:w-[46%]');
  assert.equal(getKeypadHeightClass(140), 'lg:h-[138px]');
  assert.equal(isDefaultPosLayout(DEFAULT_POS_LAYOUT), true);
  assert.equal(isDefaultPosLayout({ catalogWidthPercent: 48, keypadHeightPx: 106 }), false);

  // Per-user storage persistence
  const backing = new Map<string, string>();
  const mockStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
    removeItem: (key) => {
      backing.delete(key);
    },
  };

  const user1Key = getPosLayoutStorageKey(1);
  const user2Key = getPosLayoutStorageKey(2);
  assert.notEqual(user1Key, user2Key);
  assert.deepEqual(loadPosLayoutPrefs(user1Key, mockStorage), DEFAULT_POS_LAYOUT);

  savePosLayoutPrefs(user1Key, { catalogWidthPercent: 45, keypadHeightPx: 138 }, mockStorage);
  assert.deepEqual(loadPosLayoutPrefs(user1Key, mockStorage), {
    catalogWidthPercent: 45,
    keypadHeightPx: 138,
  });
  assert.deepEqual(loadPosLayoutPrefs(user2Key, mockStorage), DEFAULT_POS_LAYOUT);

  // Resetting to default removes stored entry cleanly
  savePosLayoutPrefs(user1Key, DEFAULT_POS_LAYOUT, mockStorage);
  assert.equal(backing.has(user1Key), false);
});

test('OmniPOS login update prompt formats version labels, respects permissions/dismissal, and uses existing update state', async () => {
  const { getUpdateVersionLabel, shouldShowLoginUpdateModal } = await import('../src/utils/updatePrompt.ts');

  const baseUpdate = {
    repo: 'user/omnipos',
    branch: 'main',
    currentVersion: '1.0.20',
    installedSha: null,
    updateAvailable: true,
    reason: 'new_release' as const,
    checkedAt: '2026-12-05T00:00:00Z',
    release: {
      tagName: 'v1.0.21',
      version: '1.0.21',
      name: 'OmniPOS v1.0.21',
      body: '',
      publishedAt: null,
      assetName: 'omnipos-patch-1.0.21.tar.gz',
      assetSize: 1024,
      htmlUrl: 'https://github.com/user/omnipos/releases/tag/v1.0.21',
    },
    latestCommit: null,
    downloadFilename: 'omnipos-patch-1.0.21.tar.gz',
    downloadSizeBytes: 1024,
    hasPatchPackage: true,
    canApplyInApp: true,
  };

  assert.equal(getUpdateVersionLabel(baseUpdate), 'v1.0.21');
  assert.equal(
    getUpdateVersionLabel({
      ...baseUpdate,
      release: null,
      reason: 'new_commit',
      latestCommit: {
        sha: 'abcdef1234567890',
        shortSha: 'abcdef1',
        message: 'fix',
        authorName: 'dev',
        date: null,
        htmlUrl: 'https://github.com/user/omnipos/commit/abcdef1',
      },
    }),
    '#abcdef1'
  );

  // Shows after login when user has update permission, update is available, and not dismissed
  assert.equal(
    shouldShowLoginUpdateModal({
      hasUser: true,
      canManageUpdates: true,
      availableUpdate: baseUpdate,
      dismissed: false,
    }),
    true
  );

  // Hidden before login, without settings.manage permission, when up-to-date, or after clicking Later
  assert.equal(
    shouldShowLoginUpdateModal({
      hasUser: false,
      canManageUpdates: true,
      availableUpdate: baseUpdate,
      dismissed: false,
    }),
    false
  );
  assert.equal(
    shouldShowLoginUpdateModal({
      hasUser: true,
      canManageUpdates: false,
      availableUpdate: baseUpdate,
      dismissed: false,
    }),
    false
  );
  assert.equal(
    shouldShowLoginUpdateModal({
      hasUser: true,
      canManageUpdates: true,
      availableUpdate: { ...baseUpdate, updateAvailable: false, reason: 'up_to_date' },
      dismissed: false,
    }),
    false
  );
  assert.equal(
    shouldShowLoginUpdateModal({
      hasUser: true,
      canManageUpdates: true,
      availableUpdate: baseUpdate,
      dismissed: true,
    }),
    false
  );

  assert.ok(translations.ar.set.loginUpdateTitle.length > 0);
  assert.ok(translations.fr.set.loginUpdateTitle.length > 0);
  assert.equal(translations.ar.set.updateNowBtn, 'Update Now');
  assert.equal(translations.ar.set.laterBtn, 'Later');
  assert.equal(translations.fr.set.updateNowBtn, 'Update Now');
  assert.equal(translations.fr.set.laterBtn, 'Later');
});

test('OmniPOS floating missing-products list enforces auth, saves customer requests, and hides them once marked purchased', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-requests-test-'));
  const dbPath = path.join(tmpDir, 'requests.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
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
      await ctx.db.close();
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

  // Unauthenticated access rejected
  const unauthRes = await api<{ error: string }>('/product-requests');
  assert.equal(unauthRes.status, 401);

  const boot = await api<{ token: string }>('/setup/bootstrap', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin',
      full_name: 'Admin Store',
      password: 'StrongPassword123',
      seed_catalog: false,
    }),
  });
  assert.equal(boot.status, 201);
  const adminToken = boot.data.token;

  // Create a cashier account and verify cashier can also record & view requested missing products
  const createCashier = await api<{ id: number }>('/users', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      username: 'cashier_req',
      full_name: 'Amine Cashier',
      role: 'cashier',
      password: 'StrongPassword123',
    }),
  });
  assert.equal(createCashier.status, 201);

  const cashierLogin = await api<{ token: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'cashier_req', password: 'StrongPassword123' }),
  });
  assert.equal(cashierLogin.status, 200);
  const cashierToken = cashierLogin.data.token;

  // Blank product name rejected
  const invalidReq = await api<{ error: string }>('/product-requests', {
    method: 'POST',
    token: cashierToken,
    body: JSON.stringify({ product_name: '   ' }),
  });
  assert.equal(invalidReq.status, 400);

  // Cashier saves two missing products asked by customers
  const req1 = await api<{ id: number; product_name: string; notes: string | null; requested_by_name: string }>(
    '/product-requests',
    {
      method: 'POST',
      token: cashierToken,
      body: JSON.stringify({ product_name: 'حليب خالي من اللاكتوز', notes: 'سأل عنه 3 زبائن' }),
    }
  );
  assert.equal(req1.status, 201);
  assert.equal(req1.data.product_name, 'حليب خالي من اللاكتوز');
  assert.equal(req1.data.notes, 'سأل عنه 3 زبائن');
  assert.equal(req1.data.requested_by_name, 'Amine Cashier');

  const req2 = await api<{ id: number; product_name: string }>('/product-requests', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ product_name: 'شوكولاتة بدون سكر' }),
  });
  assert.equal(req2.status, 201);

  const list1 = await api<Array<{ id: number; product_name: string }>>('/product-requests', {
    token: adminToken,
  });
  assert.equal(list1.status, 200);
  assert.deepEqual(
    list1.data.map((r) => r.id),
    [req2.data.id, req1.data.id]
  );

  // Mark first request as purchased -> disappears from pending list immediately
  const purchased = await api<{ purchased: boolean; id: number }>(`/product-requests/${req1.data.id}/purchased`, {
    method: 'POST',
    token: adminToken,
  });
  assert.equal(purchased.status, 200);
  assert.equal(purchased.data.purchased, true);

  const list2 = await api<Array<{ id: number; product_name: string }>>('/product-requests', {
    token: cashierToken,
  });
  assert.equal(list2.status, 200);
  assert.deepEqual(
    list2.data.map((r) => r.id),
    [req2.data.id]
  );

  // Marking an already-purchased item again returns 404
  const repeatPurchase = await api<{ error: string }>(`/product-requests/${req1.data.id}/purchased`, {
    method: 'POST',
    token: adminToken,
  });
  assert.equal(repeatPurchase.status, 404);

  // Bilingual dictionary coverage check
  assert.ok(translations.ar.requests.saveBtn.length > 0);
  assert.ok(translations.fr.requests.saveBtn.length > 0);
  assert.ok(translations.ar.requests.purchasedBtn.length > 0);
  assert.ok(translations.fr.requests.purchasedBtn.length > 0);
});

test('OmniPOS PostgreSQL SQL translator, config persistence, and DbClient dialect helpers', async (t) => {
  const { convertPlaceholdersToPg } = await import('../server/dbClient.ts');
  const { readStoredDbConfig, sanitizeDbConfigForApi, writeStoredDbConfig } = await import('../server/dbConfig.ts');
  const { OMNIPOS_TABLES_IN_ORDER, SERIAL_TABLES } = await import('../server/dbPostgres.ts');

  // 1) Positional ? -> $N translation ignores string & quoted literals cleanly
  const translated = convertPlaceholdersToPg(
    `SELECT * FROM products WHERE name_fr = ? AND note = 'is it ok? yes' AND "col?" = ? AND status IN (?, ?)`
  );
  assert.equal(
    translated,
    `SELECT * FROM products WHERE name_fr = $1 AND note = 'is it ok? yes' AND "col?" = $2 AND status IN ($3, $4)`
  );

  // Escaped single quotes inside SQL literals do not prematurely exit quotes
  assert.equal(
    convertPlaceholdersToPg(`INSERT INTO logs (msg, code) VALUES ('don''t ask?', ?)`),
    `INSERT INTO logs (msg, code) VALUES ('don''t ask?', $1)`
  );

  // 2) Stored DB config read/write/sanitize strips secrets
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-dbcfg-test-'));
  const dbPath = path.join(tmpDir, 'omnipos.db');
  const db = createDatabase(dbPath);
  t.after(async () => {
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const initialCfg = readStoredDbConfig(dbPath);
  assert.equal(initialCfg.engine, 'sqlite');
  assert.equal(initialCfg.postgres.host, '127.0.0.1');
  assert.equal(initialCfg.postgres.port, 5432);

  writeStoredDbConfig(dbPath, {
    engine: 'postgres',
    postgres: {
      host: '192.168.1.50',
      port: 5432,
      database: 'omnipos_store',
      user: 'omnipos',
      password: 'SuperSecretLanPassword',
      ssl: false,
    },
  });

  const reloaded = readStoredDbConfig(dbPath);
  assert.equal(reloaded.engine, 'postgres');
  assert.equal(reloaded.postgres.host, '192.168.1.50');
  assert.equal(reloaded.postgres.database, 'omnipos_store');

  const sanitized = sanitizeDbConfigForApi(reloaded);
  assert.equal(sanitized.engine, 'postgres');
  assert.equal(sanitized.postgres.hasPassword, true);
  assert.equal('password' in sanitized.postgres, false);

  // 3) Table list for SQLite -> Postgres migration includes terminals & core tables
  assert.ok(OMNIPOS_TABLES_IN_ORDER.includes('terminals'));
  assert.ok(OMNIPOS_TABLES_IN_ORDER.includes('sales'));
  assert.ok(OMNIPOS_TABLES_IN_ORDER.includes('product_requests'));
  assert.ok(SERIAL_TABLES.includes('terminals'));

  // 4) DbClient dialect expression helpers return valid SQL snippets
  assert.equal(db.dialect, 'sqlite');
  assert.ok(db.nowExpr().length > 0);
  assert.ok(db.tsExpr('created_at').length > 0);
  assert.equal(db.tsParam(), 'datetime(?)');
  assert.ok(db.dateTruncDay('created_at').includes('created_at'));
  assert.ok(db.dateTruncMonth('created_at').includes('created_at'));
  assert.ok(db.roundIntExpr('total').includes('total'));
  assert.ok(db.ilikeExpr('name_fr').includes('LOWER'));
});

test('OmniPOS offline LAN multi-terminal isolation: separate cash drawers, shared stock, active-all, and terminal disabling', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-multiterm-'));
  const dbPath = path.join(tmpDir, 'multiterm.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin LAN',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier2 = await svc.createUser(db, admin, {
    username: 'cashier2',
    full_name: 'Cashier Two',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const adminToken = createAuthToken(admin);
  const c2Token = createAuthToken(cashier2);

  const prod = await svc.createProduct(db, admin, {
    name_fr: 'Sucre 1kg',
    name_ar: 'سكر 1 كغ',
    unit_barcode: '613700001',
    purchase_price_cents: 9000,
    unit_selling_price_cents: 12000, // 120 DA
    min_stock_qty: 2,
    initial_stock_qty: 20,
  });

  const termCall = async <T = unknown>(
    token: string,
    terminalId: string,
    terminalName: string,
    method: string,
    route: string,
    body?: unknown
  ): Promise<{ status: number; data: T }> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Terminal-Id': terminalId,
        'X-Terminal-Name': encodeURIComponent(terminalName),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  };

  // Open concurrent drawers on POS-MAIN and POS-02
  const open1 = await termCall<{ id: number; terminal_id: string }>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'POST',
    '/cash-sessions/open',
    { opening_cash_cents: 10000 }
  );
  assert.equal(open1.status, 201);
  assert.equal(open1.data.terminal_id, 'POS-MAIN');

  const open2 = await termCall<{ id: number; terminal_id: string }>(
    c2Token,
    'POS-02',
    'Caisse 2',
    'POST',
    '/cash-sessions/open',
    { opening_cash_cents: 25000 }
  );
  assert.equal(open2.status, 201);
  assert.equal(open2.data.terminal_id, 'POS-02');
  assert.notEqual(open1.data.id, open2.data.id);

  // Active-all shows both open registers simultaneously
  const activeAll = await termCall<Array<{ id: number; terminal_id: string }>>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'GET',
    '/cash-sessions/active-all'
  );
  assert.equal(activeAll.status, 200);
  assert.equal(activeAll.data.length, 2);

  // Sale on POS-MAIN (3 units = 360 DA) & Sale on POS-02 (2 units = 240 DA) + Return on POS-02 (1 unit = -120 DA)
  const s1 = await termCall(adminToken, 'POS-MAIN', 'Caisse 1', 'POST', '/sales', {
    items: [{ product_id: prod.id, qty: 3, is_pack: false }],
    amount_received_cents: 36000,
  });
  assert.equal(s1.status, 201);

  const s2 = await termCall(c2Token, 'POS-02', 'Caisse 2', 'POST', '/sales', {
    items: [{ product_id: prod.id, qty: 2, is_pack: false }],
    amount_received_cents: 24000,
  });
  assert.equal(s2.status, 201);

  const r2 = await termCall(c2Token, 'POS-02', 'Caisse 2', 'POST', '/returns', {
    items: [{ product_id: prod.id, qty: 1, condition: 'sellable' }],
  });
  assert.equal(r2.status, 201);

  // Shared stock accurately reflects 20 - 3 - 2 + 1 = 16
  assert.equal((await svc.getProductById(db, prod.id))?.stock_qty, 16);

  // Expected cash is strictly isolated per terminal drawer
  const active1 = await termCall<{ session: { expected_cash_cents: number } }>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'GET',
    '/cash-sessions/active'
  );
  assert.equal(active1.data.session.expected_cash_cents, 10000 + 36000);

  const active2 = await termCall<{ session: { expected_cash_cents: number } }>(
    c2Token,
    'POS-02',
    'Caisse 2',
    'GET',
    '/cash-sessions/active'
  );
  assert.equal(active2.data.session.expected_cash_cents, 25000 + 24000 - 12000);

  // Terminals list contains both POS-MAIN and POS-02; admin disabling POS-02 blocks future POS-02 requests with 403
  const termsRes = await termCall<Array<{ id: number; terminal_code: string; is_active: number }>>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'GET',
    '/terminals'
  );
  assert.equal(termsRes.status, 200);
  const pos02Term = termsRes.data.find((x) => x.terminal_code === 'POS-02');
  assert.ok(pos02Term);

  const disableRes = await termCall<{ is_active: number }>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'PUT',
    `/terminals/${pos02Term.id}`,
    { is_active: false }
  );
  assert.equal(disableRes.status, 200);
  assert.equal(disableRes.data.is_active, 0);

  const blockedRes = await termCall<{ code: string }>(
    c2Token,
    'POS-02',
    'Caisse 2',
    'GET',
    '/cash-sessions/active'
  );
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.data.code, 'TERMINAL_DISABLED');
});

test('OmniPOS WebSocket /ws real-time LAN sync & LAN CORS origin whitelist', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { WebSocket } = await import('ws');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createRealtimeHub } = await import('../server/realtime.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { isAllowedLanOrigin } = await import('../server.ts');

  // 1) LAN CORS origin checks
  assert.equal(isAllowedLanOrigin('http://192.168.1.50:3000'), true);
  assert.equal(isAllowedLanOrigin('http://10.0.0.15:3000'), true);
  assert.equal(isAllowedLanOrigin('http://172.16.4.10:3000'), true);
  assert.equal(isAllowedLanOrigin('http://caisse-serveur.local:3000'), true);
  assert.equal(isAllowedLanOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedLanOrigin('https://evil.example.com'), false);

  // 2) Live WebSocket hub + Express broadcast test
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-ws-test-'));
  const dbPath = path.join(tmpDir, 'ws.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const realtime = createRealtimeHub(server);
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, realtime }));

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const sockets: InstanceType<typeof WebSocket>[] = [];
  t.after(async () => {
    for (const ws of sockets) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin WS',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const token = createAuthToken(admin);

  // Unauthenticated WS upgrade must be rejected
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(`ws://127.0.0.1:${port}/ws?terminalId=POS-BAD`);
        sockets.push(badWs);
        badWs.on('open', () => resolve());
        badWs.on('error', (err) => reject(err));
        badWs.on('close', () => reject(new Error('Closed')));
      })
  );

  // Connect POS-MAIN and POS-02 authenticated WebSockets
  const connectClient = async (terminalId: string, terminalName: string) => {
    const messages: Array<{ event: string; terminalId?: string }> = [];
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}&terminalId=${terminalId}&terminalName=${encodeURIComponent(terminalName)}`
    );
    sockets.push(ws);
    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()) as { event: string; terminalId?: string });
      } catch {
        // ignore
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return { ws, messages };
  };

  const c1 = await connectClient('POS-MAIN', 'Caisse 1');
  const c2 = await connectClient('POS-02', 'Caisse 2');

  await new Promise((r) => setTimeout(r, 80));
  assert.ok(c2.messages.some((m) => m.event === 'connected' && m.terminalId === 'POS-02'));
  assert.ok(realtime.getOnlineTerminalIds().has('POS-MAIN'));
  assert.ok(realtime.getOnlineTerminalIds().has('POS-02'));

  // Trigger a sale from POS-MAIN and verify POS-02 receives live sale:created event
  const prod = await svc.createProduct(db, admin, {
    name_fr: 'Eau 1.5L',
    name_ar: 'ماء 1.5 لتر',
    unit_barcode: '613555001',
    purchase_price_cents: 2500,
    unit_selling_price_cents: 4000,
    initial_stock_qty: 10,
  });
  await svc.openCashSession(db, admin, { opening_cash_cents: 5000 }, { terminalId: 'POS-MAIN', terminalName: 'Caisse 1' });

  const saleRes = await fetch(`http://127.0.0.1:${port}/api/sales`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Terminal-Id': 'POS-MAIN',
      'X-Terminal-Name': 'Caisse 1',
    },
    body: JSON.stringify({
      items: [{ product_id: prod.id, qty: 1, is_pack: false }],
      amount_received_cents: 4000,
    }),
  });
  assert.equal(saleRes.status, 201);

  await new Promise((r) => setTimeout(r, 80));
  assert.ok(c2.messages.some((m) => m.event === 'sale:created' && m.terminalId === 'POS-MAIN'));
});

test('OmniPOS /api/database/config and /api/database/test enforce setup-or-admin RBAC and input validation', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-dbroutes-'));
  const dbPath = path.join(tmpDir, 'dbroutes.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1) Before initial setup, /database/config is accessible without auth so admin can link existing LAN PostgreSQL on install
  const preSetupRes = await fetch(`http://127.0.0.1:${port}/api/database/config`);
  assert.equal(preSetupRes.status, 200);
  const preSetupJson = (await preSetupRes.json()) as { activeEngine: string; config: { engine: string } };
  assert.equal(preSetupJson.activeEngine, 'sqlite');
  assert.equal(preSetupJson.config.engine, 'sqlite');

  // 2) Once admin is bootstrapped, unauthenticated -> 401, cashier -> 403, admin -> 200
  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin DB',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier_db',
    full_name: 'Cashier DB',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const adminToken = createAuthToken(admin);
  const cashierToken = createAuthToken(cashier);

  const unauthAfter = await fetch(`http://127.0.0.1:${port}/api/database/config`);
  assert.equal(unauthAfter.status, 401);

  const cashierRes = await fetch(`http://127.0.0.1:${port}/api/database/config`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashierRes.status, 403);

  const adminRes = await fetch(`http://127.0.0.1:${port}/api/database/config`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminRes.status, 200);

  // Invalid port validation returns 400
  const badPortRes = await fetch(`http://127.0.0.1:${port}/api/database/test`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ host: '192.168.1.50', port: 99999, database: 'omnipos', user: 'postgres' }),
  });
  assert.equal(badPortRes.status, 400);

  // Translations completeness for Postgres + LAN network UI
  assert.ok(translations.ar.database.title.length > 0);
  assert.ok(translations.fr.database.title.length > 0);
  assert.ok(translations.ar.network.title.length > 0);
  assert.ok(translations.fr.network.title.length > 0);

  // Strict PostgreSQL GROUP BY compliance: si.product_id must be aggregated when grouping by COALESCE(CAST(...))
  const posSvcSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'services', 'posService.ts'), 'utf8');
  assert.equal(posSvcSrc.includes('COALESCE(si.product_id, -MIN(si.id))'), false);
  assert.equal(posSvcSrc.includes('COALESCE(MAX(si.product_id), -MIN(si.id))'), true);
});

test('OmniPOS Admin-only Dashboard (full-day + per-register stats) and Admin-only Cash Session Closing RBAC', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken, hasPermission } = await import('../server/security.ts');

  // 1) Role permission matrix checks
  assert.equal(hasPermission('admin', 'dashboard.view'), true);
  assert.equal(hasPermission('admin', 'cash.close'), true);
  assert.equal(hasPermission('admin', 'cash.history'), true);
  assert.equal(hasPermission('manager', 'dashboard.view'), false);
  assert.equal(hasPermission('manager', 'cash.close'), false);
  assert.equal(hasPermission('manager', 'cash.history'), false);
  assert.equal(hasPermission('inventory_manager', 'dashboard.view'), false);
  assert.equal(hasPermission('inventory_manager', 'cash.close'), false);
  assert.equal(hasPermission('cashier', 'dashboard.view'), false);
  assert.equal(hasPermission('cashier', 'cash.close'), false);
  assert.equal(hasPermission('cashier', 'cash.history'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-rbac-reg-'));
  const dbPath = path.join(tmpDir, 'rbac.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Owner',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const manager = await svc.createUser(db, admin, {
    username: 'manager1',
    full_name: 'Manager One',
    password: 'StrongPassword123',
    role: 'manager',
  });
  const invMgr = await svc.createUser(db, admin, {
    username: 'inv1',
    full_name: 'Inventory One',
    password: 'StrongPassword123',
    role: 'inventory_manager',
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier_pos',
    full_name: 'Cashier POS',
    password: 'StrongPassword123',
    role: 'cashier',
  });

  const adminToken = createAuthToken(admin);
  const managerToken = createAuthToken(manager);
  const invToken = createAuthToken(invMgr);
  const cashierToken = createAuthToken(cashier);

  const prod = await svc.createProduct(db, admin, {
    name_fr: 'Lait 1L',
    name_ar: 'حليب 1 لتر',
    unit_barcode: '613888001',
    purchase_price_cents: 8000,
    unit_selling_price_cents: 12000, // 120 DA
    min_stock_qty: 2,
    initial_stock_qty: 50,
  });

  const req = async <T = unknown>(
    token: string,
    terminalId: string,
    terminalName: string,
    method: string,
    route: string,
    body?: unknown
  ): Promise<{ status: number; data: T }> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Terminal-Id': terminalId,
        'X-Terminal-Name': encodeURIComponent(terminalName),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  };

  // 2) Dashboard RBAC: only admin gets 200; manager, inventory_manager, cashier get 403
  assert.equal((await req(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today')).status, 200);
  assert.equal((await req(managerToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today')).status, 403);
  assert.equal((await req(invToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today')).status, 403);
  assert.equal((await req(cashierToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today')).status, 403);

  // 3) Open sessions on POS-MAIN (by admin) and POS-02 (by cashier)
  const sMain = await req<{ id: number }>(adminToken, 'POS-MAIN', 'Caisse 1', 'POST', '/cash-sessions/open', {
    opening_cash_cents: 10000,
  });
  assert.equal(sMain.status, 201);

  const sPos02 = await req<{ id: number }>(cashierToken, 'POS-02', 'Caisse 2', 'POST', '/cash-sessions/open', {
    opening_cash_cents: 20000,
  });
  assert.equal(sPos02.status, 201);

  // Sales on both registers: POS-MAIN = 3 * 120 DA = 360 DA; POS-02 = 2 * 120 DA = 240 DA
  assert.equal(
    (
      await req(adminToken, 'POS-MAIN', 'Caisse 1', 'POST', '/sales', {
        items: [{ product_id: prod.id, qty: 3, is_pack: false }],
        amount_received_cents: 36000,
      })
    ).status,
    201
  );
  assert.equal(
    (
      await req(cashierToken, 'POS-02', 'Caisse 2', 'POST', '/sales', {
        items: [{ product_id: prod.id, qty: 2, is_pack: false }],
        amount_received_cents: 24000,
      })
    ).status,
    201
  );
  // Expense on POS-02 (recorded by admin/manager with expenses.manage on POS-02): 40 DA
  assert.equal(
    (
      await req(adminToken, 'POS-02', 'Caisse 2', 'POST', '/expenses', {
        category: 'transport',
        amount_cents: 4000,
        description: 'Sachets POS-02',
        deduct_from_cash_register: true,
      })
    ).status,
    201
  );

  // 4) Dashboard full-day (ALL) + per-register breakdown + individual register filter
  const dashAllToday = await req<{
    terminalId: string;
    openSessionsCount: number;
    expectedCashTotalCents: number;
    kpis: Record<string, number>;
    terminalStats: Array<{
      terminal_id: string;
      terminal_name: string;
      activeSession: { id: number; expected_cash_cents: number } | null;
      today: {
        total_sales_cents: number;
        net_sales_cents: number;
        gross_profit_cents: number;
        total_expenses_cents: number;
        sales_count: number;
      };
    }>;
  }>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today');
  assert.equal(dashAllToday.status, 200);
  assert.equal(dashAllToday.data.terminalId, 'ALL');
  assert.equal(dashAllToday.data.openSessionsCount, 2);
  // POS-MAIN expected: 10000 + 36000 = 46000; POS-02 expected: 20000 + 24000 - 4000 = 40000 -> total 86000
  assert.equal(dashAllToday.data.expectedCashTotalCents, 86000);
  assert.equal(dashAllToday.data.kpis.total_sales_cents, 60000);
  assert.equal(dashAllToday.data.kpis.net_sales_cents, 60000);
  assert.equal(dashAllToday.data.kpis.cogs_cents, 40000); // 5 * 80 DA
  assert.equal(dashAllToday.data.kpis.gross_profit_cents, 20000); // 600 - 400 = 200 DA
  assert.equal(dashAllToday.data.kpis.total_expenses_cents, 4000);
  assert.equal(dashAllToday.data.kpis.sales_count, 2);

  const statMain = dashAllToday.data.terminalStats.find((x) => x.terminal_id === 'POS-MAIN');
  const statPos02 = dashAllToday.data.terminalStats.find((x) => x.terminal_id === 'POS-02');
  assert.ok(statMain);
  assert.ok(statPos02);
  assert.equal(statMain.today.total_sales_cents, 36000);
  assert.equal(statMain.today.gross_profit_cents, 12000);
  assert.equal(statMain.today.sales_count, 1);
  assert.equal(statMain.activeSession?.expected_cash_cents, 46000);

  assert.equal(statPos02.today.total_sales_cents, 24000);
  assert.equal(statPos02.today.gross_profit_cents, 8000);
  assert.equal(statPos02.today.total_expenses_cents, 4000);
  assert.equal(statPos02.today.sales_count, 1);
  assert.equal(statPos02.activeSession?.expected_cash_cents, 40000);

  // Filter dashboard by POS-02 only (today & active session)
  const dashPos02Today = await req<{
    terminalId: string;
    kpis: Record<string, number>;
    recentSales: Array<{ terminal_id?: string }>;
  }>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=today&terminalId=POS-02');
  assert.equal(dashPos02Today.status, 200);
  assert.equal(dashPos02Today.data.terminalId, 'POS-02');
  assert.equal(dashPos02Today.data.kpis.total_sales_cents, 24000);
  assert.equal(dashPos02Today.data.kpis.total_expenses_cents, 4000);
  assert.equal(dashPos02Today.data.recentSales.length, 1);
  assert.equal(dashPos02Today.data.recentSales[0].terminal_id, 'POS-02');

  const dashPos02Session = await req<{
    terminalId: string;
    activeCashSession: { id: number; terminal_id: string } | null;
    openSessions: Array<{ id: number; terminal_id: string }>;
    kpis: Record<string, number>;
  }>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=session&terminalId=POS-02');
  assert.equal(dashPos02Session.status, 200);
  assert.equal(dashPos02Session.data.activeCashSession?.id, sPos02.data.id);
  assert.equal(dashPos02Session.data.kpis.total_sales_cents, 24000);
  assert.equal(dashPos02Session.data.openSessions.length, 2);

  // Select a specific open session opened on another device via sessionId
  const dashBySessionId = await req<{
    terminalId: string;
    selectedSessionId: number | null;
    activeCashSession: { id: number; terminal_id: string; user_name_snapshot: string } | null;
    kpis: Record<string, number>;
  }>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', `/dashboard?mode=session&sessionId=${sPos02.data.id}`);
  assert.equal(dashBySessionId.status, 200);
  assert.equal(dashBySessionId.data.selectedSessionId, sPos02.data.id);
  assert.equal(dashBySessionId.data.activeCashSession?.id, sPos02.data.id);
  assert.equal(dashBySessionId.data.activeCashSession?.terminal_id, 'POS-02');
  assert.equal(dashBySessionId.data.activeCashSession?.user_name_snapshot, 'Cashier POS');
  assert.equal(dashBySessionId.data.kpis.total_sales_cents, 24000);
  assert.equal(dashBySessionId.data.kpis.total_expenses_cents, 4000);

  // Aggregate all open sessions across all devices in session mode
  const dashAllSessions = await req<{
    terminalId: string;
    openSessionsCount: number;
    kpis: Record<string, number>;
  }>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/dashboard?mode=session&terminalId=ALL');
  assert.equal(dashAllSessions.status, 200);
  assert.equal(dashAllSessions.data.terminalId, 'ALL');
  assert.equal(dashAllSessions.data.openSessionsCount, 2);
  assert.equal(dashAllSessions.data.kpis.total_sales_cents, 60000);
  assert.equal(dashAllSessions.data.kpis.total_expenses_cents, 4000);

  // Verify PostgreSQL GROUP BY safety (never use parameterized COALESCE(cs.terminal_id, ?) in GROUP BY)
  const posSvcSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'services', 'posService.ts'), 'utf8');
  assert.equal(posSvcSrc.includes('GROUP BY COALESCE(cs.terminal_id, ?)'), false);
  assert.equal(posSvcSrc.includes('GROUP BY cs.terminal_id'), true);

  // 5) Cash session access & closing RBAC:
  // cashier & manager CANNOT view active-all, CANNOT view history, and CANNOT close any session
  assert.equal((await req(cashierToken, 'POS-02', 'Caisse 2', 'GET', '/cash-sessions/active-all')).status, 403);
  assert.equal((await req(managerToken, 'POS-MAIN', 'Caisse 1', 'GET', '/cash-sessions/active-all')).status, 403);
  assert.equal((await req(cashierToken, 'POS-02', 'Caisse 2', 'GET', '/cash-sessions')).status, 403);
  assert.equal((await req(managerToken, 'POS-MAIN', 'Caisse 1', 'GET', '/cash-sessions')).status, 403);

  assert.equal(
    (
      await req(cashierToken, 'POS-02', 'Caisse 2', 'POST', `/cash-sessions/${sPos02.data.id}/close`, {
        actual_cash_cents: 40000,
      })
    ).status,
    403
  );
  assert.equal(
    (
      await req(managerToken, 'POS-MAIN', 'Caisse 1', 'POST', `/cash-sessions/${sPos02.data.id}/close`, {
        actual_cash_cents: 40000,
      })
    ).status,
    403
  );

  // Admin CAN access active-all, history, and close POS-02's session even while connecting from POS-MAIN
  const adminAllActive = await req<Array<{ id: number }>>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'GET',
    '/cash-sessions/active-all'
  );
  assert.equal(adminAllActive.status, 200);
  assert.equal(adminAllActive.data.length, 2);

  const adminHistory = await req<Array<{ id: number }>>(adminToken, 'POS-MAIN', 'Caisse 1', 'GET', '/cash-sessions');
  assert.equal(adminHistory.status, 200);
  assert.equal(adminHistory.data.length, 2);

  const adminClosePos02 = await req<{ id: number; status: string; difference_cents: number }>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'POST',
    `/cash-sessions/${sPos02.data.id}/close`,
    { actual_cash_cents: 40000, notes: 'Closed remotely by Admin' }
  );
  assert.equal(adminClosePos02.status, 200);
  assert.equal(adminClosePos02.data.id, sPos02.data.id);
  assert.equal(adminClosePos02.data.status, 'closed');
  assert.equal(adminClosePos02.data.difference_cents, 0);

  // POS-MAIN session remains open and active-all now lists only 1 open session
  const adminAllActiveAfter = await req<Array<{ id: number; terminal_id: string }>>(
    adminToken,
    'POS-MAIN',
    'Caisse 1',
    'GET',
    '/cash-sessions/active-all'
  );
  assert.equal(adminAllActiveAfter.status, 200);
  assert.equal(adminAllActiveAfter.data.length, 1);
  assert.equal(adminAllActiveAfter.data[0].terminal_id, 'POS-MAIN');
});



