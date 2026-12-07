import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PermissionKey, User } from '../src/types/omnipos.ts';
import { PosCache } from './cache/posCache.ts';
import { createAuthToken, hasPermission, resolveSafeBackupPath, ROLE_PERMISSIONS, verifyAuthToken } from './security.ts';
import * as svc from './services/posService.ts';
import { AppError } from './services/posService.ts';
import { applyGitHubUpdateInApp, checkGitHubUpdates, downloadGitHubUpdatePackage } from './services/updateService.ts';

export interface DbContext {
  db: DatabaseSync;
  dbPath: string;
  backupDir: string;
  cache?: PosCache;
  fetchImpl?: typeof fetch;
  localCommitSha?: string | null;
  liveAppDir?: string;
}

declare global {
  namespace Express {
    interface Request {
      currentUser?: User;
    }
  }
}

const asyncHandler = (
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void> | void
): express.RequestHandler => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

export function createApiRouter(ctx: DbContext) {
  const router = express.Router();
  const cache = ctx.cache ?? new PosCache();

  const requireAuth: express.RequestHandler = (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token', code: 'INVALID_TOKEN' });
      return;
    }
    const user = ctx.db
      .prepare('SELECT id, username, full_name, role, is_active, created_at, updated_at FROM users WHERE id = ?')
      .get(payload.userId) as unknown as User | undefined;
    if (!user || !user.is_active) {
      res.status(401).json({ error: 'Account unavailable or deactivated', code: 'USER_INACTIVE' });
      return;
    }
    req.currentUser = user;
    next();
  };

  const requirePermission = (perm: PermissionKey): express.RequestHandler => {
    return (req, res, next) => {
      if (!req.currentUser) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!hasPermission(req.currentUser.role, perm)) {
        res.status(403).json({ error: 'Permission denied', code: 'FORBIDDEN', required: perm });
        return;
      }
      next();
    };
  };

  const requireAdmin: express.RequestHandler = (req, res, next) => {
    if (!req.currentUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.currentUser.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  router.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString(), cache: cache.getStats() });
  });

  // Setup & Auth
  router.get(
    '/setup/status',
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSetupStatus(() => svc.getSetupStatus(ctx.db)));
    })
  );

  router.post(
    '/setup/bootstrap',
    asyncHandler(async (req, res) => {
      const admin = svc.bootstrapAdmin(ctx.db, req.body || {});
      await cache.invalidateAll();
      const token = createAuthToken(admin);
      res.status(201).json({
        user: admin,
        token,
        permissions: ROLE_PERMISSIONS[admin.role],
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const { username, password } = req.body || {};
      if (typeof username !== 'string' || typeof password !== 'string') {
        throw new AppError(400, 'Username and password are required');
      }
      const user = svc.authenticateUser(ctx.db, username, password);
      const token = createAuthToken(user);
      res.json({
        user,
        token,
        permissions: ROLE_PERMISSIONS[user.role],
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  router.get(
    '/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = req.currentUser!;
      res.json({
        user,
        permissions: ROLE_PERMISSIONS[user.role],
        settings: await cache.getSettings(() => svc.getSettings(ctx.db)),
      });
    })
  );

  // Settings
  router.get(
    '/settings',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSettings(() => svc.getSettings(ctx.db)));
    })
  );

  router.put(
    '/settings',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const updated = svc.updateSettings(ctx.db, req.currentUser!, req.body || {});
      await cache.onSettingsUpdated(updated);
      res.json(updated);
    })
  );

  // Admin-only Data Management
  router.post(
    '/data-management/delete-all-products',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = svc.deleteAllProducts(ctx.db, req.currentUser!);
      await cache.invalidateAll();
      res.json(result);
    })
  );

  router.post(
    '/data-management/reset-all-stock',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = svc.resetAllStockToZero(ctx.db, req.currentUser!);
      await cache.onStockAdjusted();
      res.json(result);
    })
  );

  router.post(
    '/data-management/reset-negative-stock',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const result = svc.resetNegativeStockToZero(ctx.db, req.currentUser!);
      await cache.onStockAdjusted();
      res.json(result);
    })
  );

  // Users & Roles
  router.get('/users', requireAuth, requirePermission('users.manage'), (_req, res) => {
    res.json({ users: svc.listUsers(ctx.db), rolePermissions: ROLE_PERMISSIONS });
  });

  router.post('/users', requireAuth, requirePermission('users.manage'), (req, res) => {
    const created = svc.createUser(ctx.db, req.currentUser!, req.body || {});
    res.status(201).json(created);
  });

  router.put('/users/:id', requireAuth, requirePermission('users.manage'), (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw new AppError(400, 'Invalid user ID');
    res.json(svc.updateUser(ctx.db, req.currentUser!, id, req.body || {}));
  });

  // Categories
  router.get(
    '/categories',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getCategories(() => svc.listCategories(ctx.db)));
    })
  );

  router.post(
    '/categories',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const created = svc.createCategory(ctx.db, req.currentUser!, req.body || {});
      await cache.onCategoryChanged();
      res.status(201).json(created);
    })
  );

  router.delete(
    '/categories/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid category ID');
      const result = svc.deleteCategory(ctx.db, req.currentUser!, id);
      await cache.onCategoryChanged();
      res.json(result);
    })
  );

  // Products
  router.get(
    '/products',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const activeOnly = req.query.active === 'true';
      const products = await cache.getProducts(activeOnly, () => svc.listProducts(ctx.db, !activeOnly));
      res.json(products);
    })
  );

  router.get(
    '/products/barcode/:code',
    requireAuth,
    requirePermission('products.view'),
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '');
      const match = await cache.getProductByBarcode(code, () => svc.findProductByBarcode(ctx.db, code));
      if (!match) {
        res.status(404).json({ error: 'Barcode not found', code: 'BARCODE_NOT_FOUND' });
        return;
      }
      res.json(match);
    })
  );

  router.post(
    '/products',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const created = svc.createProduct(ctx.db, req.currentUser!, req.body || {});
      await cache.onProductCreated(created);
      res.status(201).json(created);
    })
  );

  router.post(
    '/products/import-csv',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const canEditPrice = hasPermission(req.currentUser!.role, 'products.edit_price');
      const result = svc.importProductsFromCsv(ctx.db, req.currentUser!, req.body || {}, canEditPrice);
      await cache.onProductsBulkImported();
      res.status(201).json(result);
    })
  );

  router.put(
    '/products/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid product ID');
      const canEditPrice = hasPermission(req.currentUser!.role, 'products.edit_price');
      const updated = svc.updateProduct(ctx.db, req.currentUser!, id, req.body || {}, canEditPrice);
      await cache.onProductUpdated(updated);
      res.json(updated);
    })
  );

  router.delete(
    '/products/:id',
    requireAuth,
    requirePermission('products.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid product ID');
      const result = svc.deleteProduct(ctx.db, req.currentUser!, id);
      await cache.onProductDeleted();
      res.json(result);
    })
  );

  // Inventory
  router.get(
    '/inventory/stock',
    requireAuth,
    requirePermission('inventory.view'),
    asyncHandler(async (req, res) => {
      const search = String(req.query.search || '').trim();
      const alertsOnly = req.query.alertsOnly === 'true';
      const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
      const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 50 : 50;
      const data = await cache.getInventoryStock(
        { search, alertsOnly, page, pageSize },
        () => svc.listInventoryStock(ctx.db, { search, alertsOnly, page, pageSize })
      );
      res.json(data);
    })
  );

  router.get(
    '/inventory/movements',
    requireAuth,
    requirePermission('inventory.view'),
    asyncHandler(async (req, res) => {
      const productId = req.query.productId ? Number.parseInt(String(req.query.productId), 10) : undefined;
      if (req.query.paginated === 'true') {
        const search = String(req.query.search || '').trim();
        const page = req.query.page ? Number.parseInt(String(req.query.page), 10) || 1 : 1;
        const pageSize = req.query.pageSize ? Number.parseInt(String(req.query.pageSize), 10) || 50 : 50;
        const data = await cache.getInventoryMovementsPage(
          { productId, search, page, pageSize },
          () => svc.listStockMovementsPage(ctx.db, { productId, search, page, pageSize })
        );
        res.json(data);
        return;
      }
      res.json(svc.listStockMovements(ctx.db, productId));
    })
  );

  router.post(
    '/inventory/adjust',
    requireAuth,
    requirePermission('inventory.adjust'),
    asyncHandler(async (req, res) => {
      const adjusted = svc.adjustStock(ctx.db, req.currentUser!, req.body || {});
      const updatedProduct = svc.getProductById(ctx.db, adjusted.product_id);
      await cache.onStockAdjusted(updatedProduct);
      res.status(201).json(adjusted);
    })
  );

  // Cash Register Sessions
  router.get(
    '/cash-sessions/active',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json({ session: await cache.getActiveCashSession(() => svc.getActiveCashSession(ctx.db)) });
    })
  );

  router.get(
    '/cash-sessions',
    requireAuth,
    requirePermission('cash.history'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getCashSessions(() => svc.listCashSessions(ctx.db)));
    })
  );

  router.post(
    '/cash-sessions/open',
    requireAuth,
    requirePermission('cash.manage'),
    asyncHandler(async (req, res) => {
      const session = svc.openCashSession(ctx.db, req.currentUser!, req.body || {});
      await cache.onCashSessionChanged();
      res.status(201).json(session);
    })
  );

  router.post(
    '/cash-sessions/:id/close',
    requireAuth,
    requirePermission('cash.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid cash session ID');
      const session = svc.closeCashSession(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onCashSessionChanged();
      res.json(session);
    })
  );

  // Sales & POS
  router.get('/sales', requireAuth, requirePermission('invoices.view'), (_req, res) => {
    res.json(svc.listSales(ctx.db));
  });

  router.get('/sales/:id', requireAuth, requirePermission('invoices.view'), (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw new AppError(400, 'Invalid sale ID');
    res.json(svc.getSaleById(ctx.db, id));
  });

  router.post(
    '/sales',
    requireAuth,
    requirePermission('pos.sell'),
    asyncHandler(async (req, res) => {
      const lang = req.headers['accept-language'] === 'ar' ? 'ar' : 'fr';
      const sale = svc.createSale(ctx.db, req.currentUser!, req.body || {}, lang);
      await cache.onSaleCreated();
      res.status(201).json(sale);
    })
  );

  // Returns
  router.get('/returns', requireAuth, requirePermission('returns.view'), (_req, res) => {
    res.json(svc.listReturns(ctx.db));
  });

  router.get('/returns/:id', requireAuth, requirePermission('returns.view'), (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw new AppError(400, 'Invalid return ID');
    res.json(svc.getReturnById(ctx.db, id));
  });

  router.post(
    '/returns',
    requireAuth,
    requirePermission('returns.create'),
    asyncHandler(async (req, res) => {
      const lang = req.headers['accept-language'] === 'ar' ? 'ar' : 'fr';
      const ret = svc.createReturn(ctx.db, req.currentUser!, req.body || {}, lang);
      await cache.onReturnCreated();
      res.status(201).json(ret);
    })
  );

  // Suppliers
  router.get(
    '/suppliers',
    requireAuth,
    requirePermission('suppliers.view'),
    asyncHandler(async (_req, res) => {
      res.json(await cache.getSuppliers(() => svc.listSuppliers(ctx.db)));
    })
  );

  router.post(
    '/suppliers',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const created = svc.createSupplier(ctx.db, req.currentUser!, req.body || {});
      await cache.onSupplierChanged();
      res.status(201).json(created);
    })
  );

  router.put(
    '/suppliers/:id',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      const updated = svc.updateSupplier(ctx.db, req.currentUser!, id, req.body || {});
      await cache.onSupplierChanged(id);
      res.json(updated);
    })
  );

  router.get(
    '/suppliers/:id/statement',
    requireAuth,
    requirePermission('suppliers.view'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      res.json(await cache.getSupplierStatement(id, () => svc.getSupplierStatement(ctx.db, id)));
    })
  );

  router.post(
    '/suppliers/:id/payments',
    requireAuth,
    requirePermission('suppliers.manage'),
    asyncHandler(async (req, res) => {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) throw new AppError(400, 'Invalid supplier ID');
      const payment = svc.recordSupplierPayment(ctx.db, req.currentUser!, { ...req.body, supplier_id: id });
      await cache.onSupplierChanged(id);
      res.status(201).json(payment);
    })
  );

  // Purchases
  router.get('/purchases', requireAuth, requirePermission('purchases.view'), (_req, res) => {
    res.json(svc.listPurchases(ctx.db));
  });

  router.get('/purchases/:id', requireAuth, requirePermission('purchases.view'), (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw new AppError(400, 'Invalid purchase ID');
    res.json(svc.getPurchaseById(ctx.db, id));
  });

  router.post(
    '/purchases',
    requireAuth,
    requirePermission('purchases.create'),
    asyncHandler(async (req, res) => {
      const purchase = svc.createPurchaseInvoice(ctx.db, req.currentUser!, req.body || {});
      const supplierId = Number(req.body?.supplier_id);
      await cache.onPurchaseCreated(Number.isFinite(supplierId) ? supplierId : undefined);
      res.status(201).json(purchase);
    })
  );

  // Expenses
  router.get('/expenses', requireAuth, requirePermission('expenses.view'), (req, res) => {
    res.json(
      svc.listExpenses(ctx.db, {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        category: req.query.category ? String(req.query.category) : undefined,
      })
    );
  });

  router.post(
    '/expenses',
    requireAuth,
    requirePermission('expenses.manage'),
    asyncHandler(async (req, res) => {
      const created = svc.createExpense(ctx.db, req.currentUser!, req.body || {});
      const supplierId = Number(req.body?.supplier_id);
      await cache.onExpenseChanged(Number.isFinite(supplierId) ? supplierId : undefined);
      res.status(201).json(created);
    })
  );

  // Dashboard & Reports
  router.get(
    '/dashboard',
    requireAuth,
    requirePermission('dashboard.view'),
    asyncHandler(async (req, res) => {
      const rawMode = req.query.mode ? String(req.query.mode) : undefined;
      const mode = rawMode === 'session' ? 'session' : rawMode === 'today' ? 'today' : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const effectiveMode = mode || (startDate || endDate ? 'range' : 'today');
      res.json(
        await cache.getDashboard(
          startDate,
          endDate,
          () => svc.getDashboardMetrics(ctx.db, startDate, endDate, effectiveMode),
          effectiveMode
        )
      );
    })
  );

  router.get(
    '/reports',
    requireAuth,
    requirePermission('reports.view'),
    asyncHandler(async (req, res) => {
      const filters = {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        categoryId: req.query.categoryId ? Number(req.query.categoryId) : undefined,
        productId: req.query.productId ? Number(req.query.productId) : undefined,
        supplierId: req.query.supplierId ? Number(req.query.supplierId) : undefined,
        userId: req.query.userId ? Number(req.query.userId) : undefined,
      };
      res.json(await cache.getReports(filters, () => svc.getReports(ctx.db, filters)));
    })
  );

  // Audit & Backups
  router.get('/audit-logs', requireAuth, requirePermission('audit.view'), (_req, res) => {
    res.json(svc.listAuditLogs(ctx.db));
  });

  router.get('/backups', requireAuth, requirePermission('backup.manage'), (_req, res) => {
    res.json(svc.listBackups(ctx.db));
  });

  router.post('/backups', requireAuth, requirePermission('backup.manage'), (req, res) => {
    res.status(201).json(svc.createDatabaseBackup(ctx.db, ctx.backupDir, req.currentUser!, 'manual'));
  });

  router.post(
    '/backups/restore',
    requireAuth,
    requirePermission('backup.manage'),
    asyncHandler(async (req, res) => {
      const { filename } = req.body || {};
      if (typeof filename !== 'string') throw new AppError(400, 'Backup filename is required');
      const result = svc.restoreDatabaseFromBackup(ctx, ctx.backupDir, filename, req.currentUser!);
      await cache.invalidateAll();
      res.json(result);
    })
  );

  router.post(
    '/backups/import',
    requireAuth,
    requirePermission('backup.manage'),
    express.raw({ type: 'application/octet-stream', limit: '200mb' }),
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new AppError(400, 'Backup .db file is required');
      }
      let originalFilename = 'imported_backup.db';
      const rawHeader = req.headers['x-backup-filename'];
      if (typeof rawHeader === 'string' && rawHeader.trim()) {
        try {
          originalFilename = decodeURIComponent(rawHeader.trim());
        } catch {
          originalFilename = rawHeader.trim();
        }
      }
      const result = svc.importDatabaseFromBuffer(
        ctx,
        ctx.backupDir,
        req.body,
        originalFilename,
        req.currentUser!
      );
      await cache.invalidateAll();
      res.json(result);
    })
  );

  router.get('/backups/download/:filename', requireAuth, requirePermission('backup.manage'), (req, res) => {
    const safePath = resolveSafeBackupPath(ctx.backupDir, req.params.filename);
    if (!fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    res.download(safePath);
  });

  // Customer-Requested Missing Products
  router.get('/product-requests', requireAuth, requirePermission('products.view'), (_req, res) => {
    res.json(svc.listPendingProductRequests(ctx.db));
  });

  router.post('/product-requests', requireAuth, requirePermission('products.view'), (req, res) => {
    const { product_name, notes } = (req.body || {}) as {
      product_name?: unknown;
      notes?: unknown;
    };
    const created = svc.createProductRequest(ctx.db, req.currentUser!, {
      product_name,
      notes,
    });
    res.status(201).json(created);
  });

  router.post(
    '/product-requests/:id/purchased',
    requireAuth,
    requirePermission('products.view'),
    (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, 'Invalid product request id');
      }
      res.json(svc.markProductRequestPurchased(ctx.db, req.currentUser!, id));
    }
  );

  // GitHub Updates
  router.post(
    '/updates/check',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const { repo, branch } = (req.body || {}) as { repo?: string; branch?: string };
      const result = await checkGitHubUpdates(ctx.db, req.currentUser!, {
        repo: typeof repo === 'string' ? repo : undefined,
        branch: typeof branch === 'string' ? branch : undefined,
        fetchImpl: ctx.fetchImpl,
        localCommitSha: ctx.localCommitSha,
        liveAppDir: ctx.liveAppDir,
      });
      await cache.onSettingsUpdated(svc.getSettings(ctx.db));
      res.json(result);
    })
  );

  router.post(
    '/updates/apply',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const { repo, branch } = (req.body || {}) as { repo?: string; branch?: string };
      const applied = await applyGitHubUpdateInApp(ctx.db, req.currentUser!, {
        repo: typeof repo === 'string' ? repo : undefined,
        branch: typeof branch === 'string' ? branch : undefined,
        fetchImpl: ctx.fetchImpl,
        liveAppDir: ctx.liveAppDir,
      });
      await cache.onSettingsUpdated(svc.getSettings(ctx.db));
      res.json(applied);
    })
  );

  router.get(
    '/updates/download',
    requireAuth,
    requirePermission('settings.manage'),
    asyncHandler(async (req, res) => {
      const repo = req.query.repo ? String(req.query.repo) : undefined;
      const branch = req.query.branch ? String(req.query.branch) : undefined;
      const pkg = await downloadGitHubUpdatePackage(ctx.db, req.currentUser!, {
        repo,
        branch,
        fetchImpl: ctx.fetchImpl,
      });
      const safeName = path.basename(pkg.filename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'omnipos-update.zip';
      res.setHeader('Content-Type', pkg.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Length', String(pkg.buffer.length));
      res.send(pkg.buffer);
    })
  );

  // Centralized error handler
  router.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[OmniPOS API Error]', err);
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR' });
  });

  return router;
}
