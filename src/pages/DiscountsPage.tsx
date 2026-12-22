import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Edit3,
  Pause,
  Percent,
  Play,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { DiscountStatus, DiscountType, Product, ProductDiscount } from '../types/omnipos';
import { formatDateTime, formatDZD, inputToCents } from '../utils/format';
import {
  computeDiscountedUnitPriceCents,
  formatDiscountLabel,
  getProductDiscountStatus,
} from '../utils/posCart';

type StatusFilter = 'all' | DiscountStatus;

function toDatetimeLocalValue(raw?: string | null): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (!raw) {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s}T00:00`;
  }
  const normalized = s.replace(' ', 'T');
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime()) && (s.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(s))) {
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
  }
  return normalized.slice(0, 16);
}

function addDaysToDatetimeLocal(base: string, days: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const start = base ? new Date(base) : new Date();
  const safe = Number.isNaN(start.getTime()) ? new Date() : start;
  safe.setDate(safe.getDate() + days);
  return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}T${pad(safe.getHours())}:${pad(safe.getMinutes())}`;
}

function centsToInput(cents: number): string {
  if (!cents) return '';
  const dzd = cents / 100;
  return Number.isInteger(dzd) ? String(dzd) : dzd.toFixed(2).replace(/\.?0+$/, '');
}

