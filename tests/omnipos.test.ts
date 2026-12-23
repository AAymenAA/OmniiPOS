import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, verifyDatabaseIntegrity } from '../server/db.ts';
import { hasPermission, verifyPassword } from '../server/security.ts';
import * as svc from '../server/services/posService.ts';
import { translations } from '../src/i18n/translations.ts';
import type { User } from '../src/types/omnipos.ts';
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
  // Net Sales: 3610 - 160 (returns) = 3450 DA = 345000 cents (expenses and purchases do NOT reduce net sales)
  assert.equal(dash.kpis.net_sales_cents, 345000);
  assert.equal(dash.kpis.total_purchase_cost_cents, 100000);
  assert.equal(dash.kpis.paid_purchase_cost_cents, 50000);
  assert.equal(dash.kpis.total_expenses_cents, 30000);
  // COGS: (25 * 100 + 1.5 * 200 + 2 * 10) - (1 * 100 sellable return) = (2500 + 300 + 20) - 100 = 2720 DA = 272000 cents
  assert.equal(dash.kpis.cogs_cents, 272000);
  // Gross Profit: (3610 - 160) - 2720 = 730 DA = 73000 cents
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

  // Paying more than remaining supplier balance must be rejected
  await assert.rejects(
    () =>
      svc.recordSupplierPayment(ctx.db, admin, {
        supplier_id: supplier.id,
        amount_cents: 25000,
        pay_from_cash_register: false,
        notes: 'Avance fournisseur excessive',
      }),
    /exceeds supplier current balance/i
  );

  // Record a new 250 DA unpaid purchase invoice, then pay it via Expenses -> supplier_payment (excluded from expenses)
  await svc.createPurchaseInvoice(ctx.db, admin, {
    supplier_id: supplier.id,
    supplier_ref: 'BL-2026-002',
    paid_cents: 0,
    pay_from_cash_register: false,
    items: [{ product_id: bread.id, qty: 25, unit_cost_cents: 1000 }],
  });

  await svc.createExpense(ctx.db, admin, {
    category: 'supplier_payment',
    supplier_id: supplier.id,
    amount_cents: 25000,
    description: 'Règlement BL-2026-002',
    deduct_from_cash_register: false,
  });

  const dashAfterSupPay = await svc.getDashboardMetrics(ctx.db);
  assert.equal(dashAfterSupPay.kpis.total_sales_cents, 361000); // full gross sales unaffected by expenses/purchases
  assert.equal(dashAfterSupPay.kpis.paid_purchase_cost_cents, 125000); // 500 + 500 + 250 = 1250 DA
  assert.equal(dashAfterSupPay.kpis.total_expenses_cents, 30000); // unchanged at 300 DA
  assert.equal(dashAfterSupPay.kpis.net_sales_cents, 345000); // unchanged: 3610 - 160 = 3450 DA (expenses & supplier payments excluded)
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  assert.equal(dashS1.kpis.net_sales_cents, 45000); // 600 - 150 (returns) = 450 DA (expenses excluded)
  assert.equal(dashS1.kpis.cogs_cents, 30000); // 4*100 - 1*100 = 300 DA
  assert.equal(dashS1.kpis.gross_profit_cents, 15000); // (600 - 150) - 300 = 150 DA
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
    { name: 'server.jsc', content: 'MOCK_V8_BYTECODE_PAYLOAD' },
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
  assert.equal(fs.existsSync(path.join(liveAppDir, 'server.jsc')), true);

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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  const { createLanCorsMiddleware, isAllowedLanOrigin } = await import('../server.ts');

  // 1) LAN CORS origin checks
  assert.equal(isAllowedLanOrigin('http://192.168.1.50:3000'), true);
  assert.equal(isAllowedLanOrigin('http://10.0.0.15:3000'), true);
  assert.equal(isAllowedLanOrigin('http://172.16.4.10:3000'), true);
  assert.equal(isAllowedLanOrigin('http://169.254.12.34:3000'), true);
  assert.equal(isAllowedLanOrigin('http://100.110.65.11:3000'), true);
  assert.equal(isAllowedLanOrigin('http://100.128.0.1:3000'), false);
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
  app.use('/api', createLanCorsMiddleware(dbPath));
  app.use(express.json());
  const server = http.createServer(app);
  const realtime = createRealtimeHub(server);
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, realtime }));

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  // Verify LAN CORS preflight (including Private Network Access & PATCH)
  const preflightRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://127.0.0.1:54321',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,accept-language,x-terminal-id,x-terminal-name',
      'Access-Control-Request-Private-Network': 'true',
    },
  });
  assert.equal(preflightRes.status, 204);
  assert.equal(preflightRes.headers.get('access-control-allow-origin'), 'http://127.0.0.1:54321');
  assert.equal(preflightRes.headers.get('access-control-allow-private-network'), 'true');
  assert.match(preflightRes.headers.get('access-control-allow-methods') || '', /\bPATCH\b/);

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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  assert.equal(dashAllToday.data.kpis.net_sales_cents, 60000); // 600 - 0 (returns) = 600 DA (expense excluded)
  assert.equal(dashAllToday.data.kpis.cogs_cents, 40000); // 5 * 80 DA
  assert.equal(dashAllToday.data.kpis.gross_profit_cents, 20000); // 600 - 400 = 200 DA
  assert.equal(dashAllToday.data.kpis.total_expenses_cents, 4000);
  assert.equal(dashAllToday.data.kpis.sales_count, 2);

  const statMain = dashAllToday.data.terminalStats.find((x) => x.terminal_id === 'POS-MAIN');
  const statPos02 = dashAllToday.data.terminalStats.find((x) => x.terminal_id === 'POS-02');
  assert.ok(statMain);
  assert.ok(statPos02);
  assert.equal(statMain.today.total_sales_cents, 36000);
  assert.equal(statMain.today.net_sales_cents, 36000);
  assert.equal(statMain.today.gross_profit_cents, 12000);
  assert.equal(statMain.today.sales_count, 1);
  assert.equal(statMain.activeSession?.expected_cash_cents, 46000);

  assert.equal(statPos02.today.total_sales_cents, 24000);
  assert.equal(statPos02.today.net_sales_cents, 24000); // 240 - 0 (returns) = 240 DA (expense excluded)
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

