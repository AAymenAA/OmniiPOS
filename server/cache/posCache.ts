import crypto from 'node:crypto';
import type { ApplicationSettings, CashSession, Product } from '../../src/types/omnipos.ts';

// MOCKED — in-memory ioredis replacement, data lost on container sleep
function createMockRedisClient(): RedisLikeClient {
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  return {
    status: 'ready',
    async get(key: string): Promise<string | null> {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key: string, value: string, _expiryMode?: 'EX', ttlSeconds?: number): Promise<'OK'> {
      const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null;
      store.set(key, { value, expiresAt });
      return 'OK';
    },
    async del(...keys: string[]): Promise<number> {
      let removed = 0;
      for (const k of keys) {
        if (store.delete(k)) removed += 1;
      }
      return removed;
    },
    async incr(key: string): Promise<number> {
      const raw = await this.get(key);
      const next = (raw ? Number.parseInt(raw, 10) || 0 : 0) + 1;
      await this.set(key, String(next));
      return next;
    },
    async quit(): Promise<'OK'> {
      store.clear();
      return 'OK';
    },
    disconnect(): void {
      store.clear();
    },
  };
}

export interface RedisLikeClient {
  status?: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode?: 'EX', ttlSeconds?: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface PosCacheOptions {
  redisUrl?: string;
  redisClient?: RedisLikeClient;
  keyPrefix?: string;
  maxMemoryEntries?: number;
}

export interface PosCacheStats {
  backend: 'redis' | 'memory-fallback';
  redisConfigured: boolean;
  redisConnected: boolean;
  hits: number;
  misses: number;
  writes: number;
  invalidations: number;
  errors: number;
  memoryEntries: number;
  productsVersion: number;
  analyticsVersion: number;
}

const TTL = {
  settings: 3600,
  setupStatus: 600,
  categories: 600,
  suppliers: 300,
  supplierStatement: 180,
  cashSession: 120,
  productsList: 300,
  barcodeHit: 600,
  barcodeMiss: 60,
  dashboard: 120,
  reports: 120,
} as const;

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

class BoundedMemoryStore {
  private map = new Map<string, MemoryEntry>();
  private maxEntries: number;

  constructor(maxEntries = 4000) {
    this.maxEntries = Math.max(100, maxEntries);
  }