function formatQty(val: number): string {
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

export const DiscountsPage: React.FC = () => {
  const { lang, t, settings, hasPerm, notify, confirmAction } = useApp();
  const d = t.discounts;
  const currency = settings?.currency || 'DZD';
  const canManage = hasPerm('products.manage');

  const [discounts, setDiscounts] = useState<ProductDiscount[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductDiscount | null>(null);
  const [saving, setSaving] = useState(false);
  const [productQuery, setProductQuery] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);
  const [offerName, setOfferName] = useState('');
  const [discountType, setDiscountType] = useState<DiscountType>('percentage');
  const [discountValueInput, setDiscountValueInput] = useState('10');
  const [startsAt, setStartsAt] = useState(() => toDatetimeLocalValue());
  const [endsAt, setEndsAt] = useState('');
  const [maxQtyInput, setMaxQtyInput] = useState('');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [resetUsedQty, setResetUsedQty] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [discRes, prodRes] = await Promise.all([
        apiRequest<ProductDiscount[]>('/discounts'),
        apiRequest<Product[]>('/products?includeInactive=false'),
      ]);
      setDiscounts(Array.isArray(discRes) ? discRes : []);
      setProducts(Array.isArray(prodRes) ? prodRes : []);
      setNowTick(Date.now());
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Erreur');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Auto-refresh live statuses every 30s so expired/scheduled labels update without reload
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  useRealtimeEvent(['discount:changed', 'product:changed', 'database:restored'], () => {
    void loadData();
  });

  const enrichedDiscounts = useMemo(() => {
    return discounts.map((row) => ({
      ...row,
      liveStatus: getProductDiscountStatus(row, nowTick) as DiscountStatus,
    }));
  }, [discounts, nowTick]);

  const summary = useMemo(() => {
    let active = 0;
    let scheduled = 0;
    let ended = 0;
    let usedUnits = 0;
    for (const row of enrichedDiscounts) {
      if (row.liveStatus === 'active') active += 1;
      else if (row.liveStatus === 'scheduled') scheduled += 1;
      else if (row.liveStatus === 'expired' || row.liveStatus === 'exhausted') ended += 1;
      usedUnits += Number(row.used_quantity || 0);
    }
    return { active, scheduled, ended, usedUnits: Math.round(usedUnits * 100) / 100 };
  }, [enrichedDiscounts]);

  const filteredDiscounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedDiscounts.filter((row) => {
      if (statusFilter !== 'all' && row.liveStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        (row.name || '').toLowerCase().includes(q) ||
        (row.product_name_fr || '').toLowerCase().includes(q) ||
        (row.product_name_ar || '').toLowerCase().includes(q) ||
        (row.unit_barcode || '').toLowerCase().includes(q) ||
        (row.notes || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedDiscounts, search, statusFilter]);

  const productMap = useMemo(() => {
    const m = new Map<number, Product>();
    for (const p of products) m.set(p.id, p);
    return m;
  }, [products]);

  const selectedProduct = selectedProductId ? productMap.get(selectedProductId) ?? null : null;

  const pickerResults = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    const list = !q
      ? products
      : products.filter(
          (p) =>
            p.name_fr.toLowerCase().includes(q) ||
            p.name_ar.toLowerCase().includes(q) ||
            (p.unit_barcode || '').toLowerCase().includes(q) ||
            (p.pack_barcode || '').toLowerCase().includes(q) ||
            (p.extra_barcodes || []).some((bc) => bc.toLowerCase().includes(q))
        );
    return list.slice(0, 30);
  }, [products, productQuery]);

  const previewPricing = useMemo(() => {
    if (!selectedProduct) return null;
    const base = Number(selectedProduct.unit_selling_price_cents || 0);
    const numericVal =
      discountType === 'percentage'
        ? Number(discountValueInput.replace(',', '.'))
        : inputToCents(discountValueInput);
    if (!Number.isFinite(numericVal) || numericVal <= 0) {
      return { base, discounted: base, savings: 0 };
    }
    const { discountedUnitPriceCents, discountPerUnitCents } = computeDiscountedUnitPriceCents(base, {
      discount_type: discountType,
      discount_value: numericVal,
    });
    return { base, discounted: discountedUnitPriceCents, savings: discountPerUnitCents };
  }, [selectedProduct, discountType, discountValueInput]);

  const openCreateModal = () => {
    setEditing(null);
    setProductQuery('');
    setSelectedProductId(null);
    setOfferName('');
    setDiscountType('percentage');
    setDiscountValueInput('10');
    const nowLocal = toDatetimeLocalValue();
    setStartsAt(nowLocal);
    setEndsAt(addDaysToDatetimeLocal(nowLocal, 7));
    setMaxQtyInput('');
    setNotes('');
    setIsActive(true);
    setResetUsedQty(false);
    setModalOpen(true);
  };

  const openEditModal = (row: ProductDiscount) => {
    setEditing(row);
    setProductQuery('');
    setSelectedProductId(row.product_id);
    setOfferName(row.name || '');
    setDiscountType(row.discount_type);
    setDiscountValueInput(
      row.discount_type === 'percentage'
        ? String(row.discount_value)
        : centsToInput(row.discount_value)
    );
    setStartsAt(toDatetimeLocalValue(row.starts_at));
    setEndsAt(row.ends_at ? toDatetimeLocalValue(row.ends_at) : '');
    setMaxQtyInput(row.max_quantity ? String(row.max_quantity) : '');
    setNotes(row.notes || '');
    setIsActive(Number(row.is_active) === 1);
    setResetUsedQty(false);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductId || !selectedProduct) {
      notify('info', d.validationProduct);
      return;
    }
    const parsedVal =
      discountType === 'percentage'
        ? Number(discountValueInput.replace(',', '.'))
        : inputToCents(discountValueInput);

    if (!Number.isFinite(parsedVal) || parsedVal <= 0) {
      notify('info', d.validationValue);
      return;
    }
    if (discountType === 'percentage' && parsedVal > 100) {
      notify('info', d.validationPercentMax);
      return;
    }
    if (
      discountType === 'fixed_amount' &&
      parsedVal > Number(selectedProduct.unit_selling_price_cents || 0)
    ) {
      notify('info', d.validationFixedMax);
      return;
    }
    if (endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      notify('info', d.validationDates);
      return;
    }

    const maxQtyClean = maxQtyInput.trim();
    const maxQuantity = maxQtyClean ? Number(maxQtyClean.replace(',', '.')) : null;
    const payload = {
      product_id: selectedProductId,
      name: offerName.trim() || null,
      discount_type: discountType,
      discount_value: parsedVal,
      starts_at: startsAt,
      ends_at: endsAt.trim() || null,
      max_quantity: maxQuantity && maxQuantity > 0 ? maxQuantity : null,
      is_active: isActive,
      notes: notes.trim() || null,
      ...(editing && resetUsedQty ? { reset_used_quantity: true } : {}),
    };

    setSaving(true);
    try {
      if (editing) {
        await apiRequest<ProductDiscount>(`/discounts/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        notify('success', d.updatedToast);
      } else {
        await apiRequest<ProductDiscount>('/discounts', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notify('success', d.createdToast);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Erreur');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (row: ProductDiscount) => {
    try {
      const nextActive = Number(row.is_active) !== 1;
      await apiRequest<ProductDiscount>(`/discounts/${row.id}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      notify('success', nextActive ? d.resumedToast : d.pausedToast);
      await loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Erreur');
    }
  };

  const handleDelete = (row: ProductDiscount) => {
    const productTitle =
      lang === 'ar'
        ? row.product_name_ar || row.product_name_fr || ''
        : row.product_name_fr || row.product_name_ar || '';
    confirmAction({
      title: d.deleteTitle,
      message: `${productTitle}${row.name ? ` — ${row.name}` : ''}. ${d.deleteConfirm}`,
      onConfirm: async () => {
        try {
          await apiRequest(`/discounts/${row.id}`, { method: 'DELETE' });
          notify('success', d.deletedToast);
          await loadData();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Erreur');
        }
      },
    });
  };

  const getStatusLabel = (status: DiscountStatus): { label: string; className: string } => {
    switch (status) {
      case 'active':
        return { label: d.statusActive, className: 'text-emerald-700 dark:text-emerald-400' };
      case 'scheduled':
        return { label: d.statusScheduled, className: 'text-indigo-700 dark:text-indigo-400' };
      case 'expired':
        return { label: d.statusExpired, className: 'text-slate-500 dark:text-slate-400' };
      case 'exhausted':
        return { label: d.statusExhausted, className: 'text-amber-700 dark:text-amber-400' };
      case 'paused':
        return { label: d.statusPaused, className: 'text-rose-700 dark:text-rose-400' };
    }
  };

  const statusTabs: Array<{ key: StatusFilter; label: string }> = [
    { key: 'all', label: d.filterAll },
    { key: 'active', label: d.filterActive },
    { key: 'scheduled', label: d.filterScheduled },
    { key: 'expired', label: d.filterExpired },
    { key: 'exhausted', label: d.filterExhausted },
    { key: 'paused', label: d.filterPaused },
  ];

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {d.title}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-2xl">
            {d.subtitle}
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{d.newDiscount}</span>
          </button>
        )}
      </div>

      {!canManage && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-800/40 px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
          {d.readOnlyNotice}
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {d.summaryActive}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {summary.active}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {d.summaryScheduled}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
            {summary.scheduled}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {d.summaryEnded}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-700 dark:text-slate-300">
            {summary.ended}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {d.summaryUnitsUsed}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {formatQty(summary.usedUnits)}
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1">
          {statusTabs.map((tabItem) => {
            const active = statusFilter === tabItem.key;
            return (
              <button
                key={tabItem.key}
                type="button"
                onClick={() => setStatusFilter(tabItem.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {tabItem.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={d.searchPlaceholder}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ps-9 pe-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Data Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
            {t.loading}
          </div>
        ) : filteredDiscounts.length === 0 ? (
          <div className="py-16 px-4 text-center">
            <Tag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {discounts.length === 0 ? d.emptyTitle : d.emptyFiltered}
            </p>
            {canManage && discounts.length === 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{d.newDiscount}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colProduct}</th>
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colPrice}</th>
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colDiscount}</th>
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colDuration}</th>
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colQuantity}</th>
                  <th className="text-start px-4 py-3 whitespace-nowrap">{d.colStatus}</th>
                  {canManage && (
                    <th className="text-end px-4 py-3 whitespace-nowrap">{d.colActions}</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredDiscounts.map((row) => {
                  const title =
                    lang === 'ar'
                      ? row.product_name_ar || row.product_name_fr || `#${row.product_id}`
                      : row.product_name_fr || row.product_name_ar || `#${row.product_id}`;
                  const statusMeta = getStatusLabel(row.liveStatus);
                  const normalCents = Number(row.unit_selling_price_cents || 0);
                  const discountedCents = Number(row.discounted_unit_price_cents ?? normalCents);
                  const maxQty = row.max_quantity && row.max_quantity > 0 ? Number(row.max_quantity) : null;
                  const usedQty = Number(row.used_quantity || 0);
                  const pctUsed = maxQty ? Math.min(100, Math.round((usedQty / maxQty) * 100)) : 0;

                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {title}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                          {row.name && <span>{row.name}</span>}
                          {row.name && row.unit_barcode && <span aria-hidden="true">·</span>}
                          {row.unit_barcode && <span className="font-mono">{row.unit_barcode}</span>}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                        <span className="text-xs text-slate-400 line-through me-2">
                          {formatDZD(normalCents, lang, currency)}
                        </span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {formatDZD(discountedCents, lang, currency)}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap tabular-nums font-semibold text-indigo-700 dark:text-indigo-400">
                        {formatDiscountLabel(row, currency)}
                      </td>

                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                        <div>
                          <span className="text-slate-400 me-1">{d.from}:</span>
                          {formatDateTime(row.starts_at, lang)}
                        </div>
                        <div className="mt-0.5">
                          <span className="text-slate-400 me-1">{d.until}:</span>
                          {row.ends_at ? formatDateTime(row.ends_at, lang) : d.noEndDate}
                        </div>
                      </td>

                      <td className="px-4 py-3 min-w-[155px] tabular-nums">
                        {maxQty ? (
                          <div>
                            <div className="flex items-center justify-between text-xs mb-1">
                              <span className="text-slate-700 dark:text-slate-200 font-medium">
                                {formatQty(usedQty)} / {formatQty(maxQty)}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                {formatQty(Math.max(0, maxQty - usedQty))} {d.remainingShort}
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  pctUsed >= 100
                                    ? 'bg-amber-500'
                                    : pctUsed >= 80
                                      ? 'bg-orange-500'
                                      : 'bg-indigo-600 dark:bg-indigo-400'
                                }`}
                                style={{ width: `${pctUsed}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {d.unlimited}
                            {usedQty > 0 && (
                              <span className="ms-1.5 text-slate-700 dark:text-slate-300 font-medium">
                                · {formatQty(usedQty)}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`text-xs font-semibold ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                      </td>

                      {canManage && (
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => void handleToggle(row)}
                              title={Number(row.is_active) === 1 ? d.pause : d.resume}
                              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              {Number(row.is_active) === 1 ? (
                                <Pause className="w-4 h-4" />
                              ) : (
                                <Play className="w-4 h-4" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(row)}
                              title={t.editBtn}
                              className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(row)}
                              title={t.deleteBtn}
                              className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Percent className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {editing ? d.editDiscount : d.newDiscount}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSave(e)} className="p-5 space-y-4">
              {/* Product Picker */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {d.fieldProduct}
                </label>
                {selectedProduct ? (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {lang === 'ar'
                          ? selectedProduct.name_ar || selectedProduct.name_fr
                          : selectedProduct.name_fr || selectedProduct.name_ar}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatDZD(selectedProduct.unit_selling_price_cents, lang, currency)}
                        {selectedProduct.unit_barcode ? ` · ${selectedProduct.unit_barcode}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProductId(null);
                        setProductQuery('');
                      }}
                      className="text-xs font-semibold text-indigo-700 dark:text-indigo-400 hover:underline shrink-0 cursor-pointer"
                    >
                      {d.changeProduct}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={productQuery}
                        onChange={(e) => setProductQuery(e.target.value)}
                        placeholder={d.pickProductPlaceholder}
                        autoFocus
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-9 pe-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                      />
                    </div>
                    <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                      {pickerResults.length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                          {d.noProductsFound}
                        </div>
                      ) : (
                        pickerResults.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setSelectedProductId(p.id)}
                            className="w-full flex items-center justify-between gap-3 px-3 py-2 text-start hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                {lang === 'ar' ? p.name_ar || p.name_fr : p.name_fr || p.name_ar}
                              </div>
                              {p.unit_barcode && (
                                <div className="text-[11px] font-mono text-slate-400">
                                  {p.unit_barcode}
                                </div>
                              )}
                            </div>
                            <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                              {formatDZD(p.unit_selling_price_cents, lang, currency)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Offer Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {d.fieldName}
                </label>
                <input
                  type="text"
                  value={offerName}
                  onChange={(e) => setOfferName(e.target.value)}
                  placeholder={d.fieldNamePlaceholder}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
              </div>

              {/* Type & Value */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    {d.fieldType}
                  </label>
                  <div className="grid grid-cols-2 rounded-lg border border-slate-300 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/60">
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountType('percentage');
                        setDiscountValueInput('10');
                      }}
                      className={`py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        discountType === 'percentage'
                          ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {d.typePercentage}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountType('fixed_amount');
                        setDiscountValueInput('');
                      }}
                      className={`py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        discountType === 'fixed_amount'
                          ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {d.typeFixed}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    {discountType === 'percentage' ? d.fieldValuePercent : `${d.fieldValueFixed} (${currency})`}
                  </label>
                  <input
                    type="number"
                    step={discountType === 'percentage' ? '0.5' : '0.01'}
                    min="0.01"
                    max={discountType === 'percentage' ? '100' : undefined}
                    value={discountValueInput}
                    onChange={(e) => setDiscountValueInput(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Live Price Preview */}
              {previewPricing && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 px-4 py-3 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">{d.previewNormal}</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                      {formatDZD(previewPricing.base, lang, currency)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">{d.previewDiscounted}</div>
                    <div className="mt-0.5 font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatDZD(previewPricing.discounted, lang, currency)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">{d.previewSavings}</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-indigo-700 dark:text-indigo-400">
                      -{formatDZD(previewPricing.savings, lang, currency)}
                    </div>
                  </div>
                </div>
              )}

              {/* Duration */}
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      {d.fieldStartsAt}
                    </label>
                    <input
                      type="datetime-local"
                      value={startsAt}
                      onChange={(e) => setStartsAt(e.target.value)}
                      required
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      {d.fieldEndsAt}
                    </label>
                    <input
                      type="datetime-local"
                      value={endsAt}
                      onChange={(e) => setEndsAt(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <CalendarClock className="w-3.5 h-3.5 text-slate-400 me-0.5" />
                  {[
                    { label: d.preset1d, days: 1 },
                    { label: d.preset3d, days: 3 },
                    { label: d.preset7d, days: 7 },
                    { label: d.preset30d, days: 30 },
                  ].map((preset) => (
                    <button
                      key={preset.days}
                      type="button"
                      onClick={() => setEndsAt(addDaysToDatetimeLocal(startsAt, preset.days))}
                      className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEndsAt('')}
                    className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {d.presetUnlimited}
                  </button>
                </div>
              </div>

              {/* Quantity Cap */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {d.fieldMaxQty}
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={maxQtyInput}
                  onChange={(e) => setMaxQtyInput(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {d.fieldMaxQtyHint}
                </p>
              </div>

              {/* Notes */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {d.fieldNotes}
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={d.fieldNotesPlaceholder}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
              </div>

              {/* Toggles */}
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>{d.fieldActive}</span>
                </label>
                {editing && Number(editing.used_quantity || 0) > 0 && (
                  <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={resetUsedQty}
                      onChange={(e) => setResetUsedQty(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>
                      {d.resetUsedQty} ({formatQty(Number(editing.used_quantity || 0))})
                    </span>
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? t.loading : t.saveBtn}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