test('OmniPOS Company Admin Console: independent auth, token isolation, LAN server config, and connected device management', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { WebSocket } = await import('ws');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createRealtimeHub } = await import('../server/realtime.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { getConfiguredOriginHosts } = await import('../server/serverConfig.ts');
  const { isAllowedLanOrigin } = await import('../server.ts');

  const prevEnvUser = process.env.OMNIPOS_COMPANY_ADMIN_USER;
  const prevEnvPass = process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD;
  delete process.env.OMNIPOS_COMPANY_ADMIN_USER;
  delete process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-company-admin-'));
  const dbPath = path.join(tmpDir, 'company.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);

  const app = express();
  app.use(express.json());
  const httpServer = http.createServer(app);
  const realtime = createRealtimeHub(httpServer);
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, realtime, port: 3000 }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as { port: number }).port;

  t.after(async () => {
    if (prevEnvUser === undefined) delete process.env.OMNIPOS_COMPANY_ADMIN_USER;
    else process.env.OMNIPOS_COMPANY_ADMIN_USER = prevEnvUser;
    if (prevEnvPass === undefined) delete process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD;
    else process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD = prevEnvPass;

    realtime.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const apiReq = async <T = unknown>(
    token: string | null,
    method: string,
    urlPath: string,
    body?: unknown,
    terminalId = 'POS-MAIN',
    terminalName = 'Caisse 1'
  ): Promise<{ status: number; data: T }> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Terminal-Id': terminalId,
      'X-Terminal-Name': encodeURIComponent(terminalName),
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`http://127.0.0.1:${port}/api${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  };

  // Bootstrap regular store admin and cashier
  const storeAdmin = await svc.bootstrapAdmin(db, {
    username: 'storeadmin',
    full_name: 'Store Owner',
    password: 'StorePassword123',
    seed_catalog: false,
  });
  const storeCashier = await svc.createUser(db, storeAdmin, {
    username: 'cashier_lan',
    full_name: 'Cashier LAN',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const storeAdminToken = createAuthToken(storeAdmin);
  const storeCashierToken = createAuthToken(storeCashier);

  // 1) Initial status requires claim; login fails cleanly before claim
  const statusBefore = await apiReq<{ needsClaim: boolean; envManaged: boolean }>(
    null,
    'GET',
    '/company-admin/status'
  );
  assert.equal(statusBefore.status, 200);
  assert.equal(statusBefore.data.needsClaim, true);
  assert.equal(statusBefore.data.envManaged, false);

  const loginBeforeClaim = await apiReq(null, 'POST', '/company-admin/login', {
    username: 'omnipos_admin',
    password: 'CompanySecret123',
  });
  assert.equal(loginBeforeClaim.status, 409);

  // Weak password rejected on claim
  const weakClaim = await apiReq(null, 'POST', '/company-admin/claim', {
    username: 'omnipos_admin',
    password: '123',
  });
  assert.equal(weakClaim.status, 400);

  // Claim succeeds once; duplicate claim fails with 409
  const claimed = await apiReq<{ token: string; admin: { username: string; role: string } }>(
    null,
    'POST',
    '/company-admin/claim',
    { username: 'omnipos_admin', password: 'CompanySecret123' }
  );
  assert.equal(claimed.status, 201);
  assert.equal(claimed.data.admin.username, 'omnipos_admin');
  assert.equal(claimed.data.admin.role, 'company_admin');
  assert.ok(claimed.data.token.length > 20);

  const duplicateClaim = await apiReq(null, 'POST', '/company-admin/claim', {
    username: 'other_admin',
    password: 'AnotherSecret123',
  });
  assert.equal(duplicateClaim.status, 409);

  // Login succeeds with valid password and fails with wrong password
  const badLogin = await apiReq(null, 'POST', '/company-admin/login', {
    username: 'omnipos_admin',
    password: 'WrongPassword123',
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await apiReq<{ token: string; admin: { username: string } }>(
    null,
    'POST',
    '/company-admin/login',
    { username: 'omnipos_admin', password: 'CompanySecret123' }
  );
  assert.equal(goodLogin.status, 200);
  const companyToken = goodLogin.data.token;

  // 2) Strict token isolation: store tokens CANNOT access /api/company-admin/*, and company token CANNOT access store POS routes
  assert.equal((await apiReq(storeAdminToken, 'GET', '/company-admin/overview')).status, 401);
  assert.equal((await apiReq(storeCashierToken, 'GET', '/company-admin/overview')).status, 401);
  assert.equal((await apiReq(companyToken, 'GET', '/dashboard')).status, 401);
  assert.equal((await apiReq(companyToken, 'GET', '/settings')).status, 401);

  // 3) Server & LAN configuration + CORS allowlist integration
  const updateServerCfg = await apiReq<{
    nodeRole: string;
    publicServerIp: string;
    bindHost: string;
    port: number;
    targetServerUrl: string;
  }>(companyToken, 'PUT', '/company-admin/server-config', {
    nodeRole: 'server',
    publicServerIp: 'pos-master.company.lan',
    bindHost: '0.0.0.0',
    port: 3050,
    targetServerUrl: 'http://pos-master.company.lan:3050',
    notes: 'Main server PC in backoffice',
  });
  assert.equal(updateServerCfg.status, 200);
  assert.equal(updateServerCfg.data.nodeRole, 'server');
  assert.equal(updateServerCfg.data.publicServerIp, 'pos-master.company.lan');
  assert.equal(updateServerCfg.data.port, 3050);

  const configuredHosts = getConfiguredOriginHosts(dbPath);
  assert.equal(configuredHosts.has('pos-master.company.lan'), true);
  assert.equal(isAllowedLanOrigin('http://pos-master.company.lan:3050', configuredHosts), true);
  assert.equal(isAllowedLanOrigin('https://evil.example.com', configuredHosts), false);

  // 4) Device / Terminal management + Live WebSocket connection & disconnect
  const createdDevice = await apiReq<{
    id: number;
    terminal_code: string;
    name: string;
    ip_address: string;
    device_role: string;
    is_active: number;
  }>(companyToken, 'POST', '/company-admin/terminals', {
    terminal_code: 'POS-COUNTER-02',
    name: 'Client PC Caisse 2',
    ip_address: '192.168.1.42',
    device_role: 'client',
  });
  assert.equal(createdDevice.status, 201);
  assert.equal(createdDevice.data.terminal_code, 'POS-COUNTER-02');
  assert.equal(createdDevice.data.device_role, 'client');

  // Connect live WebSocket client pretending to be POS-COUNTER-02
  const wsClient = new WebSocket(
    `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(storeCashierToken)}&terminalId=POS-COUNTER-02&terminalName=Client%20PC%20Caisse%202`
  );
  await new Promise<void>((resolve, reject) => {
    wsClient.once('open', () => resolve());
    wsClient.once('error', reject);
  });
  // Give server a tick to register client metadata
  await new Promise((r) => setTimeout(r, 40));

  const overviewOnline = await apiReq<{
    wsClients: number;
    onlineClients: Array<{ terminalId: string; username: string }>;
    terminals: Array<{ terminal_code: string; online?: boolean; device_role: string }>;
  }>(companyToken, 'GET', '/company-admin/overview');
  assert.equal(overviewOnline.status, 200);
  assert.equal(overviewOnline.data.wsClients, 1);
  assert.equal(
    overviewOnline.data.onlineClients.some(
      (c) => c.terminalId === 'POS-COUNTER-02' && c.username === 'cashier_lan'
    ),
    true
  );
  const posCounterEntry = overviewOnline.data.terminals.find((x) => x.terminal_code === 'POS-COUNTER-02');
  assert.equal(posCounterEntry?.online, true);

  // Disconnect live WebSocket from Company Admin Console
  const wsClosedPromise = new Promise<number>((resolve) => {
    wsClient.once('close', (code) => resolve(code));
  });
  const disconnectRes = await apiReq<{ disconnected: number }>(
    companyToken,
    'POST',
    `/company-admin/terminals/${createdDevice.data.id}/disconnect`
  );
  assert.equal(disconnectRes.status, 200);
  assert.equal(disconnectRes.data.disconnected, 1);
  const closeCode = await wsClosedPromise;
  assert.equal(closeCode, 4001);

  // Open a cash session on POS-COUNTER-02; deleting terminal must be blocked until closed
  const openedSession = await apiReq<{ id: number }>(
    storeCashierToken,
    'POST',
    '/cash-sessions/open',
    { opening_balance_cents: 10000 },
    'POS-COUNTER-02',
    'Client PC Caisse 2'
  );
  assert.equal(openedSession.status, 201);

  const deleteBlocked = await apiReq<{ code: string }>(
    companyToken,
    'DELETE',
    `/company-admin/terminals/${createdDevice.data.id}`
  );
  assert.equal(deleteBlocked.status, 400);
  assert.equal(deleteBlocked.data.code, 'TERMINAL_HAS_OPEN_SESSION');

  // Close cash session as store admin, then Company Admin can delete the terminal
  const closedSession = await apiReq(
    storeAdminToken,
    'POST',
    `/cash-sessions/${openedSession.data.id}/close`,
    { actual_cash_cents: 10000 },
    'POS-MAIN',
    'Caisse 1'
  );
  assert.equal(closedSession.status, 200);

  const deleteOk = await apiReq<{ deleted: boolean }>(
    companyToken,
    'DELETE',
    `/company-admin/terminals/${createdDevice.data.id}`
  );
  assert.equal(deleteOk.status, 200);
  assert.equal(deleteOk.data.deleted, true);

  // 4b) Store Admin password access & reset via Company Admin Portal
  assert.equal((await apiReq(storeAdminToken, 'GET', '/company-admin/store-admins')).status, 401);
  assert.equal((await apiReq(storeCashierToken, 'GET', '/company-admin/store-admins')).status, 401);

  const storeAdminsRes = await apiReq<Array<{ id: number; username: string; role: string; password_hash?: string }>>(
    companyToken,
    'GET',
    '/company-admin/store-admins'
  );
  assert.equal(storeAdminsRes.status, 200);
  assert.equal(storeAdminsRes.data.length, 1);
  assert.equal(storeAdminsRes.data[0].username, 'storeadmin');
  assert.equal(storeAdminsRes.data[0].role, 'admin');
  assert.equal(storeAdminsRes.data[0].password_hash, undefined);

  // Cannot reset non-admin cashier password or set weak password
  const resetCashierForbidden = await apiReq(
    companyToken,
    'POST',
    `/company-admin/store-admins/${storeCashier.id}/reset-password`,
    { newPassword: 'NewStorePassword99' }
  );
  assert.equal(resetCashierForbidden.status, 403);

  const resetWeak = await apiReq(
    companyToken,
    'POST',
    `/company-admin/store-admins/${storeAdmin.id}/reset-password`,
    { newPassword: '123' }
  );
  assert.equal(resetWeak.status, 400);

  // Reset store admin password cleanly and verify login + audit log
  const resetOk = await apiReq<{ user: { id: number; username: string; is_active: number } }>(
    companyToken,
    'POST',
    `/company-admin/store-admins/${storeAdmin.id}/reset-password`,
    { newPassword: 'RecoveredAdminPass#2026', reactivate: true }
  );
  assert.equal(resetOk.status, 200);
  assert.equal(resetOk.data.user.username, 'storeadmin');
  assert.equal(resetOk.data.user.is_active, 1);

  const oldStoreLogin = await apiReq(null, 'POST', '/auth/login', {
    username: 'storeadmin',
    password: 'StorePassword123',
  });
  assert.equal(oldStoreLogin.status, 401);

  const newStoreLogin = await apiReq<{ token: string; user: { username: string; role: string } }>(
    null,
    'POST',
    '/auth/login',
    { username: 'storeadmin', password: 'RecoveredAdminPass#2026' }
  );
  assert.equal(newStoreLogin.status, 200);
  assert.equal(newStoreLogin.data.user.username, 'storeadmin');
  assert.equal(newStoreLogin.data.user.role, 'admin');

  const resetAudit = await db.get<{ action: string; details_json: string | null }>(
    "SELECT action, details_json FROM audit_logs WHERE action = 'COMPANY_ADMIN_RESET_STORE_ADMIN_PASSWORD' ORDER BY id DESC LIMIT 1"
  );
  assert.ok(resetAudit);
  assert.equal((resetAudit.details_json || '').includes('RecoveredAdminPass#2026'), false);

  // 5) Environment variable override mode for Company Admin
  process.env.OMNIPOS_COMPANY_ADMIN_USER = 'superdev';
  process.env.OMNIPOS_COMPANY_ADMIN_PASSWORD = 'EnvOverridePassword99';
  const envStatus = await apiReq<{ envManaged: boolean; needsClaim: boolean }>(
    null,
    'GET',
    '/company-admin/status'
  );
  assert.equal(envStatus.status, 200);
  assert.equal(envStatus.data.envManaged, true);
  assert.equal(envStatus.data.needsClaim, false);

  const envLogin = await apiReq<{ admin: { username: string; envManaged: boolean } }>(
    null,
    'POST',
    '/company-admin/login',
    { username: 'superdev', password: 'EnvOverridePassword99' }
  );
  assert.equal(envLogin.status, 200);
  assert.equal(envLogin.data.admin.username, 'superdev');
  assert.equal(envLogin.data.admin.envManaged, true);

  // 6) Verify Store POS screens no longer expose NetworkConfigModal or DatabaseConfigModal and have translations
  const authSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'AuthScreen.tsx'), 'utf8');
  const layoutSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Layout.tsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'SettingsPage.tsx'), 'utf8');
  assert.equal(authSrc.includes('NetworkConfigModal'), false);
  assert.equal(authSrc.includes('DatabaseConfigModal'), false);
  assert.equal(layoutSrc.includes('NetworkConfigModal'), false);
  assert.equal(settingsSrc.includes('NetworkConfigModal'), false);
  assert.equal(settingsSrc.includes('DatabaseConfigModal'), false);
  assert.ok(translations.ar.companyAdmin.portalTitle.length > 0);
  assert.ok(translations.fr.companyAdmin.portalTitle.length > 0);
  assert.ok(translations.ar.companyAdmin.entryLink.length > 0);
  assert.ok(translations.fr.companyAdmin.entryLink.length > 0);
  assert.ok(translations.ar.companyAdmin.storeAdminsTitle.length > 0);
  assert.ok(translations.fr.companyAdmin.storeAdminsTitle.length > 0);
});

test('OmniPOS Session Refresh: 1-minute token expiry, 401 auto-refresh, single-flight concurrency, cart preservation on failure, and sale deduplication', async (t) => {
  const prevTtlEnv = process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS;
  process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS = '60000'; // 1-minute Access Token validity

  const express = (await import('express')).default;
  const http = await import('node:http');
  const { createApiRouter } = await import('../server/routes.ts');
  const {
    createAuthToken,
    verifyAuthToken,
    DEFAULT_ACCESS_TOKEN_TTL_MS,
    getAccessTokenTtlMs,
  } = await import('../server/security.ts');
  const { persistNetworkConfig } = await import('../src/utils/networkConfig.ts');
  const {
    apiRequest,
    configureApiAuthHandlers,
    getApiToken,
    getRefreshToken,
    setSessionTokens,
  } = await import('../src/services/api.ts');
  const {
    getActiveCartStorageKey,
    loadActiveCart,
    saveActiveCart,
  } = await import('../src/utils/posCart.ts');
  const {
    getHeldInvoicesStorageKey,
    holdCartToQueue,
    loadHeldInvoices,
    saveHeldInvoices,
  } = await import('../src/utils/posQueue.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-refresh-'));
  const dbPath = path.join(tmpDir, 'omnipos.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  const app = express();
  app.use(express.json());

  let refreshEndpointHits = 0;
  let salesPostHits = 0;
  app.use('/api', (req, _res, next) => {
    if (req.method === 'POST' && req.path === '/auth/refresh') {
      refreshEndpointHits += 1;
    }
    if (req.method === 'POST' && req.path === '/sales') {
      salesPostHits += 1;
    }
    next();
  });
  app.use('/api', createApiRouter({ db, dbPath, backupDir }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Minimal localStorage polyfill on globalThis.window for testing PosCart persistence in Node
  const memStore = new Map<string, string>();
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => memStore.set(k, v),
      removeItem: (k: string) => memStore.delete(k),
    },
  };

  t.after(async () => {
    t.mock.timers.reset();
    configureApiAuthHandlers({});
    setSessionTokens(null, null);
    if (prevWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
    if (prevTtlEnv === undefined) {
      delete process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS;
    } else {
      process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS = prevTtlEnv;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await persistNetworkConfig({
    mode: 'client',
    serverUrl: baseUrl,
    terminalId: 'POS-TEST-01',
    terminalName: 'Caisse Test 1',
  });

  // 1) Verify 1-minute Access Token TTL is active and strictly expires at 60s
  t.mock.timers.enable({ apis: ['Date'], now: 1_770_000_000_000 });
  assert.equal(getAccessTokenTtlMs(), 60_000);
  assert.equal(DEFAULT_ACCESS_TOKEN_TTL_MS, 1000 * 60 * 15);

  const boot = await apiRequest<{
    user: User;
    token: string;
    refreshToken: string;
  }>('/setup/bootstrap', {
    method: 'POST',
    body: JSON.stringify({
      username: 'admin1m',
      full_name: 'Admin 1m',
      password: 'Password123',
      store_name: 'Shop 1m',
      default_language: 'ar',
      seed_catalog: false,
    }),
  });
  assert.ok(boot.token);
  assert.ok(boot.refreshToken);

  const decodedPayload = verifyAuthToken(boot.token);
  assert.ok(decodedPayload);
  assert.equal(decodedPayload.exp - Date.now(), 60_000);

  // Save credentials & seed product + open cash session
  setSessionTokens(boot.token, boot.refreshToken);
  const product = await svc.createProduct(db, boot.user, {
    name_fr: 'Eau Minerale',
    name_ar: 'ماء معدني',
    unit_barcode: '6130999001',
    purchase_price_cents: 2500,
    unit_selling_price_cents: 4000,
    initial_stock_qty: 20,
  });
  await svc.openCashSession(
    db,
    boot.user,
    { opening_cash_cents: 50000 },
    { terminalId: 'POS-TEST-01', terminalName: 'Caisse Test 1' }
  );

  // Still valid at 59 seconds
  t.mock.timers.tick(59_000);
  const beforeExpiryRes = await apiRequest<Array<{ id: number }>>('/products?active=true');
  assert.equal(beforeExpiryRes.length, 1);

  // Advance +2s (total 61s): 1-minute Access Token must now be strictly expired (401 INVALID_TOKEN)
  t.mock.timers.tick(2_000);
  assert.equal(verifyAuthToken(boot.token), null);

  const rawExpiredRes = await fetch(`${baseUrl}/api/products?active=true`, {
    headers: { Authorization: `Bearer ${boot.token}` },
  });
  assert.equal(rawExpiredRes.status, 401);
  const rawExpiredJson = (await rawExpiredRes.json()) as { code?: string };
  assert.equal(rawExpiredJson.code, 'INVALID_TOKEN');

  const expiredToken = boot.token;

  // 3) Simulate Access Token expiration on client + 6 concurrent 401 requests -> SINGLE refresh call!
  let refreshedCallbackCount = 0;
  let authExpiredCount = 0;
  let lastCallbackToken: string | null = null;
  configureApiAuthHandlers({
    onSessionRefreshed: (session) => {
      refreshedCallbackCount += 1;
      lastCallbackToken = session.token;
    },
    onAuthExpired: () => {
      authExpiredCount += 1;
    },
  });

  setSessionTokens(expiredToken, boot.refreshToken);
  refreshEndpointHits = 0;

  const concurrentResults = await Promise.all([
    apiRequest<Array<{ id: number }>>('/products?active=true'),
    apiRequest<{ session: { id: number } | null }>('/cash-sessions/active'),
    apiRequest<{ store_name: string }>('/settings'),
    apiRequest<Array<{ id: number }>>('/sales'),
    apiRequest<Array<{ id: number }>>('/categories'),
    apiRequest<{ user: User }>('/auth/me'),
  ]);

  assert.equal(concurrentResults[0].length, 1);
  assert.ok(concurrentResults[1].session);
  assert.equal(concurrentResults[2].store_name, 'Shop 1m');
  assert.equal(concurrentResults[5].user.username, 'admin1m');
  assert.equal(refreshEndpointHits, 1, '6 concurrent 401s must coalesce into exactly 1 refresh request');
  assert.equal(refreshedCallbackCount, 1);
  assert.equal(authExpiredCount, 0);

  // New token and rotated refresh token must be saved & used automatically
  const rotatedToken1 = getApiToken();
  const rotatedRefresh1 = getRefreshToken();
  assert.ok(rotatedToken1 && rotatedToken1 !== expiredToken);
  assert.ok(rotatedRefresh1 && rotatedRefresh1 !== boot.refreshToken);
  assert.equal(lastCallbackToken, rotatedToken1);

  // Old refresh token is revoked and reuse triggers revocation protection
  const reuseAttempt = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: boot.refreshToken }),
  });
  assert.equal(reuseAttempt.status, 401);
  const reuseJson = (await reuseAttempt.json()) as { code?: string };
  assert.equal(reuseJson.code, 'REFRESH_TOKEN_REVOKED');

  // Re-login cleanly to get a fresh token pair for sale deduplication test
  const loginRes = await apiRequest<{ user: User; token: string; refreshToken: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'admin1m', password: 'Password123' }),
  });
  setSessionTokens(expiredToken, loginRes.refreshToken);

  // 4) Sale retry after 401 refresh AND explicit retry with same idempotency_key must NEVER duplicate sale
  const idempKey = 'sale-retry-test-key-001';
  salesPostHits = 0;
  refreshEndpointHits = 0;

  const sale1 = await apiRequest<{ id: number; invoice_number: string; total_cents: number }>(
    '/sales',
    {
      method: 'POST',
      headers: { 'X-Idempotency-Key': idempKey },
      body: JSON.stringify({
        idempotency_key: idempKey,
        items: [{ product_id: product.id, qty: 3, is_pack: false }],
        amount_received_cents: 12000,
      }),
    }
  );
  assert.equal(refreshEndpointHits, 1);
  assert.equal(salesPostHits, 2); // First hit returned 401 before reaching handler, second hit succeeded
  assert.equal(sale1.total_cents, 12000);

  // Retry exact same sale request with same idempotency key -> returns existing sale, NO duplicate!
  const saleRetry = await apiRequest<{
    id: number;
    invoice_number: string;
    total_cents: number;
    deduplicated?: boolean;
  }>('/sales', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempKey },
    body: JSON.stringify({
      idempotency_key: idempKey,
      items: [{ product_id: product.id, qty: 3, is_pack: false }],
      amount_received_cents: 12000,
    }),
  });
  assert.equal(saleRetry.id, sale1.id);
  assert.equal(saleRetry.invoice_number, sale1.invoice_number);
  assert.equal(saleRetry.deduplicated, true);

  const salesCountRow = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM sales');
  assert.equal(salesCountRow?.cnt, 1, 'Must never create duplicate sale invoice on retry');
  const updatedProd = await db.get<{ stock_qty: number }>('SELECT stock_qty FROM products WHERE id = ?', product.id);
  assert.equal(updatedProd?.stock_qty, 17, 'Stock must be deducted once (20 - 3 = 17)');
  const sessionAfterSale = await svc.getActiveCashSession(db, 'POS-TEST-01');
  assert.equal(sessionAfterSale?.cash_sales_cents, 12000, 'Cash session sales must increment once');

  // 5) Refresh failure -> returns user to login screen WITHOUT losing POS cart or held invoices
  const cartKey = getActiveCartStorageKey(boot.user.id);
  const queueKey = getHeldInvoicesStorageKey(boot.user.id);
  saveActiveCart(cartKey, [
    {
      key: `${product.id}:unit`,
      product,
      isPack: false,
      qty: 2,
      unitPriceCents: product.unit_selling_price_cents,
      barcodeScanned: product.unit_barcode,
    },
  ]);
  const held = holdCartToQueue([], [
    {
      key: `${product.id}:unit`,
      product,
      isPack: false,
      qty: 1,
      unitPriceCents: product.unit_selling_price_cents,
      barcodeScanned: product.unit_barcode,
    },
  ], 'Client A');
  saveHeldInvoices(queueKey, held.queue);

  // Simulate revoked/invalid refresh token + expired access token
  setSessionTokens(expiredToken, 'invalid-or-expired-refresh-token-value');
  await assert.rejects(
    () => apiRequest('/products?active=true'),
    (err: unknown) => (err as { code?: string; status?: number })?.status === 401 && (err as { code?: string })?.code === 'SESSION_EXPIRED'
  );
  assert.equal(authExpiredCount, 1, 'onAuthExpired must fire so AppContext returns user to login screen');
  assert.equal(getApiToken(), null);
  assert.equal(getRefreshToken(), null);

  // Verify cart & held queue survived session expiration cleanly!
  const preservedCart = loadActiveCart(cartKey);
  const preservedQueue = loadHeldInvoices(queueKey);
  assert.equal(preservedCart.length, 1);
  assert.equal(preservedCart[0].qty, 2);
  assert.equal(preservedQueue.length, 1);
  assert.equal(preservedQueue[0].label, 'Client A');

  // 6) Restore original/default Access Token TTL env and verify default value
  delete process.env.OMNIPOS_ACCESS_TOKEN_TTL_MS;
  assert.equal(getAccessTokenTtlMs(), DEFAULT_ACCESS_TOKEN_TTL_MS);
});

test('OmniPOS long-running stability: rotating logger redaction, resource monitor, DB guards, cache pruning, and terminal write throttling', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { EventEmitter } = await import('node:events');
  const { createLogger } = await import('../server/logger.ts');
  const { createResourceMonitor } = await import('../server/resourceMonitor.ts');
  const { attachPoolErrorHandler } = await import('../server/dbClient.ts');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-stability-'));
  const dbPath = path.join(tmpDir, 'stability.db');
  const logDir = path.join(tmpDir, 'logs');
  const backupDir = path.join(tmpDir, 'backups');

  // 1) Rotating logger redacts secrets & rotates bounded files cleanly
  const logger = createLogger({
    logDir,
    fileName: 'omnipos.log',
    maxFileBytes: 64 * 1024,
    maxFiles: 2,
    consoleEnabled: false,
  });
  const logPath = logger.getLogFilePath()!;
  assert.ok(logPath && logPath.startsWith(path.resolve(logDir) + path.sep));

  logger.error('AuthTest', 'Failed connect postgresql://postgres:SuperSecretPass123@192.168.1.50:5432/omnipos', {
    password: 'MyPlainPassword',
    refreshToken: 'secret-refresh-token',
    authorization: 'Bearer abc.def.ghi',
    safeField: 'terminal-01',
  });
  const firstLogContent = fs.readFileSync(logPath, 'utf8');
  assert.ok(!firstLogContent.includes('SuperSecretPass123'));
  assert.ok(!firstLogContent.includes('MyPlainPassword'));
  assert.ok(!firstLogContent.includes('secret-refresh-token'));
  assert.ok(!firstLogContent.includes('abc.def.ghi'));
  assert.ok(firstLogContent.includes('[REDACTED]'));
  assert.ok(firstLogContent.includes('terminal-01'));

  // Force rotation across 64KB cap
  const bigChunk = 'X'.repeat(4096);
  for (let i = 0; i < 22; i += 1) {
    logger.info('LoadTest', `Rotation line ${i}`, { payload: bigChunk });
  }
  assert.ok(fs.existsSync(`${logPath}.1`), 'Log file must rotate when exceeding maxFileBytes');

  // 2) SQLite pragmas & closed-DB safety guard
  const db = createDatabase(dbPath);
  const rawSqlite = db.getRawSqliteDb()!;
  const busyTimeoutRow = rawSqlite.prepare('PRAGMA busy_timeout;').get() as { timeout?: number };
  assert.equal(busyTimeoutRow.timeout, 5000, 'SQLite busy_timeout must be configured to 5000ms');

  // 3) PostgreSQL pool error handler prevents unhandled EventEmitter crash
  const fakePool = new EventEmitter() as unknown as import('pg').Pool;
  attachPoolErrorHandler(fakePool);
  assert.doesNotThrow(() => {
    (fakePool as unknown as import('node:events').EventEmitter).emit(
      'error',
      new Error('Simulated PG idle disconnect')
    );
  });

  // 4) PosCache in-flight barcode deduplication & expired entry pruning
  const cache = new PosCache({ maxMemoryEntries: 100 });
  let barcodeLoaderCalls = 0;
  const barcodeQueries = Array.from({ length: 10 }, () =>
    cache.getProductByBarcode('613999888777', async () => {
      barcodeLoaderCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return null;
    })
  );
  await Promise.all(barcodeQueries);
  assert.equal(barcodeLoaderCalls, 1, 'Concurrent barcode lookups must coalesce via inFlight');
  assert.ok(cache.getStats().memoryEntries >= 1);

  // Inject an expired internal entry and verify pruneExpired cleans it
  (cache as unknown as { memory: { set: (k: string, v: string, ttl?: number) => void } }).memory.set(
    'omnipos:test:expired',
    '"stale"',
    0.001
  );
  await new Promise((r) => setTimeout(r, 20));
  const prunedCount = cache.pruneExpired();
  assert.ok(prunedCount >= 1, 'pruneExpired must sweep stale memory cache entries');

  // 5) Terminal activity write-throttling & immediate cache invalidation on disable
  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Stability Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });

  const t1 = await svc.upsertTerminalActivity(
    db,
    { terminalId: 'POS-THROTTLE', terminalName: 'Caisse Throttle', ipAddress: '192.168.1.40' },
    admin,
    '192.168.1.40'
  );
  assert.equal(t1.terminal_code, 'POS-THROTTLE');

  // Direct external DB change won't even be queried during throttle window unless invalidated
  await db.run("UPDATE terminals SET name = 'DIRECT_DB_TEMP' WHERE id = ?", t1.id);
  const throttledRead = await svc.upsertTerminalActivity(
    db,
    { terminalId: 'POS-THROTTLE', terminalName: 'Caisse Throttle', ipAddress: '192.168.1.40' },
    admin,
    '192.168.1.40'
  );
  assert.equal(throttledRead.name, 'Caisse Throttle', 'Repeated calls within throttle window skip DB write/read');

  // Disabling terminal via updateTerminal MUST invalidate cache immediately
  await svc.updateTerminal(db, admin, t1.id, { is_active: false });
  const afterDisable = await svc.upsertTerminalActivity(
    db,
    { terminalId: 'POS-THROTTLE', terminalName: 'Caisse Throttle', ipAddress: '192.168.1.40' },
    admin,
    '192.168.1.40'
  );
  assert.equal(afterDisable.is_active, 0, 'Disabling terminal must immediately invalidate activity cache');

  // 6) ResourceMonitor snapshot, maintenance (expired refresh token purge + WAL checkpoint), and /api/health
  await db.run(
    `INSERT INTO refresh_tokens (user_id, token_hash, terminal_id, expires_at)
     VALUES (?, ?, ?, ?)`,
    admin.id,
    'expired-hash-001',
    'POS-MAIN',
    '2020-01-01T00:00:00.000Z'
  );
  const monitor = createResourceMonitor({
    getDb: () => db,
    dbPath,
    cache,
    logger,
    enableInterval: false,
  });

  const maint = await monitor.runMaintenance({ forceWalCheckpoint: true });
  assert.equal(maint.expiredRefreshTokensDeleted, 1);
  assert.equal(maint.sqliteWalCheckpointed, true);

  const snapshot = monitor.collectSnapshot();
  assert.ok(snapshot.memory.rssMb > 0);
  assert.ok(snapshot.memory.heapUsedMb > 0);
  assert.equal(snapshot.database.dialect, 'sqlite');

  const app = express();
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, logger, monitor }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    monitor.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = (await healthRes.json()) as {
    ok: boolean;
    dbEngine?: string;
    cache?: unknown;
    resources?: unknown;
    onlineTerminals?: unknown;
  };
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.dbEngine, 'sqlite');
  assert.equal(healthJson.cache, undefined);
  assert.equal(healthJson.resources, undefined);
  assert.equal(healthJson.onlineTerminals, undefined);

  const unauthSysRes = await fetch(`http://127.0.0.1:${port}/api/system/health`);
  assert.equal(unauthSysRes.status, 401);

  const { createAuthToken } = await import('../server/security.ts');
  const adminToken = createAuthToken(admin);
  const sysHealthRes = await fetch(`http://127.0.0.1:${port}/api/system/health`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(sysHealthRes.status, 200);
  const sysHealthJson = (await sysHealthRes.json()) as {
    ok: boolean;
    cache?: { memoryEntries?: number };
    resources?: { memory?: { rssMb: number }; database?: { dialect: string } };
  };
  assert.equal(sysHealthJson.ok, true);
  assert.equal(typeof sysHealthJson.cache?.memoryEntries, 'number');
  assert.ok((sysHealthJson.resources?.memory?.rssMb ?? 0) > 0);
  assert.equal(sysHealthJson.resources?.database?.dialect, 'sqlite');

  // Closing DB ensures subsequent queries fail safely with controlled error
  await db.close();
  await assert.rejects(() => db.get('SELECT 1'), /Database connection is closed/);
});