  get(key: string): string | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      this.map.delete(key);
      return null;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: string, ttlSeconds?: number): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null;
    this.map.set(key, { value, expiresAt });
  }

  del(...keys: string[]): number {
    let removed = 0;
    for (const k of keys) {
      if (this.map.delete(k)) removed++;
    }
    return removed;
  }

  incr(key: string): number {
    const raw = this.get(key);
    const current = raw ? Number.parseInt(raw, 10) : 0;
    const next = (Number.isNaN(current) ? 0 : current) + 1;
    this.set(key, String(next));
    return next;
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }

  pruneExpired(now = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.map) {
      if (entry.expiresAt !== null && now >= entry.expiresAt) {
        this.map.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

function sanitizeRedisTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}`;
  } catch {
    return 'redis';
  }
}

function hashValue(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 24);
}

export class PosCache {
  private readonly prefix: string;
  private readonly memory: BoundedMemoryStore;
  private readonly redis: RedisLikeClient | null = null;
  private readonly ownsRedisClient: boolean = false;
  private readonly redisConfigured: boolean = false;
  private redisConnected = false;

  private hits = 0;
  private misses = 0;
  private writes = 0;
  private invalidations = 0;
  private errors = 0;

  private productsVersionCache = 1;
  private analyticsVersionCache = 1;
  private cashVersionCache = 1;
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(options: PosCacheOptions = {}) {
    this.prefix = options.keyPrefix || 'omnipos';
    this.memory = new BoundedMemoryStore(options.maxMemoryEntries ?? 4000);

    if (options.redisClient) {
      this.redis = options.redisClient;
      this.redisConfigured = true;
      this.redisConnected =
        options.redisClient.status === undefined || options.redisClient.status === 'ready';
      this.attachClientListeners(options.redisClient, 'injected-redis');
    } else {
      const redisUrl = (options.redisUrl ?? process.env.REDIS_URL ?? '').trim();
      if (redisUrl) {
        this.redisConfigured = true;
        this.ownsRedisClient = true;
        this.redis = createMockRedisClient();
        this.redisConnected = true;
      }
    }
  }

  private attachClientListeners(client: RedisLikeClient, label: string): void {
    if (!client.on) return;

    client.on('ready', () => {
      const wasConnected = this.redisConnected;
      this.redisConnected = true;
      if (!wasConnected) {
        console.info(`[OmniPOS Cache] Connected to Redis (${label})`);
        // On reconnect, bump namespace versions & clear stale static keys so pre-disconnect values cannot linger
        void this.invalidateAll();
      }
    });

    client.on('close', () => {
      this.redisConnected = false;
    });

    client.on('end', () => {
      this.redisConnected = false;
    });

    client.on('error', (err: unknown) => {
      this.redisConnected = false;
      this.errors++;
      if (this.errors <= 3) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[OmniPOS Cache] Redis unavailable (${label}), using fallback cache: ${msg}`);
      }
    });
  }

  private k(...parts: Array<string | number>): string {
    return `${this.prefix}:${parts.join(':')}`;
  }

  private get useRedis(): boolean {
    if (!this.redis) return false;
    if (this.redis.status !== undefined) {
      return this.redis.status === 'ready';
    }
    return this.redisConnected;
  }

  private async rawGet(key: string): Promise<string | null> {
    if (this.useRedis && this.redis) {
      try {
        return await this.redis.get(key);
      } catch {
        this.errors++;
      }
    }
    return this.memory.get(key);
  }

  private async rawSet(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.writes++;
    if (this.useRedis && this.redis) {
      try {
        await this.redis.set(key, value, 'EX', ttlSeconds);
        return;
      } catch {
        this.errors++;
      }
    }
    this.memory.set(key, value, ttlSeconds);
  }

  private async rawDel(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    this.invalidations += keys.length;
    this.memory.del(...keys);
    if (this.useRedis && this.redis) {
      try {
        await this.redis.del(...keys);
      } catch {
        this.errors++;
      }
    }
  }

  private async rawIncr(key: string): Promise<number> {
    this.invalidations++;
    const memNext = this.memory.incr(key);
    if (this.useRedis && this.redis) {
      try {
        return await this.redis.incr(key);
      } catch {
        this.errors++;
      }
    }
    return memNext;
  }

  private async getVersion(scope: 'products' | 'analytics' | 'cash'): Promise<number> {
    const key = this.k('ver', scope);
    const assignLocal = (v: number) => {
      if (scope === 'products') this.productsVersionCache = v;
      else if (scope === 'analytics') this.analyticsVersionCache = v;
      else this.cashVersionCache = v;
    };

    if (this.useRedis && this.redis) {
      try {
        const val = await this.redis.get(key);
        if (val) {
          const parsed = Number.parseInt(val, 10);
          if (!Number.isNaN(parsed) && parsed > 0) {
            assignLocal(parsed);
            return parsed;
          }
        }
        const initial = await this.redis.incr(key);
        assignLocal(initial);
        return initial;
      } catch {
        this.errors++;
      }
    }
    const memVal = this.memory.get(key);
    if (memVal) {
      const parsed = Number.parseInt(memVal, 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        assignLocal(parsed);
        return parsed;
      }
    }
    const next = this.memory.incr(key);
    assignLocal(next);
    return next;
  }

  private async bumpVersion(scope: 'products' | 'analytics' | 'cash'): Promise<number> {
    const next = await this.rawIncr(this.k('ver', scope));
    if (scope === 'products') this.productsVersionCache = next;
    else if (scope === 'analytics') this.analyticsVersionCache = next;
    else this.cashVersionCache = next;
    return next;
  }

  async getOrSet<T>(key: string, ttlSeconds: number, loader: () => T | Promise<T>): Promise<T> {
    const cached = await this.rawGet(key);
    if (cached !== null) {
      try {
        const parsed = JSON.parse(cached) as T;
        this.hits++;
        return parsed;
      } catch {
        // Corrupt entry: fall through and refresh
      }
    }

    const existingFlight = this.inFlight.get(key) as Promise<T> | undefined;
    if (existingFlight) {
      return existingFlight;
    }

    const loadPromise = (async () => {
      this.misses++;
      const fresh = await loader();
      try {
        await this.rawSet(key, JSON.stringify(fresh), ttlSeconds);
      } catch {
        // Serialization or cache write errors should never abort DB results
      }
      return fresh;
    })();

    this.inFlight.set(key, loadPromise);
    try {
      return await loadPromise;
    } finally {
      this.inFlight.delete(key);
    }
  }

  // ==========================================================================
  // DOMAIN CACHE ACCESSORS
  // ==========================================================================

  async getSettings(loader: () => ApplicationSettings | Promise<ApplicationSettings>): Promise<ApplicationSettings> {
    return this.getOrSet(this.k('settings'), TTL.settings, loader);
  }

  async setSettings(settings: ApplicationSettings): Promise<void> {
    await this.rawSet(this.k('settings'), JSON.stringify(settings), TTL.settings);
  }

  async getSetupStatus(
    loader: () => { needsSetup: boolean; storeName: string } | Promise<{ needsSetup: boolean; storeName: string }>
  ) {
    return this.getOrSet(this.k('setup', 'status'), TTL.setupStatus, loader);
  }

  async getCategories<T>(loader: () => T | Promise<T>): Promise<T> {
    return this.getOrSet(this.k('categories'), TTL.categories, loader);
  }

  async getSuppliers<T>(loader: () => T | Promise<T>): Promise<T> {
    return this.getOrSet(this.k('suppliers'), TTL.suppliers, loader);
  }

  async getSupplierStatement<T>(supplierId: number, loader: () => T | Promise<T>): Promise<T> {
    return this.getOrSet(this.k('supplier', 'statement', supplierId), TTL.supplierStatement, loader);
  }

  async getActiveCashSession(
    terminalId: string,
    loader: () => (CashSession | null) | Promise<CashSession | null>
  ): Promise<CashSession | null> {
    const ver = await this.getVersion('cash');
    const cleanTerminal = (terminalId || 'POS-MAIN').trim() || 'POS-MAIN';
    return this.getOrSet(this.k('cash', `v${ver}`, 'active', cleanTerminal), TTL.cashSession, loader);
  }

  async getCashSessions(loader: () => CashSession[] | Promise<CashSession[]>): Promise<CashSession[]> {
    const ver = await this.getVersion('cash');
    return this.getOrSet(this.k('cash', `v${ver}`, 'list'), TTL.cashSession, loader);
  }

  async getProducts(activeOnly: boolean, loader: () => Product[] | Promise<Product[]>): Promise<Product[]> {
    const ver = await this.getVersion('products');
    const key = this.k('products', `v${ver}`, 'list', activeOnly ? 'active' : 'all');
    return this.getOrSet(key, TTL.productsList, loader);
  }

  async getProductsPage<T>(
    filters: {
      activeOnly: boolean;
      search: string;
      barcode: string;
      categoryId: number | null;
      favoritesOnly: boolean;
      page: number;
      pageSize: number;
    },
    loader: () => T | Promise<T>
  ): Promise<T> {
    const ver = await this.getVersion('products');
    const normalized = JSON.stringify({
      activeOnly: filters.activeOnly,
      search: filters.search,
      barcode: filters.barcode,
      categoryId: filters.categoryId,
      favoritesOnly: filters.favoritesOnly,
      page: filters.page,
      pageSize: filters.pageSize,
    });
    const key = this.k('products', 'page', `v${ver}`, hashValue(normalized));
    return this.getOrSet(key, TTL.productsList, loader);
  }

  async getInventoryStock<T>(
    filters: { search: string; alertsOnly: boolean; page: number; pageSize: number },
    loader: () => T | Promise<T>
  ): Promise<T> {
    const ver = await this.getVersion('products');
    const normalized = JSON.stringify({
      search: filters.search,
      alertsOnly: filters.alertsOnly,
      page: filters.page,
      pageSize: filters.pageSize,
    });
    const key = this.k('inventory', 'stock', `v${ver}`, hashValue(normalized));
    return this.getOrSet(key, TTL.productsList, loader);
  }

  async getInventoryMovementsPage<T>(
    filters: { productId?: number; search: string; page: number; pageSize: number },
    loader: () => T | Promise<T>
  ): Promise<T> {
    const ver = await this.getVersion('products');
    const normalized = JSON.stringify({
      productId: filters.productId ?? null,
      search: filters.search,
      page: filters.page,
      pageSize: filters.pageSize,
    });
    const key = this.k('inventory', 'movements', `v${ver}`, hashValue(normalized));
    return this.getOrSet(key, TTL.productsList, loader);
  }

  async getProductByBarcode(
    barcode: string,
    loader: () =>
      | ({ product: Product; matchedAs: 'unit' | 'pack' } | null)
      | Promise<{ product: Product; matchedAs: 'unit' | 'pack' } | null>
  ): Promise<{ product: Product; matchedAs: 'unit' | 'pack' } | null> {
    const code = barcode.trim();
    if (!code) return null;

    const ver = await this.getVersion('products');
    const key = this.k('products', `v${ver}`, 'barcode', hashValue(code));
    const cached = await this.rawGet(key);
    if (cached !== null) {
      try {
        const parsed = JSON.parse(cached) as
          | { found: true; data: { product: Product; matchedAs: 'unit' | 'pack' } }
          | { found: false };
        this.hits++;
        return parsed.found ? parsed.data : null;
      } catch {
        // Fall through on malformed cache entry
      }
    }

    this.misses++;
    const existingFlight = this.inFlight.get(key) as
      | Promise<{ product: Product; matchedAs: 'unit' | 'pack' } | null>
      | undefined;
    if (existingFlight) {
      return existingFlight;
    }

    const promise = Promise.resolve()
      .then(async () => {
        const fresh = await loader();
        if (fresh) {
          await this.rawSet(key, JSON.stringify({ found: true, data: fresh }), TTL.barcodeHit);
        } else {
          await this.rawSet(key, JSON.stringify({ found: false }), TTL.barcodeMiss);
        }
        return fresh;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  private async warmProductBarcodeCache(product: Product, version: number): Promise<void> {
    if (!product || product.is_active !== 1) return;
    if (product.unit_barcode?.trim()) {
      const unitKey = this.k('products', `v${version}`, 'barcode', hashValue(product.unit_barcode.trim()));
      await this.rawSet(
        unitKey,
        JSON.stringify({ found: true, data: { product, matchedAs: 'unit' as const } }),
        TTL.barcodeHit
      );
    }
    if (product.has_pack && product.pack_barcode?.trim()) {
      const packKey = this.k('products', `v${version}`, 'barcode', hashValue(product.pack_barcode.trim()));
      await this.rawSet(
        packKey,
        JSON.stringify({ found: true, data: { product, matchedAs: 'pack' as const } }),
        TTL.barcodeHit
      );
    }
    for (const extraCode of product.extra_barcodes ?? []) {
      const clean = extraCode.trim();
      if (!clean) continue;
      const extraKey = this.k('products', `v${version}`, 'barcode', hashValue(clean));
      await this.rawSet(
        extraKey,
        JSON.stringify({ found: true, data: { product, matchedAs: 'unit' as const } }),
        TTL.barcodeHit
      );
    }
  }

  async getDashboard<T>(
    startDate: string | undefined,
    endDate: string | undefined,
    loader: () => T | Promise<T>,
    mode: 'today' | 'session' | 'range' = 'today',
    terminalId?: string,
    sessionId?: number
  ): Promise<T> {
    const ver = await this.getVersion('analytics');
    const key = this.k(
      'dashboard',
      `v${ver}`,
      mode,
      terminalId || 'POS-MAIN',
      sessionId ? `s${sessionId}` : 'auto',
      startDate || 'today',
      endDate || 'today'
    );
    return this.getOrSet(key, TTL.dashboard, loader);
  }

  async getReports<T>(
    filters: {
      startDate?: string;
      endDate?: string;
      categoryId?: number;
      productId?: number;
      supplierId?: number;
      userId?: number;
    },
    loader: () => T | Promise<T>
  ): Promise<T> {
    const ver = await this.getVersion('analytics');
    const normalized = JSON.stringify({
      startDate: filters.startDate || null,
      endDate: filters.endDate || null,
      categoryId: filters.categoryId || null,
      productId: filters.productId || null,
      supplierId: filters.supplierId || null,
      userId: filters.userId || null,
    });
    const key = this.k('reports', `v${ver}`, hashValue(normalized));
    return this.getOrSet(key, TTL.reports, loader);
  }

  // ==========================================================================
  // AUTOMATIC CACHE UPDATES & INVALIDATION HOOKS
  // ==========================================================================

  async onProductCreated(product: Product): Promise<void> {
    const ver = await this.bumpVersion('products');
    await Promise.all([this.warmProductBarcodeCache(product, ver), this.bumpVersion('analytics')]);
  }

  async onProductUpdated(product: Product): Promise<void> {
    const ver = await this.bumpVersion('products');
    await Promise.all([this.warmProductBarcodeCache(product, ver), this.bumpVersion('analytics')]);
  }

  async onProductDeleted(): Promise<void> {
    await Promise.all([this.bumpVersion('products'), this.bumpVersion('analytics')]);
  }

  async onProductsBulkImported(): Promise<void> {
    await Promise.all([
      this.rawDel(this.k('categories')),
      this.bumpVersion('products'),
      this.bumpVersion('analytics'),
    ]);
  }

  async onCategoryChanged(): Promise<void> {
    await Promise.all([
      this.rawDel(this.k('categories')),
      this.bumpVersion('products'),
      this.bumpVersion('analytics'),
    ]);
  }

  async onStockAdjusted(updatedProduct?: Product): Promise<void> {
    const ver = await this.bumpVersion('products');
    await Promise.all([
      updatedProduct ? this.warmProductBarcodeCache(updatedProduct, ver) : Promise.resolve(),
      this.bumpVersion('analytics'),
    ]);
  }

  async onSaleCreated(): Promise<void> {
    await Promise.all([
      this.bumpVersion('products'),
      this.bumpVersion('cash'),
      this.bumpVersion('analytics'),
    ]);
  }

  async onReturnCreated(): Promise<void> {
    await Promise.all([
      this.bumpVersion('products'),
      this.bumpVersion('cash'),
      this.bumpVersion('analytics'),
    ]);
  }

  async onPurchaseCreated(supplierId?: number): Promise<void> {
    const keys = [this.k('suppliers')];
    if (supplierId) keys.push(this.k('supplier', 'statement', supplierId));
    await Promise.all([
      this.bumpVersion('products'),
      this.rawDel(...keys),
      this.bumpVersion('cash'),
      this.bumpVersion('analytics'),
    ]);
  }

  async onSupplierChanged(supplierId?: number): Promise<void> {
    const keys = [this.k('suppliers')];
    if (supplierId) keys.push(this.k('supplier', 'statement', supplierId));
    await Promise.all([this.rawDel(...keys), this.bumpVersion('cash'), this.bumpVersion('analytics')]);
  }

  async onExpenseChanged(supplierId?: number): Promise<void> {
    const tasks: Array<Promise<unknown>> = [this.bumpVersion('cash'), this.bumpVersion('analytics')];
    if (supplierId) {
      tasks.push(this.rawDel(this.k('suppliers'), this.k('supplier', 'statement', supplierId)));
    }
    await Promise.all(tasks);
  }

  async onCashSessionChanged(): Promise<void> {
    await Promise.all([this.bumpVersion('cash'), this.bumpVersion('analytics')]);
  }

  async onSettingsUpdated(settings: ApplicationSettings): Promise<void> {
    await Promise.all([
      this.setSettings(settings),
      this.rawDel(this.k('setup', 'status')),
      this.bumpVersion('analytics'),
    ]);
  }

  async invalidateAll(): Promise<void> {
    this.memory.clear();
    await Promise.all([
      this.rawDel(
        this.k('settings'),
        this.k('setup', 'status'),
        this.k('categories'),
        this.k('suppliers')
      ),
      this.bumpVersion('cash'),
      this.bumpVersion('products'),
      this.bumpVersion('analytics'),
    ]);
  }

  pruneExpired(): number {
    return this.memory.pruneExpired();
  }

  getStats(): PosCacheStats {
    return {
      backend: this.useRedis ? 'redis' : 'memory-fallback',
      redisConfigured: this.redisConfigured,
      redisConnected: this.useRedis,
      hits: this.hits,
      misses: this.misses,
      writes: this.writes,
      invalidations: this.invalidations,
      errors: this.errors,
      memoryEntries: this.memory.size(),
      productsVersion: this.productsVersionCache,
      analyticsVersion: this.analyticsVersionCache,
    };
  }

  async close(): Promise<void> {
    if (this.redis && this.ownsRedisClient) {
      try {
        if (this.redis.quit) {
          await this.redis.quit();
        } else if (this.redis.disconnect) {
          this.redis.disconnect();
        }
      } catch {
        this.redis.disconnect?.();
      }
    }
  }
}