test('OmniPOS universal cross-engine backup & restore supports portable .db export from PostgreSQL and .json/.db restore into SQLite', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { OMNIPOS_TABLES_IN_ORDER } = await import('../server/dbPostgres.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-cross-backup-'));
  const pgSourceDbPath = path.join(tmpDir, 'pg_source.db');
  const targetSqlitePath = path.join(tmpDir, 'target_sqlite.db');
  const backupDir = path.join(tmpDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const pgSourceSqlite = createDatabase(pgSourceDbPath);
  const targetSqliteRef = { db: createDatabase(targetSqlitePath), dbPath: targetSqlitePath };

  t.after(async () => {
    try {
      await pgSourceSqlite.close();
    } catch {
      // ignore
    }
    try {
      await targetSqliteRef.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  // 1) Populate source database (acting as PostgreSQL source data)
  const admin = await svc.bootstrapAdmin(pgSourceSqlite, {
    username: 'admin',
    full_name: 'PG Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  await svc.updateSettings(pgSourceSqlite, admin, { store_name: 'Magasin PostgreSQL' });
  const prod = await svc.createProduct(pgSourceSqlite, admin, {
    name_fr: 'Huile Olive PG 1L',
    name_ar: 'زيت زيتون PG',
    unit_barcode: '6130000099991',
    purchase_price_cents: 80000,
    unit_selling_price_cents: 95000,
    initial_stock_qty: 25,
    min_stock_qty: 3,
    is_active: true,
  });
  await svc.openCashSession(pgSourceSqlite, admin, { opening_cash_cents: 100000 });
  await svc.createSale(pgSourceSqlite, admin, {
    items: [{ product_id: prod.id, qty: 1, is_pack: false }],
    amount_received_cents: 95000,
  });

  // Build a lightweight DbClient reporting dialect === 'postgres' backed by pgSourceSqlite
  const pgEmulatedDb: import('../server/dbClient.ts').DbClient = {
    dialect: 'postgres',
    get: (sql, ...params) => pgSourceSqlite.get(sql, ...params),
    all: (sql, ...params) => pgSourceSqlite.all(sql, ...params),
    run: (sql, ...params) => pgSourceSqlite.run(sql, ...params),
    insertReturningId: (sql, ...params) => pgSourceSqlite.insertReturningId(sql, ...params),
    exec: (sql) => pgSourceSqlite.exec(sql),
    transaction: (fn) => pgSourceSqlite.transaction(() => fn(pgEmulatedDb)),
    close: () => pgSourceSqlite.close(),
    getRawSqliteDb: () => null,
    getRawPgPool: () => null,
    nowExpr: () => 'CURRENT_TIMESTAMP',
    tsExpr: (colExpr) => colExpr,
    tsParam: () => '?',
    dateTruncDay: (colExpr) => pgSourceSqlite.dateTruncDay(colExpr),
    dateTruncMonth: (colExpr) => pgSourceSqlite.dateTruncMonth(colExpr),
    roundIntExpr: (expr) => pgSourceSqlite.roundIntExpr(expr),
    ilikeExpr: (colExpr) => pgSourceSqlite.ilikeExpr(colExpr),
  };

  // 2) Export backup when dialect === 'postgres' -> produces universal verified .db file
  const exportedBackup = (await svc.createDatabaseBackup(pgEmulatedDb, backupDir, admin, 'pg_export')) as {
    id: number;
    filename: string;
    file_path: string;
    size_bytes: number;
    status: string;
  };
  assert.ok(exportedBackup.filename.endsWith('.db'), 'PostgreSQL backup export must emit universal .db file');
  assert.equal(exportedBackup.status, 'verified');
  assert.ok(fs.existsSync(exportedBackup.file_path));

  const exportedBytes = fs.readFileSync(exportedBackup.file_path);
  assert.equal(exportedBytes.subarray(0, 16).toString('utf8'), 'SQLite format 3\0');

  const checkRaw = new DatabaseSync(exportedBackup.file_path);
  assert.equal(verifyDatabaseIntegrity(checkRaw), true);
  checkRaw.close();

  // Verify the exported .db restores seamlessly into an active SQLite database
  await svc.bootstrapAdmin(targetSqliteRef.db, {
    username: 'admin',
    full_name: 'Temp SQLite Admin',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  await svc.restoreDatabaseFromBackup(targetSqliteRef, backupDir, exportedBackup.filename, admin);
  assert.equal((await svc.getSettings(targetSqliteRef.db)).store_name, 'Magasin PostgreSQL');
  const restoredProds = await svc.listProducts(targetSqliteRef.db, true);
  assert.equal(restoredProds.length, 1);
  assert.equal(restoredProds[0].name_fr, 'Huile Olive PG 1L');

  // 3) Build a legacy omnipos-pg-backup-v1 .json snapshot (including an extra unknown key to verify schema filtering)
  const snapshotTables: Record<string, Array<Record<string, unknown>>> = {};
  for (const table of OMNIPOS_TABLES_IN_ORDER) {
    const rows = await pgSourceSqlite.all<Record<string, unknown>>(`SELECT * FROM ${table}`);
    if (table === 'products' && rows.length > 0) {
      snapshotTables[table] = rows.map((r) => ({ ...r, name_fr: 'Produit JSON Cross', unknown_col: 'ignored' }));
    } else if (table === 'application_settings') {
      snapshotTables[table] = rows.map((r) =>
        r.key === 'store_name' ? { ...r, value: 'Magasin JSON Restore' } : r
      );
    } else {
      snapshotTables[table] = rows;
    }
  }
  const snapshotJsonStr = JSON.stringify({
    format: 'omnipos-pg-backup-v1',
    engine: 'postgres',
    createdAt: new Date().toISOString(),
    tables: snapshotTables,
  });

  // Invalid JSON upload must fail cleanly without harming the live SQLite DB
  await assert.rejects(
    () =>
      svc.importDatabaseFromBuffer(
        targetSqliteRef,
        backupDir,
        Buffer.from('{"format":"wrong","tables":{}}', 'utf8'),
        'bad.json',
        admin
      ),
    /valid OmniPOS backup snapshot/
  );
  assert.equal((await svc.getSettings(targetSqliteRef.db)).store_name, 'Magasin PostgreSQL');

  // Import valid .json snapshot buffer into SQLite -> converts to verified .db & restores data
  const jsonImportRes = await svc.importDatabaseFromBuffer(
    targetSqliteRef,
    backupDir,
    Buffer.from(snapshotJsonStr, 'utf8'),
    'legacy_pg_snapshot.json',
    admin
  );
  assert.equal(jsonImportRes.restored, true);
  assert.ok(jsonImportRes.filename.endsWith('.db'), 'Imported .json into SQLite should be saved as verified .db');
  assert.equal((await svc.getSettings(targetSqliteRef.db)).store_name, 'Magasin JSON Restore');
  const afterJsonImportProds = await svc.listProducts(targetSqliteRef.db, true);
  assert.equal(afterJsonImportProds[0].name_fr, 'Produit JSON Cross');

  // Restore directly from a stored .json file in backupDir into SQLite
  const directJsonFilename = 'legacy_pg_direct.json';
  const modifiedSnapshotStr = snapshotJsonStr.replace('Magasin JSON Restore', 'Magasin JSON Direct');
  fs.writeFileSync(path.join(backupDir, directJsonFilename), modifiedSnapshotStr, 'utf8');
  const directRestoreRes = await svc.restoreDatabaseFromBackup(targetSqliteRef, backupDir, directJsonFilename, admin);
  assert.equal(directRestoreRes.restored, true);
  assert.equal((await svc.getSettings(targetSqliteRef.db)).store_name, 'Magasin JSON Direct');

  // 4) Bilingual universal backup labels exist in both AR and FR
  assert.ok(translations.ar.set.backupCompatHint.includes('SQLite'));
  assert.ok(translations.ar.set.backupCompatHint.includes('PostgreSQL'));
  assert.ok(translations.fr.set.backupCompatHint.includes('SQLite'));
  assert.ok(translations.fr.set.backupCompatHint.includes('PostgreSQL'));
  assert.ok(translations.ar.set.importBackupInvalidExt.includes('.json'));
  assert.ok(translations.fr.set.importBackupInvalidExt.includes('.json'));
});

test('OmniPOS License Service: 3-day trial, clock-rollback & file-tamper protection, 4-anchor persistence (incl. Registry), and verify-only Ed25519 keys', async (t) => {
  const crypto = await import('node:crypto');
  const {
    TRIAL_DURATION_DAYS,
    TRIAL_DURATION_MS,
    activateLicenseKey,
    assertLicenseAllowsOperation,
    clearLicenseMemoryCache,
    getAppLicenseAnchorPath,
    getLicenseStatus,
    getServerFingerprint,
    signPermanentLicenseKey,
  } = await import('../server/licenseService.ts');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-license-svc-'));
  const osAnchorPath = path.join(tmpRoot, 'os-persist', 'omnipos-license-state.lic');
  const dbPath1 = path.join(tmpRoot, 'install-1', 'omnipos.db');
  const db1 = createDatabase(dbPath1);

  t.after(async () => {
    clearLicenseMemoryCache();
    try {
      await db1.close();
    } catch {
      // ignore
    }
    try {
      await db2?.close();
    } catch {
      // ignore
    }
    try {
      await db3?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  let registryValue: string | undefined;
  const registryAdapter = {
    read: () => registryValue,
    write: (serializedEnvelope: string) => {
      registryValue = Buffer.from(serializedEnvelope, 'utf8').toString('base64url');
    },
  };

  let fakeNow = Date.UTC(2026, 0, 1, 10, 0, 0);
  let fakeMono = 1000;
  const opts = {
    nowFn: () => fakeNow,
    monotonicNowFn: () => fakeMono,
    osAnchorPath,
    machineIdOverride: 'TEST-MACHINE-SERVER-01',
    publicKeyPemOverride: publicKey,
    registryAdapter,
  };

  // 1) Initial boot starts 3-day free trial and mirrors sealed state into all anchors incl. Registry
  const st0 = await getLicenseStatus(db1, dbPath1, 'POS-MAIN', opts);
  assert.equal(st0.mode, 'trial');
  assert.equal(st0.isTrial, true);
  assert.equal(st0.isLicensed, false);
  assert.equal(st0.isBlocked, false);
  assert.equal(st0.trialDaysTotal, TRIAL_DURATION_DAYS);
  assert.equal(st0.trialDaysRemaining, 3);
  assert.ok(st0.serverFingerprint.startsWith('OMNI-SRV-'));
  assert.equal(st0.serverFingerprint, getServerFingerprint('TEST-MACHINE-SERVER-01'));
  assert.ok(registryValue && registryValue.length > 20, '4th Registry anchor must be populated');

  // 2) Advance 1 day -> 2 days remaining
  fakeNow += 24 * 60 * 60 * 1000;
  fakeMono += 24 * 60 * 60 * 1000;
  const stDay1 = await getLicenseStatus(db1, dbPath1, 'POS-MAIN', opts);
  assert.equal(stDay1.isTrial, true);
  assert.equal(stDay1.trialDaysRemaining, 2);

  // 3) Roll back system clock by 10 minutes -> must detect CLOCK_TAMPERED and block
  fakeNow -= 10 * 60 * 1000;
  const stRollback = await getLicenseStatus(db1, dbPath1, 'POS-MAIN', opts);
  assert.equal(stRollback.mode, 'tampered');
  assert.equal(stRollback.isBlocked, true);
  assert.equal(stRollback.blockReason, 'CLOCK_TAMPERED');
  await assert.rejects(
    () => assertLicenseAllowsOperation(db1, dbPath1, 'POS-MAIN', opts),
    /System date tampering detected/
  );

  // 4) Reinstalling on a fresh DB folder AND even deleting osAnchorPath MUST recover tamper state from 4th Registry anchor!
  fakeNow += 10 * 60 * 1000; // restore clock forward
  fs.rmSync(osAnchorPath, { force: true });
  const dbPath2 = path.join(tmpRoot, 'install-2', 'omnipos.db');
  const db2 = createDatabase(dbPath2);
  t.after(async () => {
    try {
      await db2.close();
    } catch {
      // ignore
    }
  });
  const stReinstall = await getLicenseStatus(db2, dbPath2, 'POS-MAIN', opts);
  assert.equal(stReinstall.mode, 'tampered');
  assert.equal(stReinstall.isBlocked, true);
  assert.equal(stReinstall.trialStartedAt, st0.trialStartedAt);

  // 5) Wrong machine key is rejected (403), tampered key is rejected (400)
  const wrongKey = signPermanentLicenseKey(
    privateKey,
    { serverFingerprint: getServerFingerprint('DIFFERENT-SERVER-99'), maxDevices: 4, customerName: 'Other' },
    fakeNow
  );
  await assert.rejects(
    () => activateLicenseKey(db2, dbPath2, wrongKey.activationKey, 'POS-MAIN', opts),
    /different server machine/
  );
  await assert.rejects(
    () => activateLicenseKey(db2, dbPath2, `${wrongKey.activationKey}tamper`, 'POS-MAIN', opts),
    /Invalid activation key/
  );

  // 6) Sign & activate offline permanent license for this server (unlocks tampered state forever)
  const issued = signPermanentLicenseKey(
    privateKey,
    { serverFingerprint: stReinstall.serverFingerprint, maxDevices: 4, customerName: 'Supermarche Test' },
    fakeNow
  );
  const activated = await activateLicenseKey(db2, dbPath2, issued.activationKey, 'POS-MAIN', opts);
  assert.equal(activated.mode, 'licensed');
  assert.equal(activated.isLicensed, true);
  assert.equal(activated.isBlocked, false);
  assert.equal(activated.maxDevices, 4);
  assert.equal(activated.license?.customerName, 'Supermarche Test');

  // Even 365 days later, OS anchor/DB/Registry keeps permanent license active
  fakeNow += TRIAL_DURATION_MS * 40;
  const stFuture = await getLicenseStatus(db2, dbPath2, 'POS-MAIN', opts);
  assert.equal(stFuture.mode, 'licensed');
  assert.equal(stFuture.isBlocked, false);

  // Check file tampering detection on a fresh un-licensed installation
  const dbPath3 = path.join(tmpRoot, 'install-3', 'omnipos.db');
  const db3 = createDatabase(dbPath3);
  t.after(async () => {
    try {
      await db3.close();
    } catch {
      // ignore
    }
  });
  const opts3 = {
    nowFn: () => fakeNow,
    monotonicNowFn: () => fakeMono,
    osAnchorPath: path.join(tmpRoot, 'os-persist-3', 'omnipos-license-state.lic'),
    machineIdOverride: 'TEST-MACHINE-SERVER-03',
    publicKeyPemOverride: publicKey,
    registryAdapter: null,
  };
  await getLicenseStatus(db3, dbPath3, 'POS-MAIN', opts3);
  fs.writeFileSync(getAppLicenseAnchorPath(dbPath3), '{"corrupted":true}', 'utf8');
  const stCorrupted = await getLicenseStatus(db3, dbPath3, 'POS-MAIN', opts3);
  assert.equal(stCorrupted.mode, 'tampered');
  assert.equal(stCorrupted.blockReason, 'LICENSE_FILE_TAMPERED');
});

test('OmniPOS License HTTP/WS Integration: disabled client key issuer, offline activation, maxDevices enforcement, and device slot freeing', async (t) => {
  const crypto = await import('node:crypto');
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { WebSocket } = await import('ws');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createRealtimeHub } = await import('../server/realtime.ts');
  const {
    clearLicenseMemoryCache,
    getAppLicenseAnchorPath,
    signPermanentLicenseKey,
  } = await import('../server/licenseService.ts');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const licenseOptions = { publicKeyPemOverride: publicKey, registryAdapter: null };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-license-http-'));
  const dbPath = path.join(tmpDir, 'license-http.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  const cache = new PosCache();

  const app = express();
  app.use(express.json());
  const httpServer = http.createServer(app);
  const realtime = createRealtimeHub(httpServer, { db, dbPath, backupDir, licenseOptions });
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, realtime, licenseOptions }));

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as { port: number }).port;

  t.after(async () => {
    clearLicenseMemoryCache();
    await realtime.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await cache.close();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 1) Bootstrap store admin & claim Company Admin
  await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Store Owner',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const claimRes = await fetch(`http://127.0.0.1:${port}/api/company-admin/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'compadmin', password: 'SuperAdminPass123!' }),
  });
  assert.equal(claimRes.status, 201);
  const caClaim = (await claimRes.json()) as { token: string };

  // 2) Verify trial status on /api/license/status
  const trialRes = await fetch(`http://127.0.0.1:${port}/api/license/status`);
  assert.equal(trialRes.status, 200);
  const trialStatus = (await trialRes.json()) as {
    mode: string;
    isTrial: boolean;
    trialDaysTotal: number;
    trialDaysRemaining: number;
    serverFingerprint: string;
    maxDevices: number;
    usedDevices: number;
  };
  assert.equal(trialStatus.mode, 'trial');
  assert.equal(trialStatus.isTrial, true);
  assert.equal(trialStatus.trialDaysTotal, 3);
  assert.equal(trialStatus.trialDaysRemaining, 3);
  assert.equal(trialStatus.maxDevices, 4);

  // 3) Client build MUST block in-app license issuance (403 LICENSE_ISSUER_DISABLED)
  const issueRes = await fetch(`http://127.0.0.1:${port}/api/company-admin/license/issue`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${caClaim.token}`,
    },
    body: JSON.stringify({
      serverFingerprint: trialStatus.serverFingerprint,
      customerName: 'Magasin Central',
      maxDevices: 4,
    }),
  });
  assert.equal(issueRes.status, 403);
  const issueErrJson = (await issueRes.json()) as { code?: string };
  assert.equal(issueErrJson.code, 'LICENSE_ISSUER_DISABLED');

  // Vendor generates key offline using private signing key
  const issued = signPermanentLicenseKey(privateKey, {
    serverFingerprint: trialStatus.serverFingerprint,
    customerName: 'Magasin Central',
    maxDevices: 4,
    notes: '1 Server + 3 LAN Clients',
  });
  assert.equal(issued.payload.maxDevices, 4);
  assert.ok(issued.activationKey.startsWith('OMNI1-'));

  // Activate offline via public /api/license/activate endpoint
  const actRes = await fetch(`http://127.0.0.1:${port}/api/license/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ activationKey: issued.activationKey }),
  });
  assert.equal(actRes.status, 200);
  const actStatus = (await actRes.json()) as {
    mode: string;
    isLicensed: boolean;
    maxDevices: number;
    usedDevices: number;
  };
  assert.equal(actStatus.mode, 'licensed');
  assert.equal(actStatus.isLicensed, true);
  assert.equal(actStatus.maxDevices, 4);

  // 4) Register/login 4 devices total (POS-MAIN + 3 Client PCs: POS-02, POS-03, POS-04)
  const loginDevice = async (terminalId: string, terminalName: string) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Id': terminalId,
        'X-Terminal-Name': terminalName,
      },
      body: JSON.stringify({ username: 'admin', password: 'StrongPassword123' }),
    });
    return { status: res.status, json: (await res.json()) as { error?: string; code?: string; token?: string } };
  };

  let mainToken = '';
  for (const [id, name] of [
    ['POS-MAIN', 'Serveur Principal'],
    ['POS-02', 'Caisse 2'],
    ['POS-03', 'Caisse 3'],
    ['POS-04', 'Caisse 4'],
  ]) {
    const r = await loginDevice(id, name);
    assert.equal(r.status, 200, `Device ${id} should be within 4-device quota`);
    assert.ok(r.json.token);
    if (id === 'POS-MAIN') mainToken = r.json.token;
  }

  // 5) Adding or connecting a 5th device (POS-05) MUST be blocked with DEVICE_LIMIT_REACHED
  const create5th = await fetch(`http://127.0.0.1:${port}/api/company-admin/terminals`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${caClaim.token}`,
    },
    body: JSON.stringify({
      terminal_code: 'POS-05',
      name: 'Caisse 5',
      device_role: 'client',
      is_active: 1,
    }),
  });
  assert.equal(create5th.status, 403);
  const create5thJson = (await create5th.json()) as { code?: string; error?: string };
  assert.equal(create5thJson.code, 'DEVICE_LIMIT_REACHED');

  const login5th = await loginDevice('POS-05', 'Caisse 5');
  assert.equal(login5th.status, 403);
  assert.equal(login5th.json.code, 'DEVICE_LIMIT_REACHED');

  const status5thRes = await fetch(`http://127.0.0.1:${port}/api/license/status`, {
    headers: { 'X-Terminal-Id': 'POS-05' },
  });
  const status5th = (await status5thRes.json()) as {
    usedDevices: number;
    maxDevices: number;
    currentTerminalAllowed: boolean;
    blockReason: string | null;
  };
  assert.equal(status5th.usedDevices, 4);
  assert.equal(status5th.maxDevices, 4);
  assert.equal(status5th.currentTerminalAllowed, false);
  assert.equal(status5th.blockReason, 'DEVICE_LIMIT_REACHED');

  // WebSocket upgrade from 5th device must also be rejected cleanly
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(mainToken)}&terminalId=POS-05`
        );
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', (err) => reject(err));
        ws.on('unexpected-response', (_req, res) => {
          reject(new Error(`WS_REJECTED_${res.statusCode}`));
        });
      }),
    /WS_REJECTED_403/
  );

  // 6) Company Admin overview lists license + 4 devices; removing POS-04 frees 1 slot WITHOUT losing permanent license
  const ovRes = await fetch(`http://127.0.0.1:${port}/api/company-admin/overview`, {
    headers: { Authorization: `Bearer ${caClaim.token}` },
  });
  assert.equal(ovRes.status, 200);
  const ov = (await ovRes.json()) as {
    terminals: Array<{ id: number; terminal_code: string }>;
    license: { isLicensed: boolean; maxDevices: number; usedDevices: number };
  };
  assert.equal(ov.license.isLicensed, true);
  assert.equal(ov.license.usedDevices, 4);
  const pos4 = ov.terminals.find((term) => term.terminal_code === 'POS-04');
  assert.ok(pos4);

  const delPos4 = await fetch(`http://127.0.0.1:${port}/api/company-admin/terminals/${pos4.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${caClaim.token}` },
  });
  assert.equal(delPos4.status, 200);

  // Permanent license stays active and 5th device (POS-05) can now connect cleanly
  const login5thAfterFree = await loginDevice('POS-05', 'Caisse 5');
  assert.equal(login5thAfterFree.status, 200);
  assert.ok(login5thAfterFree.json.token);

  const afterFreeStatus = (await (await fetch(`http://127.0.0.1:${port}/api/license/status`)).json()) as {
    isLicensed: boolean;
    usedDevices: number;
    maxDevices: number;
  };
  assert.equal(afterFreeStatus.isLicensed, true);
  assert.equal(afterFreeStatus.usedDevices, 4);
  assert.equal(afterFreeStatus.maxDevices, 4);

  // 7) Verify expired/tampered trial blocks /api/auth/login with 403 LICENSE_FILE_TAMPERED
  const expiredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-license-expired-'));
  const expiredDbPath = path.join(expiredDir, 'expired.db');
  const expiredDb = createDatabase(expiredDbPath);
  const expiredCache = new PosCache();
  const expiredApp = express();
  expiredApp.use(express.json());
  expiredApp.use(
    '/api',
    createApiRouter({
      db: expiredDb,
      dbPath: expiredDbPath,
      backupDir: path.join(expiredDir, 'b'),
      cache: expiredCache,
      licenseOptions,
    })
  );
  const expiredServer = http.createServer(expiredApp);
  await new Promise<void>((resolve) => expiredServer.listen(0, '127.0.0.1', resolve));
  const expiredPort = (expiredServer.address() as { port: number }).port;
  t.after(async () => {
    await new Promise<void>((resolve) => expiredServer.close(() => resolve()));
    await expiredCache.close();
    try {
      await expiredDb.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await svc.bootstrapAdmin(expiredDb, {
    username: 'admin',
    full_name: 'Expired Store',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  await fetch(`http://127.0.0.1:${expiredPort}/api/company-admin/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'compadmin', password: 'SuperAdminPass123!' }),
  });
  await fetch(`http://127.0.0.1:${expiredPort}/api/license/status`);
  fs.writeFileSync(getAppLicenseAnchorPath(expiredDbPath), '{"tampered":true}', 'utf8');

  const blockedLogin = await fetch(`http://127.0.0.1:${expiredPort}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'StrongPassword123' }),
  });
  assert.equal(blockedLogin.status, 403);
  const blockedJson = (await blockedLogin.json()) as { code?: string };
  assert.equal(blockedJson.code, 'LICENSE_FILE_TAMPERED');

  // Verify bilingual translations exist
  assert.ok(translations.ar.companyAdmin.license.activateBtn.length > 0);
  assert.ok(translations.fr.companyAdmin.license.activateBtn.length > 0);
  assert.ok(translations.ar.companyAdmin.license.storeGateDeviceLimitDesc.includes('{used}'));
  assert.ok(translations.fr.companyAdmin.license.storeGateDeviceLimitDesc.includes('{used}'));
  assert.ok(translations.ar.companyAdmin.license.storeGateDeviceIdentityDesc.length > 10);
  assert.ok(translations.fr.companyAdmin.license.storeGateDeviceIdentityDesc.length > 10);
});

test('OmniPOS Security Hardening: V8 bytecode compilation (server.jsc), loader tamper rejection, and standalone CLI issuer', async (t) => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { activateLicenseKey, clearLicenseMemoryCache, getLicenseStatus } = await import(
    '../server/licenseService.ts'
  );

  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const jscPath = path.join(projectRoot, 'server.jsc');
  const cjsPath = path.join(projectRoot, 'server.cjs');

  // 1) Compile backend to V8 bytecode
  execFileSync(process.execPath, [path.join(projectRoot, 'scripts', 'build-bytecode.mjs')], {
    cwd: projectRoot,
    stdio: 'pipe',
  });

  assert.equal(fs.existsSync(jscPath), true, 'server.jsc must be produced');
  assert.equal(fs.existsSync(cjsPath), true, 'server.cjs loader must be produced');
  assert.equal(
    fs.existsSync(path.join(projectRoot, 'dist-server')),
    false,
    'Temporary dist-server JS bundle must be removed after bytecode build'
  );

  const jscBytes = fs.readFileSync(jscPath);
  const cjsText = fs.readFileSync(cjsPath, 'utf8');
  assert.ok(jscBytes.length > 200_000, 'server.jsc must hold full compiled V8 bytecode');
  assert.ok(cjsText.length < 2048, 'server.cjs must stay a tiny loader wrapper');
  assert.equal(cjsText.includes('INTERNAL_ANCHOR_PEPPER'), false);
  assert.equal(cjsText.includes('signPermanentLicenseKey'), false);

  // 2) Execute compiled V8 bytecode in a fresh Node process and confirm exported API
  const runValid = spawnSync(
    process.execPath,
    [
      '-e',
      "const m = require('./server.cjs'); if (typeof m.startServer !== 'function' || typeof m.isAllowedLanOrigin !== 'function') process.exit(2); if (!m.isAllowedLanOrigin('http://192.168.1.10:3000')) process.exit(3);",
    ],
    {
      cwd: projectRoot,
      env: { ...process.env, OMNIPOS_NO_LISTEN: '1' },
      encoding: 'utf8',
    }
  );
  assert.equal(runValid.status, 0, `Bytecode execution failed: ${runValid.stderr}`);

  // 3) Tampering 1 byte of server.jsc MUST fail integrity check and refuse execution
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-jsc-tamper-'));
  let cliDb: ReturnType<typeof createDatabase> | null = null;
  t.after(async () => {
    clearLicenseMemoryCache();
    try {
      await cliDb?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  fs.copyFileSync(cjsPath, path.join(tmpDir, 'server.cjs'));
  const tamperedJsc = Buffer.from(jscBytes);
  tamperedJsc[tamperedJsc.length - 10] ^= 0xff;
  fs.writeFileSync(path.join(tmpDir, 'server.jsc'), tamperedJsc);

  const runTampered = spawnSync(process.execPath, ['-e', "require('./server.cjs')"], {
    cwd: tmpDir,
    env: { ...process.env, OMNIPOS_NO_LISTEN: '1' },
    encoding: 'utf8',
  });
  assert.notEqual(runTampered.status, 0, 'Tampered server.jsc must be rejected');

  // 4) Standalone vendor CLI check: issue & verify v2 OMNI-ID license binding both Hardware Fingerprint and Device Public Key
  // Use an ephemeral keypair in tmpDir so tests NEVER overwrite server/licensePublicKey.ts or vendor-secrets/.
  const crypto = await import('node:crypto');
  const { publicKey: testCliPub, privateKey: testCliPriv } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const tmpPrivPath = path.join(tmpDir, 'test-vendor-private.pem');
  const tmpPubPath = path.join(tmpDir, 'test-vendor-public.pem');
  fs.writeFileSync(tmpPrivPath, testCliPriv, 'utf8');
  fs.writeFileSync(tmpPubPath, testCliPub, 'utf8');

  const cliDbPath = path.join(tmpDir, 'cli.db');
  cliDb = createDatabase(cliDbPath);
  const cliOpts = {
    machineIdOverride: 'CLI-TEST-MACHINE',
    osAnchorPath: path.join(tmpDir, 'os.lic'),
    osKeyDir: path.join(tmpDir, 'keys'),
    registryAdapter: null,
    publicKeyPemOverride: testCliPub,
  };
  const preStatus = await getLicenseStatus(cliDb, cliDbPath, 'POS-MAIN', cliOpts);
  assert.ok(preStatus.serverRegistrationCode.startsWith('OMNI-ID-'));
  assert.ok(preStatus.deviceKeyId.startsWith('DK-'));

  const issueOut = execFileSync(
    process.execPath,
    [
      path.join(projectRoot, 'scripts', 'license-tool.mjs'),
      'issue',
      '--device-id',
      preStatus.serverRegistrationCode,
      '--max-devices',
      '6',
      '--customer',
      'CLI Test Store',
      '--key',
      tmpPrivPath,
      '--public-key',
      tmpPubPath,
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.ok(issueOut.includes('License Version: v2'));
  assert.ok(issueOut.includes(preStatus.deviceKeyId));
  const keyMatch = issueOut.match(/(OMNI1-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
  assert.ok(keyMatch?.[1], 'Standalone CLI must emit OMNI1 activation key');

  const verifyOut = execFileSync(
    process.execPath,
    [
      path.join(projectRoot, 'scripts', 'license-tool.mjs'),
      'verify',
      '--license',
      keyMatch[1],
      '--device-id',
      preStatus.serverRegistrationCode,
      '--public-key',
      tmpPubPath,
    ],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  assert.ok(verifyOut.includes('Valid permanent OmniPOS license'));

  const activated = await activateLicenseKey(cliDb, cliDbPath, keyMatch[1], 'POS-MAIN', cliOpts);
  assert.equal(activated.isLicensed, true);
  assert.equal(activated.maxDevices, 6);
  assert.equal(activated.license?.customerName, 'CLI Test Store');
  assert.equal(activated.license?.deviceKeyId, preStatus.deviceKeyId);
  assert.ok(activated.license?.devicePublicKeyHash);
});

test('OmniPOS Device Cryptographic Identity: TPM/CNG challenge-response, DPAPI sealing, and clone rejection even with spoofed hardware fingerprint', async (t) => {
  const crypto = await import('node:crypto');
  const {
    normalizeEccPublicBlobToSpkiB64,
    verifyChallengeSignature,
  } = await import('../server/deviceIdentity.ts');
  const {
    activateLicenseKey,
    assertLicenseAllowsOperation,
    clearLicenseMemoryCache,
    getAppLicenseAnchorPath,
    getLicenseStatus,
    signPermanentLicenseKey,
  } = await import('../server/licenseService.ts');

  const { publicKey: vendorPub, privateKey: vendorPriv } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const makeMockTpmDevice = (backend: 'windows-cng-tpm' | 'windows-cng-software', forged = false) => {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiB64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    return {
      spkiB64,
      adapter: {
        getIdentityWithProof(challengeBytes: Buffer) {
          const signer = crypto.createSign('sha256');
          signer.update(challengeBytes);
          signer.end();
          const sig = signer.sign({ key: pair.privateKey, dsaEncoding: 'ieee-p1363' });
          if (forged) sig[0] ^= 0xff;
          return {
            devicePublicKeySpkiB64: spkiB64,
            signatureIeeeP1363: sig,
            backend,
            tpmHardwareBacked: backend === 'windows-cng-tpm',
          };
        },
      },
    };
  };

  const makeMockDpapi = (secret: string) => ({
    protectCalls: 0,
    unprotectCalls: 0,
    protect(plainUtf8: string, entropy: string) {
      this.protectCalls += 1;
      const key = crypto.createHash('sha256').update(`${secret}|${entropy}`).digest();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plainUtf8, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return JSON.stringify({
        fmt: 'windows-dpapi',
        blob: Buffer.concat([iv, tag, enc]).toString('base64'),
      });
    },
    unprotect(sealedJson: string, entropy: string) {
      this.unprotectCalls += 1;
      try {
        const parsed = JSON.parse(sealedJson) as { fmt?: string; blob?: string };
        if (parsed.fmt !== 'windows-dpapi' || !parsed.blob) return null;
        const raw = Buffer.from(parsed.blob, 'base64');
        const key = crypto.createHash('sha256').update(`${secret}|${entropy}`).digest();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
  });

  // 1) Verify BCRYPT_ECCKEY_BLOB -> SPKI DER conversion produces valid P-256 verifier
  const testEc = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = testEc.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const fakeCngBlob = Buffer.concat([
    Buffer.from('ECK1', 'ascii'),
    Buffer.from([0x20, 0x00, 0x00, 0x00]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  const convertedSpki = normalizeEccPublicBlobToSpkiB64(fakeCngBlob);
  const cngChallenge = crypto.randomBytes(32);
  const cngSig = crypto.sign('sha256', cngChallenge, { key: testEc.privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(verifyChallengeSignature(convertedSpki, cngChallenge, cngSig), true);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-devid-'));
  const dbPathA = path.join(tmpRoot, 'machine-a', 'omnipos.db');
  const osAnchorA = path.join(tmpRoot, 'machine-a-os', 'omnipos-license-state.lic');
  const dbA = createDatabase(dbPathA);

  t.after(async () => {
    clearLicenseMemoryCache();
    try {
      await dbA.close();
    } catch {
      // ignore
    }
    try {
      await dbB?.close();
    } catch {
      // ignore
    }
    try {
      await dbForged?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const tpmA = makeMockTpmDevice('windows-cng-tpm');
  const dpapiA = makeMockDpapi('TPM-DPAPI-MASTER-SECRET-A');
  let regA: string | undefined;
  const regAdapterA = {
    read: () => regA,
    write: (s: string) => {
      regA = s;
    },
  };

  const optsA = {
    machineIdOverride: 'SPOOFABLE-HW-FP-001',
    publicKeyPemOverride: vendorPub,
    osAnchorPath: osAnchorA,
    registryAdapter: regAdapterA,
    deviceCryptoAdapter: tpmA.adapter,
    dpapiAdapter: dpapiA,
  };

  // 2) Machine A activates using v2 OMNI-ID license bound to TPM A's public key
  const statusA0 = await getLicenseStatus(dbA, dbPathA, 'POS-MAIN', optsA);
  assert.equal(statusA0.deviceIdentityVerified, true);
  assert.equal(statusA0.tpmHardwareBacked, true);
  assert.equal(statusA0.dpapiProtected, true);
  assert.ok(statusA0.serverRegistrationCode.startsWith('OMNI-ID-'));
  assert.ok(dpapiA.protectCalls >= 1);

  const v2License = signPermanentLicenseKey(vendorPriv, {
    serverRegistrationCode: statusA0.serverRegistrationCode,
    maxDevices: 4,
    customerName: 'TPM Protected Pharmacy',
  });
  assert.ok(v2License.payload.deviceKeyId);
  assert.ok(v2License.payload.devicePublicKeyHash);

  const activatedA = await activateLicenseKey(dbA, dbPathA, v2License.activationKey, 'POS-MAIN', optsA);
  assert.equal(activatedA.isLicensed, true);
  assert.equal(activatedA.tpmHardwareBacked, true);
  assert.equal(activatedA.license?.deviceKeyId, statusA0.deviceKeyId);

  // Repeated licensed checks must NOT re-seal/rewrite DPAPI anchors (prevents per-request PowerShell stalls)
  const protectCallsAfterActivation = dpapiA.protectCalls;
  await getLicenseStatus(dbA, dbPathA, 'POS-MAIN', optsA);
  await getLicenseStatus(dbA, dbPathA, 'POS-MAIN', optsA);
  assert.equal(dpapiA.protectCalls, protectCallsAfterActivation);

  // Verify raw anchor files & registry blob are DPAPI-encrypted (do NOT contain plaintext JSON keys)
  const rawAppLic = fs.readFileSync(getAppLicenseAnchorPath(dbPathA), 'utf8');
  assert.ok(rawAppLic.includes('"windows-dpapi"'));
  assert.equal(rawAppLic.includes('TPM Protected Pharmacy'), false);
  assert.ok(regA && regA.includes('"windows-dpapi"'));

  // 3) CLONE ATTACK SIMULATION:
  // Attacker copies ALL files (DB, app .lic, OS .lic, Registry blob) to Machine B AND even spoofs identical hardware fingerprint!
  // Machine B does NOT have Machine A's TPM private key or Machine A's DPAPI local machine key.
  const dbPathB = path.join(tmpRoot, 'machine-b-cloned', 'omnipos.db');
  const osAnchorB = path.join(tmpRoot, 'machine-b-os', 'omnipos-license-state.lic');
  fs.mkdirSync(path.dirname(dbPathB), { recursive: true });
  fs.mkdirSync(path.dirname(osAnchorB), { recursive: true });
  await dbA.close(); // flush SQLite file cleanly before copying
  fs.copyFileSync(dbPathA, dbPathB);
  fs.copyFileSync(getAppLicenseAnchorPath(dbPathA), getAppLicenseAnchorPath(dbPathB));
  fs.copyFileSync(osAnchorA, osAnchorB);
  const dbB = createDatabase(dbPathB);
  t.after(async () => {
    try {
      await dbB.close();
    } catch {
      // ignore
    }
  });

  const tpmB = makeMockTpmDevice('windows-cng-tpm'); // Different ECDSA hardware identity!
  const dpapiB = makeMockDpapi('DIFFERENT-MACHINE-DPAPI-SECRET-B');
  let regB = regA; // Even copied Registry StateBlob!
  const regAdapterB = {
    read: () => regB,
    write: (s: string) => {
      regB = s;
    },
  };

  const optsB = {
    machineIdOverride: 'SPOOFABLE-HW-FP-001', // Spoofed identical hardware fingerprint!
    publicKeyPemOverride: vendorPub,
    osAnchorPath: osAnchorB,
    registryAdapter: regAdapterB,
    deviceCryptoAdapter: tpmB.adapter,
    dpapiAdapter: dpapiB,
  };

  const clonedStatus = await getLicenseStatus(dbB, dbPathB, 'POS-MAIN', optsB);
  assert.equal(clonedStatus.isLicensed, false, 'Cloned installation must NEVER be licensed on Machine B');
  assert.equal(clonedStatus.isBlocked, true);
  assert.equal(clonedStatus.mode, 'tampered');
  await assert.rejects(() => assertLicenseAllowsOperation(dbB, dbPathB, 'POS-MAIN', optsB));

  // Even trying to re-enter Machine A's v2 license key on Machine B MUST fail DEVICE_IDENTITY_MISMATCH
  await assert.rejects(
    () => activateLicenseKey(dbB, dbPathB, v2License.activationKey, 'POS-MAIN', optsB),
    /TPM\/CNG/
  );

  // 4) Forged/invalid live proof-of-possession signature MUST immediately fail with DEVICE_IDENTITY_MISMATCH
  const forgedTpm = makeMockTpmDevice('windows-cng-software', true);
  const dbPathForged = path.join(tmpRoot, 'forged', 'omnipos.db');
  const dbForged = createDatabase(dbPathForged);
  t.after(async () => {
    try {
      await dbForged.close();
    } catch {
      // ignore
    }
  });
  const forgedStatus = await getLicenseStatus(dbForged, dbPathForged, 'POS-MAIN', {
    machineIdOverride: 'FORGED-CHALLENGE-MACHINE',
    publicKeyPemOverride: vendorPub,
    osAnchorPath: path.join(tmpRoot, 'forged-os', 'omnipos-license-state.lic'),
    registryAdapter: null,
    deviceCryptoAdapter: forgedTpm.adapter,
    dpapiAdapter: dpapiA,
  });
  assert.equal(forgedStatus.deviceIdentityVerified, false);
  assert.equal(forgedStatus.mode, 'tampered');
  assert.equal(forgedStatus.blockReason, 'DEVICE_IDENTITY_MISMATCH');
});

test('OmniPOS Cash Boxes Management: Admin RBAC, immutable ledger, transfers, session closing idempotency, purchases/expenses integration, and PG schema parity', async (t) => {
  const expressMod = await import('express');
  const express = expressMod.default;
  const http = await import('node:http');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { getPostgresSchemaSql, OMNIPOS_TABLES_IN_ORDER, SERIAL_TABLES } = await import('../server/dbPostgres.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-cashboxes-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  let server: import('node:http').Server | null = null;

  t.after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1) PostgreSQL schema & FK table ordering parity
  const pgSql = getPostgresSchemaSql();
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS cash_boxes/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS cash_box_transactions/);
  assert.match(pgSql, /idx_cash_box_tx_closing_unique/);
  const boxOrderIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('cash_boxes');
  const sessionOrderIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('cash_sessions');
  const txOrderIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('cash_box_transactions');
  assert.ok(boxOrderIdx >= 0 && boxOrderIdx < sessionOrderIdx, 'cash_boxes must precede cash_sessions for FK copy');
  assert.ok(txOrderIdx > boxOrderIdx, 'cash_box_transactions must follow cash_boxes');
  assert.ok(SERIAL_TABLES.includes('cash_boxes'));
  assert.ok(SERIAL_TABLES.includes('cash_box_transactions'));

  // 2) Users: admin, manager, cashier
  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin CashBox',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const manager = await svc.createUser(db, admin, {
    username: 'manager1',
    full_name: 'Manager User',
    password: 'ManagerPassword123',
    role: 'manager',
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier1',
    full_name: 'Cashier User',
    password: 'CashierPassword123',
    role: 'cashier',
  });

  // 3) Create boxes with opening balance -> opening_balance ledger entry created atomically
  const mainBox = await svc.createCashBox(db, admin, {
    name: 'Main Safe',
    description: 'Primary store safe',
    opening_balance_cents: 100_000,
  });
  assert.equal(mainBox.current_balance_cents, 100_000);
  assert.equal(mainBox.opening_balance_cents, 100_000);

  const bankBox = await svc.createCashBox(db, admin, {
    name: 'Bank Reserve',
    description: 'External reserve account',
    opening_balance_cents: 0,
  });
  assert.equal(bankBox.current_balance_cents, 0);

  // Duplicate name rejected
  await assert.rejects(
    () => svc.createCashBox(db, admin, { name: 'main safe', opening_balance_cents: 0 }),
    /already exists/
  );

  // Non-admin RBAC rejected at service layer
  await assert.rejects(
    () => svc.createCashBox(db, manager, { name: 'Unauthorized', opening_balance_cents: 0 }),
    /administrator/
  );
  await assert.rejects(
    () => svc.depositToCashBox(db, cashier, mainBox.id, { amount_cents: 1000 }),
    /administrator/
  );
  await assert.rejects(
    () =>
      svc.transferBetweenCashBoxes(db, manager, {
        source_cash_box_id: mainBox.id,
        destination_cash_box_id: bankBox.id,
        amount_cents: 1000,
      }),
    /administrator/
  );

  // 4) Edit metadata & verify balance cannot be modified directly
  const editedMain = await svc.updateCashBox(db, admin, mainBox.id, {
    name: 'Main Vault',
    description: 'Updated description',
  });
  assert.equal(editedMain.name, 'Main Vault');
  assert.equal(editedMain.current_balance_cents, 100_000);

  // 5) Deposit & Withdrawal + insufficient balance rejection
  const dep = await svc.depositToCashBox(db, admin, mainBox.id, {
    amount_cents: 25_000,
    notes: 'Owner capital',
  });
  assert.equal(dep.box.current_balance_cents, 125_000);
  assert.equal(dep.transaction.balance_before_cents, 100_000);
  assert.equal(dep.transaction.balance_after_cents, 125_000);

  await assert.rejects(
    () => svc.withdrawFromCashBox(db, admin, mainBox.id, { amount_cents: 200_000 }),
    /Insufficient balance/
  );
  const wdr = await svc.withdrawFromCashBox(db, admin, mainBox.id, {
    amount_cents: 5_000,
    notes: 'Petty cash',
  });
  assert.equal(wdr.box.current_balance_cents, 120_000);

  // 6) Atomic Transfer between boxes
  await assert.rejects(
    () =>
      svc.transferBetweenCashBoxes(db, admin, {
        source_cash_box_id: mainBox.id,
        destination_cash_box_id: mainBox.id,
        amount_cents: 1_000,
      }),
    /different/
  );
  await assert.rejects(
    () =>
      svc.transferBetweenCashBoxes(db, admin, {
        source_cash_box_id: mainBox.id,
        destination_cash_box_id: bankBox.id,
        amount_cents: 999_999,
      }),
    /Insufficient balance/
  );
  const xfer = await svc.transferBetweenCashBoxes(db, admin, {
    source_cash_box_id: mainBox.id,
    destination_cash_box_id: bankBox.id,
    amount_cents: 40_000,
    notes: 'Weekly bank deposit',
  });
  assert.equal(xfer.source_box.current_balance_cents, 80_000);
  assert.equal(xfer.destination_box.current_balance_cents, 40_000);
  assert.equal(xfer.out_transaction.transfer_group_id, xfer.in_transaction.transfer_group_id);
  assert.equal(xfer.out_transaction.related_cash_box_id, bankBox.id);
  assert.equal(xfer.in_transaction.related_cash_box_id, mainBox.id);

  // 7) Cashier Session Closing deposit + double-close idempotency
  const session = await svc.openCashSession(db, cashier, {
    opening_cash_cents: 10_000,
    opening_float_cents: 0,
    notes: 'Morning shift',
  });
  const closedSession = await svc.closeCashSession(db, admin, session.id, {
    actual_cash_cents: 35_000,
    notes: 'End of shift',
    destination_cash_box_id: mainBox.id,
  });
  assert.equal(closedSession.status, 'closed');
  assert.equal(closedSession.destination_cash_box_id, mainBox.id);
  assert.equal(closedSession.destination_cash_box_name_snapshot, 'Main Vault');

  // Retry closing MUST fail and NOT double-credit the box!
  await assert.rejects(
    () =>
      svc.closeCashSession(db, admin, session.id, {
        actual_cash_cents: 35_000,
        destination_cash_box_id: mainBox.id,
      }),
    /already closed/
  );

  // Even a direct duplicate insert into cash_box_transactions is blocked by unique partial index
  await assert.rejects(
    () =>
      db.run(
        `INSERT INTO cash_box_transactions (
          cash_box_id, tx_type, direction, amount_cents,
          balance_before_cents, balance_after_cents,
          source_type, source_id, user_id, user_name_snapshot
        ) VALUES (?, 'cashier_closing_deposit', 'in', 100, 0, 100, 'cash_session', ?, ?, 'dup')`,
        mainBox.id,
        session.id,
        admin.id
      )
  );

  // Main box should now be 80_000 + 35_000 = 115_000
  const afterCloseBoxes = await svc.listCashBoxes(db);
  assert.equal(afterCloseBoxes.find((b) => b.id === mainBox.id)?.current_balance_cents, 115_000);

  // 8) Purchases, Supplier Payments & Expenses paid from Cash Box (no drawer double-deduction)
  const session2 = await svc.openCashSession(db, cashier, {
    opening_cash_cents: 50_000,
    opening_float_cents: 0,
  });
  const prod = await svc.createProduct(db, admin, {
    name_fr: 'Huile Test',
    name_ar: 'زيت تجريبي',
    purchase_price_cents: 1_000,
    unit_selling_price_cents: 1_500,
    initial_stock_qty: 0,
  });
  const sup = (await svc.createSupplier(db, admin, {
    name: 'Supplier CashBox',
    opening_balance_cents: 0,
  })) as { id: number };

  // Purchase invoice paid partially from bankBox (15_000 out of 25_000)
  const pur = (await svc.createPurchaseInvoice(db, admin, {
    supplier_id: sup.id,
    paid_cents: 15_000,
    pay_from_cash_register: true, // Should be ignored when cash_box_id is set!
    cash_box_id: bankBox.id,
    items: [{ product_id: prod.id, qty: 25, unit_cost_cents: 1_000 }],
  })) as unknown as { cash_box_id: number | null; cash_box_name: string | null };
  assert.equal(pur.cash_box_id, bankBox.id);
  assert.equal(pur.cash_box_name, 'Bank Reserve');

  // Expense (supplier_payment category) paid from mainBox (10_000) -> delegates once, no double deduction!
  const supExp = (await svc.createExpense(db, admin, {
    category: 'supplier_payment',
    supplier_id: sup.id,
    amount_cents: 10_000,
    description: 'Remaining supplier balance',
    deduct_from_cash_register: true,
    cash_box_id: mainBox.id,
  })) as { cash_box_id: number | null };
  assert.equal(supExp.cash_box_id, mainBox.id);

  // Regular expense paid from mainBox (3_000)
  await svc.createExpense(db, admin, {
    category: 'electricity',
    amount_cents: 3_000,
    description: 'Monthly electricity bill',
    deduct_from_cash_register: true,
    cash_box_id: mainBox.id,
  });

  // Active cash session drawer MUST remain untouched (50_000)!
  const activeAfter = await svc.getActiveCashSession(db, session2.terminal_id);
  assert.equal(activeAfter?.expected_cash_cents, 50_000);
  assert.equal(activeAfter?.cash_expenses_cents, 0);
  assert.equal(activeAfter?.supplier_payments_cents, 0);

  // Verify exact final balances:
  // bankBox: 40_000 - 15_000 = 25_000
  // mainBox: 115_000 - 10_000 - 3_000 = 102_000
  const finalBoxes = await svc.listCashBoxes(db);
  assert.equal(finalBoxes.find((b) => b.id === bankBox.id)?.current_balance_cents, 25_000);
  assert.equal(finalBoxes.find((b) => b.id === mainBox.id)?.current_balance_cents, 102_000);

  // 9) Deactivating a box prevents new operations
  await svc.updateCashBox(db, admin, bankBox.id, { is_active: false });
  await assert.rejects(
    () => svc.depositToCashBox(db, admin, bankBox.id, { amount_cents: 500 }),
    /inactive/
  );
  const activeList = await svc.listActiveCashBoxes(db);
  assert.equal(activeList.length, 1);
  assert.equal(activeList[0].id, mainBox.id);

  // 10) Statistics & Ledger filtering accuracy
  const statsAll = await svc.getCashBoxesStats(db);
  assert.equal(statsAll.summary.total_current_balance_cents, 127_000);
  assert.equal(statsAll.summary.total_boxes_count, 2);
  assert.equal(statsAll.summary.active_boxes_count, 1);
  assert.equal(statsAll.summary.deposits_count, 1);
  assert.equal(statsAll.summary.withdrawals_count, 1);
  assert.equal(statsAll.summary.transfers_count, 1);
  assert.equal(statsAll.summary.closing_deposits_count, 1);
  assert.equal(statsAll.summary.purchases_count, 2);
  assert.equal(statsAll.summary.expenses_count, 1);
  assert.equal(statsAll.summary.total_inflows_cents, 200_000); // 100k open + 25k dep + 40k xfer_in + 35k closing
  assert.equal(statsAll.summary.total_outflows_cents, 73_000); // 5k wdr + 40k xfer_out + 15k pur + 10k sup + 3k exp

  const xferLedger = await svc.listCashBoxTransactions(db, { txType: 'transfers' });
  assert.equal(xferLedger.total, 2);
  const mainStats = await svc.getCashBoxesStats(db, { cashBoxId: mainBox.id });
  assert.equal(mainStats.boxes.length, 1);
  assert.equal(mainStats.summary.total_current_balance_cents, 102_000);

  // 11) HTTP API RBAC & Immutability verification
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  const adminToken = createAuthToken(admin);
  const managerToken = createAuthToken(manager);
  const cashierToken = createAuthToken(cashier);

  // Authenticated non-admin CAN fetch active boxes for dropdowns
  const activeRes = await fetch(`${baseUrl}/cash-boxes/active`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(activeRes.status, 200);
  const activeJson = (await activeRes.json()) as Array<{ id: number }>;
  assert.equal(activeJson.length, 1);

  // Non-admin CANNOT access management, stats, transactions, or mutations
  for (const [method, url, body] of [
    ['GET', '/cash-boxes', undefined],
    ['GET', '/cash-boxes/stats', undefined],
    ['GET', '/cash-boxes/transactions', undefined],
    ['POST', '/cash-boxes', { name: 'Hack Box', opening_balance_cents: 0 }],
    ['POST', `/cash-boxes/${mainBox.id}/deposit`, { amount_cents: 100 }],
    ['POST', `/cash-boxes/${mainBox.id}/withdraw`, { amount_cents: 100 }],
    ['POST', '/cash-boxes/transfer', { source_cash_box_id: mainBox.id, destination_cash_box_id: bankBox.id, amount_cents: 100 }],
  ] as const) {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${managerToken}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 403, `Expected 403 for manager on ${method} ${url}`);
  }

  // Immutable ledger: NO DELETE endpoint exists
  const delRes = await fetch(`${baseUrl}/cash-boxes/transactions/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delRes.status, 404, 'Ledger transactions must not be deletable via API');

  // Admin can read stats over HTTP
  const statsRes = await fetch(`${baseUrl}/cash-boxes/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(statsRes.status, 200);
});

test('OmniPOS Loyalty Card & Points System: CRUD, barcode/phone lookup, rounding, product exclusion, redemption/rewards, returns, void sale, RBAC, and PG schema parity', async (t) => {
  const expressMod = await import('express');
  const express = expressMod.default;
  const http = await import('node:http');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { getPostgresSchemaSql, OMNIPOS_TABLES_IN_ORDER, SERIAL_TABLES } = await import('../server/dbPostgres.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-loyalty-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  let server: import('node:http').Server | null = null;

  t.after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1) PG schema & FK ordering parity
  const pgSql = getPostgresSchemaSql();
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS loyalty_customers/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS loyalty_rewards/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS loyalty_transactions/);
  assert.match(pgSql, /idx_loyalty_tx_sale_earn_unique/);
  assert.match(pgSql, /idx_loyalty_tx_sale_redeem_unique/);
  assert.match(pgSql, /idx_loyalty_tx_sale_void_unique/);
  assert.match(pgSql, /idx_loyalty_tx_sale_void_restore_unique/);
  assert.match(pgSql, /idx_loyalty_tx_return_unique/);
  const custIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('loyalty_customers');
  const salesIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('sales');
  const ltxIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('loyalty_transactions');
  assert.ok(custIdx >= 0 && custIdx < salesIdx, 'loyalty_customers must precede sales');
  assert.ok(ltxIdx > salesIdx, 'loyalty_transactions must follow sales');
  assert.ok(SERIAL_TABLES.includes('loyalty_customers'));
  assert.ok(SERIAL_TABLES.includes('loyalty_rewards'));
  assert.ok(SERIAL_TABLES.includes('loyalty_transactions'));

  // 2) Users & default settings (point value MUST default to 0 — no hardcoded value)
  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Loyalty',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier1',
    full_name: 'Cashier Loyalty',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const defaultLs = await svc.getLoyaltySettings(db);
  assert.equal(defaultLs.loyalty_enabled, true);
  assert.equal(defaultLs.loyalty_earn_amount_dzd, 100);
  assert.equal(defaultLs.loyalty_point_value_cents, 0);
  assert.equal(defaultLs.loyalty_allow_earn, true);
  assert.equal(defaultLs.loyalty_allow_redeem, true);

  // 3) Customer CRUD, normalized duplicate phone / card / barcode rejection
  const cust1 = await svc.createLoyaltyCustomer(db, cashier, {
    full_name: 'Karim Benali',
    phone: '0550 12-34-56',
    address: 'Alger Centre',
  });
  assert.ok(cust1.card_number.startsWith('FID-'));
  assert.ok(cust1.card_barcode.length >= 8);
  assert.equal(cust1.points_balance, 0);

  await assert.rejects(
    () =>
      svc.createLoyaltyCustomer(db, admin, {
        full_name: 'Duplicate Phone',
        phone: '0550123456',
      }),
    (err: { status?: number }) => err.status === 409
  );
  await assert.rejects(
    () =>
      svc.createLoyaltyCustomer(db, admin, {
        full_name: 'Duplicate Card',
        phone: '0550999888',
        card_number: cust1.card_number,
      }),
    (err: { status?: number }) => err.status === 409
  );
  await assert.rejects(
    () =>
      svc.createLoyaltyCustomer(db, admin, {
        full_name: 'Duplicate Barcode',
        phone: '0550999777',
        card_barcode: cust1.card_barcode,
      }),
    (err: { status?: number }) => err.status === 409
  );

  // Lookup by phone and by barcode
  const byPhone = await svc.lookupLoyaltyCustomer(db, '0550-12 34 56');
  assert.equal(byPhone?.id, cust1.id);
  const byBarcode = await svc.lookupLoyaltyCustomer(db, cust1.card_barcode);
  assert.equal(byBarcode?.id, cust1.id);

  // 4) Products (eligible & excluded) & Cash session
  const prodEligible = await svc.createProduct(db, admin, {
    name_fr: 'Café Moulu',
    name_ar: 'قهوة مطحونة',
    unit_barcode: '6130000000011',
    purchase_price_cents: 5000,
    unit_selling_price_cents: 10000, // 100 DZD
    initial_stock_qty: 200,
    loyalty_enabled: 1,
  });
  const prodOdd = await svc.createProduct(db, admin, {
    name_fr: 'Eau Minérale',
    name_ar: 'ماء معدني',
    unit_barcode: '6130000000028',
    purchase_price_cents: 10000,
    unit_selling_price_cents: 29900, // 299 DZD -> 2 pts (floor!)
    initial_stock_qty: 50,
    loyalty_enabled: 1,
  });
  const prodExcluded = await svc.createProduct(db, admin, {
    name_fr: 'Carte Recharge',
    name_ar: 'بطاقة تعبئة',
    unit_barcode: '6130000000035',
    purchase_price_cents: 90000,
    unit_selling_price_cents: 100000, // 1000 DZD -> 0 pts
    initial_stock_qty: 50,
    loyalty_enabled: 0,
  });

  const session = await svc.openCashSession(db, cashier, {
    opening_cash_cents: 0,
    opening_float_cents: 0,
    notes: 'Loyalty shift',
  });

  // 5) Exact earning rounding formula: 100->1, 500->5, 299->2, 2500->25, 5000->50
  const expectedEarn = [
    { prod: prodEligible, qty: 1, pts: 1 },   // 100 DZD -> 1
    { prod: prodEligible, qty: 5, pts: 5 },   // 500 DZD -> 5
    { prod: prodOdd, qty: 1, pts: 2 },        // 299 DZD -> 2 (floor)
    { prod: prodEligible, qty: 25, pts: 25 }, // 2500 DZD -> 25
    { prod: prodEligible, qty: 50, pts: 50 }, // 5000 DZD -> 50
  ];
  type SaleTestRow = {
    id: number;
    subtotal_cents?: number;
    loyalty_discount_cents?: number;
    total_cents: number;
    loyalty_points_earned?: number;
    loyalty_points_redeemed?: number;
    loyalty_points_balance_after?: number | null;
    status?: string;
  };
  let runningPoints = 0;
  for (const c of expectedEarn) {
    const s = (await svc.createSale(db, cashier, {
      items: [{ product_id: c.prod.id, qty: c.qty, is_pack: false }],
      amount_received_cents: c.prod.unit_selling_price_cents * c.qty,
      customer_id: cust1.id,
    })) as unknown as SaleTestRow;
    runningPoints += c.pts;
    assert.equal(s.loyalty_points_earned, c.pts);
    assert.equal(s.loyalty_points_balance_after, runningPoints);
  }
  assert.equal(runningPoints, 83); // 1+5+2+25+50

  // 6) Excluded product gives 0 points; mixed cart earns only on eligible portion
  const mixedSale = (await svc.createSale(db, cashier, {
    items: [
      { product_id: prodEligible.id, qty: 4, is_pack: false }, // 400 DZD -> 4 pts
      { product_id: prodExcluded.id, qty: 2, is_pack: false }, // 2000 DZD -> 0 pts
    ],
    amount_received_cents: 240000,
    customer_id: cust1.id,
  })) as unknown as SaleTestRow;
  assert.equal(mixedSale.loyalty_points_earned, 4);
  runningPoints += 4; // 87

  // Toggling prodEligible -> excluded applies ONLY to future sales (past snapshot stays intact)
  await svc.updateProduct(db, admin, prodEligible.id, { loyalty_enabled: 0 }, true);
  const futureExcludedSale = (await svc.createSale(db, cashier, {
    items: [{ product_id: prodEligible.id, qty: 5, is_pack: false }],
    amount_received_cents: 50000,
    customer_id: cust1.id,
  })) as unknown as SaleTestRow;
  assert.equal(futureExcludedSale.loyalty_points_earned, 0);
  // Restore eligible for remaining checks
  await svc.updateProduct(db, admin, prodEligible.id, { loyalty_enabled: 1 }, true);

  // 7) Idempotency: duplicate idempotency_key does NOT double-earn
  const idemSale1 = (await svc.createSale(db, cashier, {
    idempotency_key: 'loyalty-idem-001',
    items: [{ product_id: prodEligible.id, qty: 3, is_pack: false }], // 300 DZD -> 3 pts
    amount_received_cents: 30000,
    customer_id: cust1.id,
  })) as unknown as SaleTestRow;
  const idemSale2 = (await svc.createSale(db, cashier, {
    idempotency_key: 'loyalty-idem-001',
    items: [{ product_id: prodEligible.id, qty: 3, is_pack: false }],
    amount_received_cents: 30000,
    customer_id: cust1.id,
  })) as unknown as SaleTestRow;
  assert.equal(idemSale1.id, idemSale2.id);
  runningPoints += 3; // 90
  assert.equal((await svc.getLoyaltyCustomerDetail(db, cust1.id)).customer.points_balance, runningPoints);

  // Unique partial index blocks duplicate earn at DB level too
  await assert.rejects(() =>
    db.run(
      `INSERT INTO loyalty_transactions (
        customer_id, tx_type, points_delta, balance_before, balance_after,
        sale_id, user_id, user_name_snapshot
      ) VALUES (?, 'earn', 5, 90, 95, ?, ?, 'Test')`,
      cust1.id,
      idemSale1.id,
      admin.id
    )
  );

  // 8) Reissue lost card preserves balance & history
  const oldBarcode = cust1.card_barcode;
  const reissued = await svc.reissueLoyaltyCard(db, admin, cust1.id, 'Carte perdue');
  assert.notEqual(reissued.card_barcode, oldBarcode);
  assert.equal(reissued.points_balance, runningPoints);
  assert.equal(await svc.lookupLoyaltyCustomer(db, oldBarcode), null);
  assert.equal((await svc.lookupLoyaltyCustomer(db, reissued.card_barcode))?.id, cust1.id);
  const detailAfterReissue = await svc.getLoyaltyCustomerDetail(db, cust1.id);
  assert.ok(detailAfterReissue.transactions.some((tx) => tx.tx_type === 'card_reissue'));

  // 9) Redemption guards when point value is 0 (default)
  await assert.rejects(
    () =>
      svc.createSale(db, cashier, {
        items: [{ product_id: prodEligible.id, qty: 5, is_pack: false }],
        amount_received_cents: 50000,
        customer_id: cust1.id,
        loyalty_points_to_redeem: 10,
      }),
    (err: { code?: string }) => err.code === 'LOYALTY_POINT_VALUE_NOT_SET'
  );

  // Configure point value = 10 DZD (1000 cents) and min redeem = 20 pts
  await svc.updateLoyaltySettings(db, admin, {
    loyalty_point_value_cents: 1000,
    loyalty_min_redeem_points: 20,
  });

  await assert.rejects(
    () =>
      svc.createSale(db, cashier, {
        items: [{ product_id: prodEligible.id, qty: 5, is_pack: false }],
        amount_received_cents: 50000,
        customer_id: cust1.id,
        loyalty_points_to_redeem: 10,
      }),
    (err: { code?: string }) => err.code === 'LOYALTY_MIN_REDEEM'
  );

  await assert.rejects(
    () =>
      svc.createSale(db, cashier, {
        items: [{ product_id: prodEligible.id, qty: 10, is_pack: false }],
        amount_received_cents: 100000,
        customer_id: cust1.id,
        loyalty_points_to_redeem: 999,
      }),
    (err: { code?: string }) => err.code === 'LOYALTY_INSUFFICIENT_POINTS'
  );

  // Valid direct redemption: 1000 DZD cart, redeem 20 pts (-200 DZD) -> payable 800 DZD -> earn 8 pts
  const redeemSale = (await svc.createSale(db, cashier, {
    items: [{ product_id: prodEligible.id, qty: 10, is_pack: false }], // 1000 DZD
    amount_received_cents: 80000,
    customer_id: cust1.id,
    loyalty_points_to_redeem: 20,
  })) as unknown as SaleTestRow;
  assert.equal(redeemSale.subtotal_cents, 100000);
  assert.equal(redeemSale.loyalty_discount_cents, 20000);
  assert.equal(redeemSale.total_cents, 80000);
  assert.equal(redeemSale.loyalty_points_redeemed, 20);
  assert.equal(redeemSale.loyalty_points_earned, 8);
  runningPoints = runningPoints - 20 + 8; // 78
  assert.equal(redeemSale.loyalty_points_balance_after, runningPoints);

  // Reward CRUD & redemption: 30 pts -> 500 DZD discount
  const reward = await svc.createLoyaltyReward(db, admin, {
    name_fr: 'Bon 500 DA',
    name_ar: 'قسيمة 500 دج',
    points_cost: 30,
    discount_cents: 50000,
  });
  const rewardSale = (await svc.createSale(db, cashier, {
    items: [{ product_id: prodEligible.id, qty: 12, is_pack: false }], // 1200 DZD
    amount_received_cents: 70000, // 1200 - 500 = 700 DZD
    customer_id: cust1.id,
    loyalty_reward_id: reward.id,
  })) as unknown as SaleTestRow;
  assert.equal(rewardSale.loyalty_discount_cents, 50000);
  assert.equal(rewardSale.total_cents, 70000);
  assert.equal(rewardSale.loyalty_points_redeemed, 30);
  assert.equal(rewardSale.loyalty_points_earned, 7);
  runningPoints = runningPoints - 30 + 7; // 55
  assert.equal(rewardSale.loyalty_points_balance_after, runningPoints);

  // 10) Return reversal: linked to mixedSale (where prodExcluded had snapshot 0!) -> only eligible item reverses
  const ret = (await svc.createReturn(db, cashier, {
    sale_id: mixedSale.id,
    items: [
      { product_id: prodEligible.id, qty: 2, condition: 'sellable' }, // 200 DZD -> -2 pts
      { product_id: prodExcluded.id, qty: 1, condition: 'sellable' }, // 1000 DZD -> 0 pts (excluded)
    ],
    notes: 'Partial return',
  })) as unknown as { loyalty_points_reversed?: number };
  assert.equal(ret.loyalty_points_reversed, 2);
  runningPoints -= 2; // 53
  assert.equal((await svc.getLoyaltyCustomerDetail(db, cust1.id)).customer.points_balance, runningPoints);

  // 11) Void sale (Admin/Manager): restores stock, reverses cash, reverses earned & restores redeemed points
  const stockBeforeVoid = (await svc.getProductById(db, prodEligible.id))!.stock_qty;
  const activeBeforeVoid = await svc.getActiveCashSession(db, session.terminal_id);
  const voided = (await svc.voidSale(db, admin, redeemSale.id, 'Erreur caisse')) as unknown as SaleTestRow;
  assert.equal(voided.status, 'voided');
  assert.equal((await svc.getProductById(db, prodEligible.id))!.stock_qty, stockBeforeVoid + 10);
  const activeAfterVoid = await svc.getActiveCashSession(db, session.terminal_id);
  assert.equal(
    activeAfterVoid!.expected_cash_cents,
    activeBeforeVoid!.expected_cash_cents - redeemSale.total_cents
  );
  // Voiding redeemSale reversed +8 earned and restored 20 redeemed => +12 net
  runningPoints = runningPoints - 8 + 20; // 65
  assert.equal((await svc.getLoyaltyCustomerDetail(db, cust1.id)).customer.points_balance, runningPoints);

  // Double void is rejected
  await assert.rejects(() => svc.voidSale(db, admin, redeemSale.id, 'Again'));

  // Voided sale must be excluded from dashboard stats revenue
  const dash = await svc.getDashboardMetrics(db);
  const rawActiveSum = await db.get<{ total: number }>(
    `SELECT COALESCE(SUM(total_cents), 0) as total FROM sales WHERE status != 'voided'`
  );
  assert.equal(dash.kpis.total_sales_cents, rawActiveSum!.total);

  // 12) Manual adjustment requires notes, records actor, blocks negative balance
  await assert.rejects(() => svc.adjustLoyaltyPoints(db, admin, cust1.id, 10, '   '));
  await assert.rejects(
    () => svc.adjustLoyaltyPoints(db, admin, cust1.id, -9999, 'Too big'),
    (err: { code?: string }) => err.code === 'LOYALTY_NEGATIVE_BALANCE'
  );
  const adjusted = await svc.adjustLoyaltyPoints(db, admin, cust1.id, 5, 'Geste commercial');
  assert.equal(adjusted.customer.points_balance, runningPoints + 5);
  assert.equal(adjusted.transactions[0].user_id, admin.id);
  assert.equal(adjusted.transactions[0].user_name_snapshot, admin.full_name);

  // 13) HTTP API RBAC verification
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const cashierToken = createAuthToken(cashier);
  const adminToken = createAuthToken(admin);

  // Cashier CAN lookup & read loyalty settings
  assert.equal(
    (
      await fetch(`${baseUrl}/loyalty/customers/lookup?q=${encodeURIComponent(reissued.card_barcode)}`, {
        headers: { Authorization: `Bearer ${cashierToken}` },
      })
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/loyalty/settings`, {
        headers: { Authorization: `Bearer ${cashierToken}` },
      })
    ).status,
    200
  );

  // Cashier CANNOT update settings, create rewards, adjust points, or void sales
  for (const [method, url, body] of [
    ['PUT', '/loyalty/settings', { loyalty_point_value_cents: 500 }],
    ['POST', '/loyalty/rewards', { name_fr: 'Hack', name_ar: 'هاك', points_cost: 1, discount_cents: 99999 }],
    ['POST', `/loyalty/customers/${cust1.id}/adjust`, { points_delta: 500, notes: 'Free pts' }],
    ['POST', `/sales/${rewardSale.id}/void`, { reason: 'Hack void' }],
  ] as const) {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${cashierToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 403, `Expected 403 for cashier on ${method} ${url}`);
  }

  // Admin CAN update settings
  assert.equal(
    (
      await fetch(`${baseUrl}/loyalty/settings`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ loyalty_earn_amount_dzd: 100 }),
      })
    ).status,
    200
  );
});

test('OmniPOS Employee Payroll Management: PG parity, settings, profiles, clock-in/out snapshots, adjustments, atomic cash box & register payments, monthly reports, and RBAC', async (t) => {
  const expressMod = await import('express');
  const express = expressMod.default;
  const http = await import('node:http');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { getPostgresSchemaSql, OMNIPOS_TABLES_IN_ORDER, SERIAL_TABLES } = await import('../server/dbPostgres.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-payroll-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  let server: import('node:http').Server | null = null;

  t.after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1) PostgreSQL schema & ordering parity
  const pgSql = getPostgresSchemaSql();
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS employee_payroll_profiles/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS employee_attendance/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS employee_payroll_adjustments/);
  assert.match(pgSql, /CREATE TABLE IF NOT EXISTS employee_salary_payments/);
  assert.match(pgSql, /idx_attendance_open_unique/);

  const cbTxIdx = OMNIPOS_TABLES_IN_ORDER.indexOf('cash_box_transactions');
  for (const tbl of [
    'employee_payroll_profiles',
    'employee_attendance',
    'employee_payroll_adjustments',
    'employee_salary_payments',
  ] as const) {
    const idx = OMNIPOS_TABLES_IN_ORDER.indexOf(tbl);
    assert.ok(idx > cbTxIdx, `${tbl} must follow cash_box_transactions`);
  }
  assert.ok(SERIAL_TABLES.includes('employee_attendance'));
  assert.ok(SERIAL_TABLES.includes('employee_payroll_adjustments'));
  assert.ok(SERIAL_TABLES.includes('employee_salary_payments'));

  // 2) Users & default payroll settings (NO hardcoded wage/minute rate)
  const admin = await svc.bootstrapAdmin(db, {
    username: 'admin',
    full_name: 'Admin Paie',
    password: 'StrongPassword123',
    seed_catalog: false,
  });
  const manager = await svc.createUser(db, admin, {
    username: 'manager1',
    full_name: 'Manager Paie',
    password: 'ManagerPassword123',
    role: 'manager',
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'cashier1',
    full_name: 'Caissier Paie',
    password: 'CashierPassword123',
    role: 'cashier',
  });

  const defaults = await svc.getPayrollSettings(db);
  assert.equal(defaults.payroll_default_minute_rate_cents, 0);
  assert.equal(defaults.payroll_default_work_hours_per_day, 8);

  const month = '2026-12';
  const initialOverview = await svc.getPayrollOverview(db, month);
  assert.equal(initialOverview.employees.length, 3);
  assert.ok(initialOverview.employees.some((e) => e.user_id === admin.id));
  assert.ok(initialOverview.employees.some((e) => e.user_id === manager.id));
  assert.ok(initialOverview.employees.some((e) => e.user_id === cashier.id));

  // 3) Settings update & validation
  await assert.rejects(() =>
    svc.updatePayrollSettings(db, admin, { payroll_default_minute_rate_cents: -10 })
  );
  const updatedSettings = await svc.updatePayrollSettings(db, admin, {
    payroll_default_minute_rate_cents: 250, // 2.50 DZD/min
    payroll_default_work_hours_per_day: 8,
  });
  assert.equal(updatedSettings.payroll_default_minute_rate_cents, 250);

  // 4) Configure employee profiles: monthly_fixed (admin), per_minute global (cashier), per_minute override (manager)
  await svc.upsertEmployeePayrollProfile(db, admin, admin.id, {
    pay_mode: 'monthly_fixed',
    monthly_salary_cents: 6000000, // 60,000 DZD
    job_title: 'Gérant',
  });
  await svc.upsertEmployeePayrollProfile(db, admin, cashier.id, {
    pay_mode: 'per_minute',
    minute_rate_cents: null, // uses global 250 cents/min
    job_title: 'Caissier',
  });
  await svc.upsertEmployeePayrollProfile(db, admin, manager.id, {
    pay_mode: 'per_minute',
    minute_rate_cents: 400, // custom override: 4.00 DZD/min
    job_title: 'Responsable',
  });

  // 5) Clock-in, duplicate clock-in guard, clock-out with break deduction & rate snapshot
  const shift1 = await svc.clockInEmployee(db, cashier, {
    clock_in_at: '2026-12-05T08:00:00',
    work_date: '2026-12-05',
    notes: 'Shift matin',
  });
  assert.equal(shift1.status, 'open');
  assert.equal(shift1.minute_rate_cents_snapshot, 250);
  assert.equal((await svc.getMyOpenAttendance(db, cashier.id))?.id, shift1.id);

  await assert.rejects(
    () =>
      svc.clockInEmployee(db, cashier, {
        clock_in_at: '2026-12-05T09:00:00',
        work_date: '2026-12-05',
      }),
    (err: { code?: string }) => err.code === 'ALREADY_CLOCKED_IN'
  );

  // 4h (240 min) - 30 min break = 210 min * 250 cents = 52,500 cents (525 DZD)
  const closedShift1 = await svc.clockOutEmployee(db, cashier, shift1.id, {
    clock_out_at: '2026-12-05T12:00:00',
    break_minutes: 30,
  });
  assert.equal(closedShift1.status, 'closed');
  assert.equal(closedShift1.worked_minutes, 210);
  assert.equal(closedShift1.earned_cents, 52500);
  assert.equal(await svc.getMyOpenAttendance(db, cashier.id), null);

  // Changing global rate later MUST NOT retroactively alter closedShift1's snapshot or earnings
  await svc.updatePayrollSettings(db, admin, { payroll_default_minute_rate_cents: 500 });
  const shift1Reloaded = (await svc.listAttendance(db, { periodMonth: month, userId: cashier.id }))[0];
  assert.equal(shift1Reloaded.minute_rate_cents_snapshot, 250);
  assert.equal(shift1Reloaded.earned_cents, 52500);
  // Restore global rate to 250
  await svc.updatePayrollSettings(db, admin, { payroll_default_minute_rate_cents: 250 });

  // 6) Manual shift CRUD + invalid time range rejection
  await assert.rejects(() =>
    svc.createManualAttendance(db, admin, {
      user_id: cashier.id,
      work_date: '2026-12-06',
      clock_in_at: '2026-12-06T14:00:00',
      clock_out_at: '2026-12-06T10:00:00',
    })
  );
  const manualShift = await svc.createManualAttendance(db, admin, {
    user_id: cashier.id,
    work_date: '2026-12-06',
    clock_in_at: '2026-12-06T08:00:00',
    clock_out_at: '2026-12-06T16:00:00', // 480 min * 250 = 120,000 cents
    break_minutes: 0,
    notes: 'Journée complète',
  });
  assert.equal(manualShift.worked_minutes, 480);
  assert.equal(manualShift.earned_cents, 120000);

  const editedManual = await svc.updateAttendance(db, admin, manualShift.id, {
    break_minutes: 60, // 420 min * 250 = 105,000 cents
  });
  assert.equal(editedManual.worked_minutes, 420);
  assert.equal(editedManual.earned_cents, 105000);

  const tempShift = await svc.createManualAttendance(db, admin, {
    user_id: manager.id,
    work_date: '2026-12-07',
    clock_in_at: '2026-12-07T09:00:00',
    clock_out_at: '2026-12-07T10:00:00',
  });
  assert.equal(tempShift.minute_rate_cents_snapshot, 400);
  assert.equal(tempShift.earned_cents, 24000);
  await svc.deleteAttendance(db, admin, tempShift.id);

  // Cashier total base earned = 52,500 + 105,000 = 157,500 cents (630 min)

  // 7) Cash box & cash session setup
  const mainBox = await svc.createCashBox(db, admin, {
    name: 'Caisse Paie Principale',
    opening_balance_cents: 5000000, // 50,000 DZD
  });
  const smallBox = await svc.createCashBox(db, admin, {
    name: 'Petite Caisse',
    opening_balance_cents: 10000, // 100 DZD
  });
  const session = await svc.openCashSession(db, cashier, {
    opening_cash_cents: 500000, // 5,000 DZD
    opening_float_cents: 0,
    notes: 'Session test paie',
  });

  // 8) Absences, manual deductions, and disbursed advance from cash box
  const absence = await svc.createPayrollAdjustment(db, admin, {
    user_id: cashier.id,
    entry_type: 'absence',
    entry_date: '2026-12-08',
    period_month: month,
    absence_days: 1,
    amount_cents: 10000, // 100 DZD
    notes: 'Absence non justifiée',
  });
  assert.equal(absence.expenseCreated, false);

  const deduction = await svc.createPayrollAdjustment(db, admin, {
    user_id: cashier.id,
    entry_type: 'deduction',
    entry_date: '2026-12-09',
    period_month: month,
    amount_cents: 7500, // 75 DZD
    notes: 'Retenue retard',
  });
  assert.equal(deduction.expenseCreated, false);

  const advance = await svc.createPayrollAdjustment(db, admin, {
    user_id: cashier.id,
    entry_type: 'advance',
    entry_date: '2026-12-10',
    period_month: month,
    amount_cents: 40000, // 400 DZD
    cash_box_id: mainBox.id,
    notes: 'Avance mi-mois',
  });
  assert.equal(advance.expenseCreated, true);
  assert.equal(advance.cashBoxUpdated, true);

  // Verify expense & cash box balance updated atomically
  const advExp = await db.get<{ category: string; amount_cents: number; cash_box_id: number }>(
    'SELECT category, amount_cents, cash_box_id FROM expenses WHERE id = ?',
    advance.adjustment.expense_id
  );
  assert.equal(advExp?.category, 'salaries');
  assert.equal(advExp?.amount_cents, 40000);
  assert.equal(advExp?.cash_box_id, mainBox.id);

  const boxAfterAdv = await db.get<{ current_balance_cents: number }>(
    'SELECT current_balance_cents FROM cash_boxes WHERE id = ?',
    mainBox.id
  );
  assert.equal(boxAfterAdv?.current_balance_cents, 4960000);

  // Deleting a disbursed advance MUST fail with LINKED_TO_EXPENSE
  await assert.rejects(
    () => svc.deletePayrollAdjustment(db, admin, advance.adjustment.id),
    (err: { code?: string }) => err.code === 'LINKED_TO_EXPENSE'
  );

  // 9) Salary payments: insufficient balance rollback, partial from cash box, partial from cash register
  const expCountBefore = (await db.get<{ c: number }>('SELECT COUNT(*) as c FROM expenses'))!.c;
  const payCountBefore = (await db.get<{ c: number }>('SELECT COUNT(*) as c FROM employee_salary_payments'))!.c;
  await assert.rejects(
    () =>
      svc.recordSalaryPayment(db, admin, {
        user_id: cashier.id,
        period_month: month,
        payment_date: '2026-12-15',
        amount_cents: 50000, // > 100 DZD in smallBox
        payment_kind: 'partial',
        payment_source: 'cash_box',
        cash_box_id: smallBox.id,
      }),
    (err: { code?: string }) => err.code === 'INSUFFICIENT_CASH_BOX_BALANCE'
  );
  assert.equal((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM expenses'))!.c, expCountBefore);
  assert.equal((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM employee_salary_payments'))!.c, payCountBefore);
  assert.equal(
    (await db.get<{ current_balance_cents: number }>('SELECT current_balance_cents FROM cash_boxes WHERE id = ?', smallBox.id))!
      .current_balance_cents,
    10000
  );

  // Partial payment 50,000 cents from mainBox
  const pay1 = await svc.recordSalaryPayment(db, admin, {
    user_id: cashier.id,
    period_month: month,
    payment_date: '2026-12-15',
    amount_cents: 50000,
    payment_kind: 'partial',
    payment_source: 'cash_box',
    cash_box_id: mainBox.id,
    notes: 'Acompte 1',
  });
  assert.equal(pay1.cashBoxUpdated, true);
  assert.equal(
    (await db.get<{ current_balance_cents: number }>('SELECT current_balance_cents FROM cash_boxes WHERE id = ?', mainBox.id))!
      .current_balance_cents,
    4910000
  );

  // Partial payment 20,000 cents from open cash register session
  const pay2 = await svc.recordSalaryPayment(
    db,
    admin,
    {
      user_id: cashier.id,
      period_month: month,
      payment_date: '2026-12-20',
      amount_cents: 20000,
      payment_kind: 'partial',
      payment_source: 'cash_register',
      notes: 'Paiement caisse POS',
    },
    { terminalId: session.terminal_id }
  );
  assert.equal(pay2.cashSessionUpdated, true);
  const activeSessionAfter = await svc.getActiveCashSession(db, session.terminal_id);
  assert.equal(activeSessionAfter!.cash_expenses_cents, 20000);
  assert.equal(activeSessionAfter!.expected_cash_cents, 480000);
  const mov = await db.get<{ movement_type: string; amount_cents: number }>(
    'SELECT movement_type, amount_cents FROM cash_movements WHERE reference_type = ? AND reference_id = ?',
    'expense',
    pay2.expenseId
  );
  assert.equal(mov?.movement_type, 'expense');
  assert.equal(mov?.amount_cents, -20000);

  // 10) Verify exact monthly math for cashier report
  // base = 157,500 | absence = 10,000 | deduction = 7,500 => net_salary = 140,000
  // advances = 40,000 => net_payable = 100,000
  // paid = 50,000 + 20,000 = 70,000 => remaining_due = 30,000
  const report = await svc.getEmployeeMonthlyReport(db, cashier.id, month);
  assert.equal(report.summary.worked_minutes, 630);
  assert.equal(report.summary.base_earned_cents, 157500);
  assert.equal(report.summary.absence_days, 1);
  assert.equal(report.summary.absence_deductions_cents, 10000);
  assert.equal(report.summary.deductions_cents, 7500);
  assert.equal(report.summary.advances_cents, 40000);
  assert.equal(report.summary.net_salary_cents, 140000);
  assert.equal(report.summary.net_payable_cents, 100000);
  assert.equal(report.summary.paid_cents, 70000);
  assert.equal(report.summary.remaining_due_cents, 30000);
  assert.equal(report.attendance.length, 2);
  assert.equal(report.adjustments.length, 3);
  assert.equal(report.payments.length, 2);

  // Verify monthly_fixed admin report (60,000 DZD = 6,000,000 cents)
  const adminReport = await svc.getEmployeeMonthlyReport(db, admin.id, month);
  assert.equal(adminReport.summary.base_earned_cents, 6000000);
  assert.equal(adminReport.summary.remaining_due_cents, 6000000);

  // 11) HTTP API RBAC verification
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, dbPath, backupDir }));
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const cashierToken = createAuthToken(cashier);
  const adminToken = createAuthToken(admin);

  // Cashier CAN read own status & clock-in/out self
  assert.equal(
    (
      await fetch(`${baseUrl}/payroll/my-status`, {
        headers: { Authorization: `Bearer ${cashierToken}` },
      })
    ).status,
    200
  );
  const ciRes = await fetch(`${baseUrl}/payroll/clock-in`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clock_in_at: '2026-12-21T08:00:00',
      work_date: '2026-12-21',
      notes: 'Self clock-in',
    }),
  });
  assert.equal(ciRes.status, 201);
  const ciJson = (await ciRes.json()) as { id: number };
  assert.equal(
    (
      await fetch(`${baseUrl}/payroll/attendance/${ciJson.id}/clock-out`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clock_out_at: '2026-12-21T09:00:00',
          break_minutes: 0,
        }),
      })
    ).status,
    200
  );

  // Cashier CANNOT clock in another employee or access admin payroll endpoints
  for (const [method, url, body] of [
    ['POST', '/payroll/clock-in', { user_id: manager.id }],
    ['GET', `/payroll/overview?month=${month}`, undefined],
    ['GET', '/payroll/settings', undefined],
    ['PUT', '/payroll/settings', { payroll_default_minute_rate_cents: 999 }],
    ['PUT', `/payroll/profiles/${cashier.id}`, { monthly_salary_cents: 999999 }],
    ['POST', '/payroll/payments', { user_id: cashier.id, amount_cents: 1000, cash_box_id: mainBox.id }],
    ['POST', '/payroll/adjustments', { user_id: cashier.id, entry_type: 'advance', amount_cents: 1000 }],
    ['GET', `/payroll/reports/${cashier.id}?month=${month}`, undefined],
  ] as const) {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${cashierToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, 403, `Expected 403 for cashier on ${method} ${url}`);
  }

  // Admin CAN access overview & update settings
  assert.equal(
    (
      await fetch(`${baseUrl}/payroll/overview?month=${month}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(`${baseUrl}/payroll/settings`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payroll_default_minute_rate_cents: 300 }),
      })
    ).status,
    200
  );
});

test('OmniPOS License Recovery Resilience: transient DPAPI/CNG failures and temporary fingerprint drift never wipe an active permanent license', async (t) => {
  const crypto = await import('node:crypto');
  const {
    activateLicenseKey,
    clearLicenseMemoryCache,
    getAppLicenseAnchorPath,
    getLicenseStatus,
    signPermanentLicenseKey,
  } = await import('../server/licenseService.ts');

  const { publicKey: vendorPub, privateKey: vendorPriv } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const ecPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecSpkiB64 = ecPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');

  const workingCng = {
    getIdentityWithProof: (challengeBytes: Buffer) => ({
      devicePublicKeySpkiB64: ecSpkiB64,
      signatureIeeeP1363: crypto.sign('sha256', challengeBytes, {
        key: ecPair.privateKey,
        dsaEncoding: 'ieee-p1363',
      }),
      backend: 'windows-cng-tpm' as const,
      tpmHardwareBacked: true,
    }),
  };
  const failingCng = {
    getIdentityWithProof: () => {
      throw new Error('TPM_PROVIDER_TEMPORARILY_UNAVAILABLE');
    },
  };

  let dpapiTransientDown = false;
  const secretKey = crypto.createHash('sha256').update('resilience-dpapi-secret').digest();
  const dpapiAdapter = {
    protect: (plain: string, entropy: string) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', secretKey, iv);
      cipher.setAAD(Buffer.from(entropy, 'utf8'));
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return JSON.stringify({
        v: 1,
        mech: 'windows-dpapi',
        data: Buffer.concat([iv, tag, data]).toString('base64'),
      });
    },
    unprotect: (sealed: string, entropy: string) =>
      dpapiAdapter.unprotectWithStatus(sealed, entropy).value,
    unprotectWithStatus: (sealed: string, entropy: string) => {
      if (dpapiTransientDown) {
        return { value: null, transientError: true };
      }
      try {
        const parsed = JSON.parse(sealed) as { v?: number; mech?: string; data?: string };
        if (parsed.v !== 1 || parsed.mech !== 'windows-dpapi' || !parsed.data) {
          return { value: null, transientError: false };
        }
        const buf = Buffer.from(parsed.data, 'base64');
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(12, 28);
        const data = buf.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey, iv);
        decipher.setAAD(Buffer.from(entropy, 'utf8'));
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
        return { value: plain, transientError: false };
      } catch {
        return { value: null, transientError: false };
      }
    },
  };

  let regVal: string | undefined;
  const registryAdapter = {
    read: () => regVal,
    write: (s: string) => {
      regVal = s;
    },
  };

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-license-resilience-'));
  const dbPath = path.join(tmpRoot, 'omnipos.db');
  const osAnchorPath = path.join(tmpRoot, 'os-persist', 'omnipos-license-state.lic');
  const db = createDatabase(dbPath);
  t.after(async () => {
    clearLicenseMemoryCache();
    try {
      await db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const baseOpts = {
    machineIdOverride: 'STABLE-WIN-MACHINE-01',
    publicKeyPemOverride: vendorPub,
    osAnchorPath,
    registryAdapter,
    deviceCryptoAdapter: workingCng,
    dpapiAdapter,
  };

  // 1) Activate permanent v2 license
  const pre = await getLicenseStatus(db, dbPath, 'POS-MAIN', baseOpts);
  const key = signPermanentLicenseKey(vendorPriv, {
    serverRegistrationCode: pre.serverRegistrationCode,
    maxDevices: 4,
    customerName: 'Resilience Test Store',
  });
  const act = await activateLicenseKey(db, dbPath, key.activationKey, 'POS-MAIN', baseOpts);
  assert.equal(act.isLicensed, true);
  assert.equal(act.mode, 'licensed');

  const savedAppAnchor = fs.readFileSync(getAppLicenseAnchorPath(dbPath), 'utf8');
  const savedOsAnchor = fs.readFileSync(osAnchorPath, 'utf8');
  const savedReg = regVal;

  // 2) Simulate app restart with transient DPAPI timeout -> MUST block that call, MUST NOT overwrite anchors!
  clearLicenseMemoryCache();
  dpapiTransientDown = true;
  const duringDpapiOutage = await getLicenseStatus(db, dbPath, 'POS-MAIN', baseOpts);
  assert.equal(duringDpapiOutage.isLicensed, false);
  assert.equal(fs.readFileSync(getAppLicenseAnchorPath(dbPath), 'utf8'), savedAppAnchor);
  assert.equal(fs.readFileSync(osAnchorPath, 'utf8'), savedOsAnchor);
  assert.equal(regVal, savedReg);

  // Recover DPAPI -> permanent license MUST still be active!
  dpapiTransientDown = false;
  const afterDpapiRecover = await getLicenseStatus(db, dbPath, 'POS-MAIN', baseOpts);
  assert.equal(afterDpapiRecover.isLicensed, true);
  assert.equal(afterDpapiRecover.mode, 'licensed');
  assert.equal(afterDpapiRecover.clockTampered, false);

  // 3) Simulate app restart with transient Windows CNG failure -> MUST block that call, MUST NOT overwrite with DK-UNVERIFIED!
  clearLicenseMemoryCache();
  const duringCngOutage = await getLicenseStatus(db, dbPath, 'POS-MAIN', {
    ...baseOpts,
    deviceCryptoAdapter: failingCng,
  });
  assert.equal(duringCngOutage.isLicensed, false);
  assert.equal(duringCngOutage.blockReason, 'DEVICE_IDENTITY_MISMATCH');
  assert.equal(fs.readFileSync(getAppLicenseAnchorPath(dbPath), 'utf8'), savedAppAnchor);

  // Recover CNG -> permanent license MUST still be active!
  const afterCngRecover = await getLicenseStatus(db, dbPath, 'POS-MAIN', baseOpts);
  assert.equal(afterCngRecover.isLicensed, true);
  assert.equal(afterCngRecover.mode, 'licensed');

  // 4) Simulate temporary hardware fingerprint shift (e.g. transient WMI/NIC change) -> MUST NOT wipe anchors!
  clearLicenseMemoryCache();
  const duringFpShift = await getLicenseStatus(db, dbPath, 'POS-MAIN', {
    ...baseOpts,
    machineIdOverride: 'TEMP-SHIFTED-MACHINE-FP',
  });
  assert.equal(duringFpShift.isLicensed, false);
  assert.equal(fs.readFileSync(getAppLicenseAnchorPath(dbPath), 'utf8'), savedAppAnchor);
  assert.equal(fs.readFileSync(osAnchorPath, 'utf8'), savedOsAnchor);
  assert.equal(regVal, savedReg);

  // Return to real fingerprint -> permanent license MUST immediately recover!
  const afterFpRecover = await getLicenseStatus(db, dbPath, 'POS-MAIN', baseOpts);
  assert.equal(afterFpRecover.isLicensed, true);
  assert.equal(afterFpRecover.mode, 'licensed');

  // 5) Secondary anchor transient read error does NOT flag valid permanent license as tampered
  let transientCalls = 0;
  const healthyPlusOneTransient = await getLicenseStatus(db, dbPath, 'POS-MAIN', {
    ...baseOpts,
    dpapiAdapter: {
      ...dpapiAdapter,
      unprotectWithStatus: (sealed, entropy) => {
        if (transientCalls === 0) {
          transientCalls += 1;
          return { value: null, transientError: true };
        }
        return dpapiAdapter.unprotectWithStatus(sealed, entropy);
      },
    },
  });
  assert.equal(healthyPlusOneTransient.isLicensed, true);
  assert.equal(healthyPlusOneTransient.mode, 'licensed');
});

test('OmniPOS Product Discounts & Promotions: percentage/fixed, duration, quantity cap split, auto-revert, void restore, loyalty parity, pack guard, PG schema parity, and RBAC', async (t) => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { PosCache } = await import('../server/cache/posCache.ts');
  const { createApiRouter } = await import('../server/routes.ts');
  const { createAuthToken } = await import('../server/security.ts');
  const { OMNIPOS_TABLES_IN_ORDER, SERIAL_TABLES } = await import('../server/dbPostgres.ts');
  const { calculateEffectiveLinePricing } = await import('../src/utils/posCart.ts');

  // 1) Dual DB schema parity checks
  assert.equal(OMNIPOS_TABLES_IN_ORDER.includes('product_discounts'), true);
  assert.equal(SERIAL_TABLES.includes('product_discounts'), true);
  const pgSource = fs.readFileSync(path.join(process.cwd(), 'server', 'dbPostgres.ts'), 'utf8');
  assert.match(pgSource, /CREATE TABLE IF NOT EXISTS product_discounts/);
  assert.match(pgSource, /promo_discount_cents/);
  assert.match(pgSource, /discounted_qty/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnipos-discounts-'));
  const dbPath = path.join(tmpDir, 'discounts.db');
  const backupDir = path.join(tmpDir, 'backups');
  const cache = new PosCache();
  const db = createDatabase(dbPath);

  const app = express();
  app.use(express.json());
  const httpServer = http.createServer(app);
  app.use('/api', createApiRouter({ db, dbPath, backupDir, cache, port: 3000 }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as { port: number }).port;

  t.after(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await cache.close();
    await db.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const admin = await svc.bootstrapAdmin(db, {
    username: 'discadmin',
    full_name: 'Discount Admin',
    password: 'AdminPassword123',
    seed_catalog: false,
  });
  const cashier = await svc.createUser(db, admin, {
    username: 'disccashier',
    full_name: 'Discount Cashier',
    password: 'CashierPassword123',
    role: 'cashier',
  });
  const adminToken = createAuthToken(admin);
  const cashierToken = createAuthToken(cashier);

  await svc.openCashSession(db, admin, { opening_cash_cents: 50000 });

  // Create test products
  const milk = await svc.createProduct(db, admin, {
    name_fr: 'Lait Promo',
    name_ar: 'حليب عرض',
    unit_barcode: 'DISC-MILK-01',
    purchase_price_cents: 6000,
    unit_selling_price_cents: 10000, // 100 DA
    initial_stock_qty: 100,
    loyalty_enabled: 1,
  });
  const juice = await svc.createProduct(db, admin, {
    name_fr: 'Jus Promo',
    name_ar: 'عصير عرض',
    unit_barcode: 'DISC-JUICE-01',
    purchase_price_cents: 10000,
    unit_selling_price_cents: 20000, // 200 DA
    has_pack: 1,
    units_per_pack: 6,
    pack_selling_price_cents: 96000, // 160 DA / unit in pack of 6
    initial_stock_qty: 100,
    loyalty_enabled: 1,
  });

  // Loyalty customer
  const customer = await svc.createLoyaltyCustomer(db, admin, {
    full_name: 'Client Promo',
    phone: '0555112233',
  });

  const now = new Date();
  const isoLocal = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
  };
  const yesterday = new Date(now.getTime() - 86400000);
  const tomorrow = new Date(now.getTime() + 86400000);
  const twoDaysLater = new Date(now.getTime() + 2 * 86400000);
  const twoDaysAgo = new Date(now.getTime() - 2 * 86400000);

  // 2) Create 20% discount on Milk capped at 3 units
  const milkDisc = await svc.createProductDiscount(db, admin, {
    product_id: milk.id,
    name: 'Milk -20%',
    discount_type: 'percentage',
    discount_value: 20,
    starts_at: isoLocal(yesterday),
    ends_at: isoLocal(tomorrow),
    max_quantity: 3,
    is_active: true,
  });
  assert.equal(milkDisc.status, 'active');
  assert.equal(milkDisc.discounted_unit_price_cents, 8000); // 80 DA
  assert.equal(milkDisc.remaining_quantity, 3);

  // Verify listProducts attaches active_discount
  const prodList = await svc.listProducts(db, false);
  const milkRow = prodList.find((p) => p.id === milk.id);
  assert.ok(milkRow?.active_discount);
  assert.equal(milkRow.active_discount.id, milkDisc.id);

  // 3) Partial quota split: remaining = 3, customer buys 5 -> 3 @ 80 DA + 2 @ 100 DA = 440 DA
  //    Loyalty points earned on eligible post-discount amount: floor(44000 / 10000) = 4 pts
  const splitSale = (await svc.createSale(db, admin, {
    items: [{ product_id: milk.id, qty: 5, is_pack: false }],
    amount_received_cents: 50000,
    customer_id: customer.id,
  })) as unknown as {
    id: number;
    subtotal_cents: number;
    promo_discount_cents: number;
    total_cents: number;
    loyalty_points_earned: number;
    items: Array<{
      discounted_qty: number;
      discount_amount_cents: number;
      original_unit_price_cents: number;
      unit_price_cents: number;
    }>;
  };
  assert.equal(splitSale.total_cents, 44000);
  assert.equal(splitSale.promo_discount_cents, 6000); // 3 * 20 DA saved
  assert.equal(splitSale.loyalty_points_earned, 4); // Earned on 440 DA, not 500 DA!
  assert.equal(splitSale.items[0].discounted_qty, 3);
  assert.equal(splitSale.items[0].discount_amount_cents, 6000);
  assert.equal(splitSale.items[0].original_unit_price_cents, 10000);
  assert.equal(splitSale.items[0].unit_price_cents, 8000);

  // Quota is now exhausted -> status 'exhausted', product reverts to normal price
  const afterExhaust = await svc.listProductDiscounts(db, { productId: milk.id });
  assert.equal(afterExhaust[0].used_quantity, 3);
  assert.equal(afterExhaust[0].remaining_quantity, 0);
  assert.equal(afterExhaust[0].status, 'exhausted');

  const normalSale = (await svc.createSale(db, admin, {
    items: [{ product_id: milk.id, qty: 2, is_pack: false }],
    amount_received_cents: 25000,
  })) as unknown as { total_cents: number; promo_discount_cents: number };
  assert.equal(normalSale.total_cents, 20000); // Back to 100 DA x 2
  assert.equal(normalSale.promo_discount_cents, 0);

  // 4) Voiding the splitSale restores used_quantity back to 0 atomically
  await svc.voidSale(db, admin, splitSale.id, 'Customer cancelled');
  const afterVoid = await svc.listProductDiscounts(db, { productId: milk.id });
  assert.equal(afterVoid[0].used_quantity, 0);
  assert.equal(afterVoid[0].remaining_quantity, 3);
  assert.equal(afterVoid[0].status, 'active');

  // 5) Pause & resume
  const paused = await svc.toggleProductDiscount(db, admin, milkDisc.id, false);
  assert.equal(paused.status, 'paused');
  const pausedSale = (await svc.createSale(db, admin, {
    items: [{ product_id: milk.id, qty: 1, is_pack: false }],
    amount_received_cents: 10000,
  })) as unknown as { total_cents: number; promo_discount_cents: number };
  assert.equal(pausedSale.total_cents, 10000);
  assert.equal(pausedSale.promo_discount_cents, 0);

  const resumed = await svc.toggleProductDiscount(db, admin, milkDisc.id, true);
  assert.equal(resumed.status, 'active');

  // 6) Expired and scheduled discounts automatically revert to normal price
  const expiredDisc = await svc.createProductDiscount(db, admin, {
    product_id: juice.id,
    name: 'Expired Juice',
    discount_type: 'fixed_amount',
    discount_value: 5000, // -50 DA
    starts_at: isoLocal(twoDaysAgo),
    ends_at: isoLocal(yesterday),
  });
  assert.equal(expiredDisc.status, 'expired');

  const scheduledDisc = await svc.createProductDiscount(db, admin, {
    product_id: juice.id,
    name: 'Future Juice',
    discount_type: 'fixed_amount',
    discount_value: 5000,
    starts_at: isoLocal(tomorrow),
    ends_at: isoLocal(twoDaysLater),
  });
  assert.equal(scheduledDisc.status, 'scheduled');

  const juiceNormalSale = (await svc.createSale(db, admin, {
    items: [{ product_id: juice.id, qty: 1, is_pack: false }],
    amount_received_cents: 20000,
  })) as unknown as { total_cents: number; promo_discount_cents: number };
  assert.equal(juiceNormalSale.total_cents, 20000);
  assert.equal(juiceNormalSale.promo_discount_cents, 0);

  // 7) Pack-tier better-price guard: Juice pack of 6 costs 960 DA (160/u).
  //    A tiny -10 DA/u promo (190/u = 1140 DA for 6) must NOT override cheaper pack tier!
  const tinyPromoPricing = calculateEffectiveLinePricing(
    {
      ...juice,
      active_discount: {
        id: 999,
        product_id: juice.id,
        name: 'Tiny',
        discount_type: 'fixed_amount',
        discount_value: 1000, // 10 DA off -> 190 DA/u
        starts_at: isoLocal(yesterday),
        ends_at: isoLocal(tomorrow),
        max_quantity: null,
        used_quantity: 0,
        is_active: 1,
      },
    },
    6,
    now.getTime(),
    'DZD'
  );
  assert.equal(tinyPromoPricing.lineTotalCents, 96000);
  assert.equal(tinyPromoPricing.hasActiveDiscount, false);

  // 8) HTTP API RBAC: cashier can GET /discounts, gets 403 on write operations; admin succeeds
  const apiReq = async (token: string, method: string, urlPath: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };

  assert.equal((await apiReq(cashierToken, 'GET', '/discounts')).status, 200);
  assert.equal(
    (
      await apiReq(cashierToken, 'POST', '/discounts', {
        product_id: juice.id,
        discount_type: 'percentage',
        discount_value: 10,
        starts_at: isoLocal(yesterday),
      })
    ).status,
    403
  );
  assert.equal(
    (await apiReq(cashierToken, 'PUT', `/discounts/${milkDisc.id}`, { discount_value: 15 })).status,
    403
  );
  assert.equal(
    (await apiReq(cashierToken, 'PATCH', `/discounts/${milkDisc.id}/toggle`, { is_active: false }))
      .status,
    403
  );
  assert.equal((await apiReq(cashierToken, 'DELETE', `/discounts/${milkDisc.id}`)).status, 403);

  const adminCreated = (await apiReq(adminToken, 'POST', '/discounts', {
    product_id: juice.id,
    name: 'API Fixed -30 DA',
    discount_type: 'fixed_amount',
    discount_value: 3000,
    starts_at: isoLocal(yesterday),
    ends_at: isoLocal(tomorrow),
    max_quantity: 5,
  })) as { status: number; data: { id: number; discounted_unit_price_cents: number } };
  assert.equal(adminCreated.status, 201);
  assert.equal(adminCreated.data.discounted_unit_price_cents, 17000);
  assert.equal((await apiReq(adminToken, 'DELETE', `/discounts/${adminCreated.data.id}`)).status, 200);
});




