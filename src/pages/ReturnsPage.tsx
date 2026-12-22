import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, CreditCard, Minus, Plus, Printer, RotateCcw, Search, ShoppingBag, Trash2, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { ThermalReceiptModal } from '../components/ThermalReceiptModal';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { LoyaltyCustomer, Product, ReturnInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty } from '../utils/format';
import { groupNoBarcodeProductsByCategory } from '../utils/posCart';

interface DraftReturnLine {
  product: Product;
  qty: number;
  condition: 'sellable' | 'damaged';
}

const ReturnQtyField: React.FC<{
  qty: number;
  allowDecimal: boolean;
  onCommitQty: (val: number) => void;
}> = ({ qty, allowDecimal, onCommitQty }) => {
  const [draft, setDraft] = useState(String(qty));

  useEffect(() => {
    setDraft(String(qty));
  }, [qty]);

  return (
    <NumericKeypadInput
      compact
      allowDecimal={allowDecimal}
      value={draft}
      onChangeValue={(next) => {
        setDraft(next);
        if (next === '' || next.endsWith('.')) return;
        const parsed = Number.parseFloat(next);
        if (!Number.isNaN(parsed) && parsed > 0) {
          onCommitQty(parsed);
        }
      }}
      onEnter={() => {
        const parsed = Number.parseFloat(draft);
        if (!Number.isNaN(parsed) && parsed > 0) {
          onCommitQty(parsed);
        } else {
          setDraft(String(qty));
        }
      }}
      className="w-16 rounded-md border border-slate-200 py-1 text-center font-mono text-xs font-semibold tabular-nums"
    />
  );
};

export const ReturnsPage: React.FC = () => {
  const { lang, t, settings, activeCashSession, refreshActiveSession, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';

  const [products, setProducts] = useState<Product[]>([]);
  const [returnsList, setReturnsList] = useState<ReturnInvoice[]>([]);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [condition, setCondition] = useState<'sellable' | 'damaged'>('sellable');
  const [notes, setNotes] = useState('');
  const [draftItems, setDraftItems] = useState<DraftReturnLine[]>([]);
  const [printedReturn, setPrintedReturn] = useState<ReturnInvoice | null>(null);
  const [loyaltyQuery, setLoyaltyQuery] = useState('');
  const [loyaltyCustomer, setLoyaltyCustomer] = useState<LoyaltyCustomer | null>(null);
  const [loyaltySearching, setLoyaltySearching] = useState(false);
  const [saleIdInput, setSaleIdInput] = useState('');

  const scanInputRef = useRef<HTMLInputElement>(null);
  const scanBufferRef = useRef<{ text: string; lastTs: number }>({ text: '', lastTs: 0 });

  const loadData = useCallback(async () => {
    try {
      const [prods, rets] = await Promise.all([
        apiRequest<Product[]>('/products?active=true'),
        apiRequest<ReturnInvoice[]>('/returns'),
      ]);
      setProducts(prods);
      setReturnsList(rets);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load returns');
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const addProductToReturn = useCallback(
    (product: Product, qtyToAdd: number, itemCondition: 'sellable' | 'damaged') => {
      setDraftItems((prev) => {
        const idx = prev.findIndex(
          (d) => d.product.id === product.id && d.condition === itemCondition
        );
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            qty: Math.round((next[idx].qty + qtyToAdd) * 1000) / 1000,
          };
          return next;
        }
        return [...prev, { product, qty: qtyToAdd, condition: itemCondition }];
      });
    },
    []
  );

  const handleBarcodeScan = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;

      const localUnit = products.find(
        (p) => p.unit_barcode === code || (p.extra_barcodes?.includes(code) ?? false)
      );
      if (localUnit) {
        addProductToReturn(localUnit, 1, condition);
        setBarcodeInput('');
        return;
      }

      const localPack = products.find((p) => p.has_pack && p.pack_barcode === code);
      if (localPack) {
        addProductToReturn(localPack, Math.max(1, localPack.units_per_pack), condition);
        setBarcodeInput('');
        return;
      }

      try {
        const match = await apiRequest<{ product: Product; matchedAs: 'unit' | 'pack' }>(
          `/products/barcode/${encodeURIComponent(code)}`
        );
        const qtyToAdd =
          match.matchedAs === 'pack' ? Math.max(1, match.product.units_per_pack) : 1;
        addProductToReturn(match.product, qtyToAdd, condition);
        setBarcodeInput('');
      } catch {
        notify('error', `${t.pos.barcodeNotFound} (${code})`);
        setBarcodeInput('');
      }
    },
    [addProductToReturn, condition, notify, products, t.pos.barcodeNotFound]
  );

  // Global USB keyboard-wedge barcode listener on Returns screen
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const now = Date.now();
      if (e.key === 'Enter' && scanBufferRef.current.text.length >= 4) {
        const scanned = scanBufferRef.current.text;
        scanBufferRef.current = { text: '', lastTs: 0 };
        handleBarcodeScan(scanned);
        return;
      }
      if (e.key.length === 1) {
        if (now - scanBufferRef.current.lastTs > 120) {
          scanBufferRef.current = { text: e.key, lastTs: now };
        } else {
          scanBufferRef.current = { text: scanBufferRef.current.text + e.key, lastTs: now };
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBarcodeScan]);

  const updateDraftQty = (idx: number, nextQty: number) => {
    if (Number.isNaN(nextQty) || nextQty <= 0) {
      setDraftItems((prev) => prev.filter((_, i) => i !== idx));
      return;
    }
    const line = draftItems[idx];
    if (!line) return;
    const cleanQty = line.product.allow_decimal
      ? Math.round(nextQty * 1000) / 1000
      : Math.floor(nextQty);
    if (cleanQty <= 0) {
      setDraftItems((prev) => prev.filter((_, i) => i !== idx));
      return;
    }
    setDraftItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, qty: cleanQty } : item))
    );
  };

  const toggleDraftCondition = (idx: number) => {
    setDraftItems((prev) =>
      prev.map((item, i) =>
        i === idx
          ? { ...item, condition: item.condition === 'sellable' ? 'damaged' : 'sellable' }
          : item
      )
    );
  };

  const draftTotalCents = draftItems.reduce(
    (sum, item) => sum + Math.round(item.qty * item.product.unit_selling_price_cents),
    0
  );

  const noBarcodeGroups = useMemo(
    () => groupNoBarcodeProductsByCategory(products, lang, t.pos.uncategorized),
    [lang, products, t.pos.uncategorized]
  );

  const handleLoyaltyLookup = useCallback(async () => {
    const q = loyaltyQuery.trim();
    if (!q || loyaltySearching) return;
    setLoyaltySearching(true);
    try {
      const found = await apiRequest<LoyaltyCustomer>(
        `/loyalty/customers/lookup?q=${encodeURIComponent(q)}`
      );
      setLoyaltyCustomer(found);
      setLoyaltyQuery('');
      if (!found.is_active) {
        notify('error', t.loyalty.posInactiveWarning);
      }
    } catch {
      notify('error', t.loyalty.posNotFound);
    } finally {
      setLoyaltySearching(false);
    }
  }, [loyaltyQuery, loyaltySearching, notify, t.loyalty.posInactiveWarning, t.loyalty.posNotFound]);

  const submitReturn = () => {
    if (draftItems.length === 0) return;
    const parsedSaleId = saleIdInput.trim() ? Number(saleIdInput.trim()) : null;
    if (parsedSaleId !== null && (!Number.isInteger(parsedSaleId) || parsedSaleId <= 0)) {
      notify('error', `${t.loyalty.returnSaleOptional}`);
      return;
    }
    confirmAction({
      message: `${t.ret.submitReturn} (${formatDZD(draftTotalCents, lang, currency)})?`,
      onConfirm: async () => {
        try {
          const created = await apiRequest<ReturnInvoice>('/returns', {
            method: 'POST',
            body: JSON.stringify({
              items: draftItems.map((d) => ({
                product_id: d.product.id,
                qty: d.qty,
                condition: d.condition,
              })),
              customer_id: loyaltyCustomer?.id ?? null,
              sale_id: parsedSaleId,
              notes,
            }),
          });
          setDraftItems([]);
          setNotes('');
          setLoyaltyCustomer(null);
          setLoyaltyQuery('');
          setSaleIdInput('');
          setPrintedReturn(created);
          notify('success', t.saveBtn);
          await Promise.all([loadData(), refreshActiveSession()]);
          scanInputRef.current?.focus();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to submit return');
        }
      },
    });
  };

  const viewReturnReceipt = async (id: number) => {
    try {
      const detail = await apiRequest<ReturnInvoice>(`/returns/${id}`);
      setPrintedReturn(detail);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load return');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* New Return Invoice via Barcode Scanner */}
      <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-slate-600" />
            <span>{t.ret.newReturn}</span>
          </h2>
        </div>

        {!activeCashSession && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            {t.pos.openSessionWarning}
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t.ret.condition}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCondition('sellable')}
                className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                  condition === 'sellable'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {t.ret.sellable}
              </button>
              <button
                type="button"
                onClick={() => setCondition('damaged')}
                className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                  condition === 'damaged'
                    ? 'border-red-600 bg-red-50 text-red-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {t.ret.damaged}
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleBarcodeScan(barcodeInput);
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Barcode className="h-4 w-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                ref={scanInputRef}
                type="text"
                autoFocus
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                placeholder={t.pos.scanOrSearch}
                className="w-full rounded-lg border border-slate-300 ps-9 pe-3 py-2.5 font-mono text-sm focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
            >
              Scan
            </button>
          </form>
          <p className="text-[11px] text-slate-500">{t.pos.barcodeHint}</p>

          {noBarcodeGroups.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5 max-h-56 overflow-y-auto">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <ShoppingBag className="h-3.5 w-3.5 text-emerald-600" />
                <span>{t.pos.noBarcodePanel}</span>
              </div>
              {noBarcodeGroups.map((group) => (
                <div key={group.categoryKey} className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500 border-b border-slate-200 pb-0.5">
                    {group.categoryName}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {group.products.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProductToReturn(p, 1, condition)}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:border-emerald-500"
                      >
                        {lang === 'ar' ? p.name_ar : p.name_fr}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="divide-y divide-slate-100 border-t border-slate-200 pt-2 max-h-72 overflow-y-auto">
          {draftItems.map((d, idx) => (
            <div key={`${d.product.id}-${d.condition}-${idx}`} className="py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-900 truncate">
                  {lang === 'ar' ? d.product.name_ar : d.product.name_fr}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-slate-500">
                  <span className="tabular-nums">
                    {formatDZD(d.product.unit_selling_price_cents, lang, currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleDraftCondition(idx)}
                    className={`underline font-medium ${
                      d.condition === 'damaged' ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {d.condition === 'sellable' ? t.ret.sellable : t.ret.damaged}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => updateDraftQty(idx, d.qty - (d.product.allow_decimal ? 0.5 : 1))}
                  className="h-7 w-7 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <ReturnQtyField
                  qty={d.qty}
                  allowDecimal={Boolean(d.product.allow_decimal)}
                  onCommitQty={(val) => updateDraftQty(idx, val)}
                />
                <button
                  type="button"
                  onClick={() => updateDraftQty(idx, d.qty + (d.product.allow_decimal ? 0.5 : 1))}
                  className="h-7 w-7 rounded-md border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}
                className="p-1 text-slate-400 hover:text-red-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          {draftItems.length === 0 && (
            <div className="py-6 text-center text-xs text-slate-400">{t.noData}</div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
              <CreditCard className="h-3.5 w-3.5 text-emerald-700" />
              <span>{t.loyalty.returnCustomerOptional}</span>
            </label>
            {loyaltyCustomer ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-emerald-900 truncate">
                    {loyaltyCustomer.full_name}
                  </div>
                  <div className="font-mono text-[11px] text-emerald-700">
                    {loyaltyCustomer.card_number} · {loyaltyCustomer.points_balance} {t.loyalty.points}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLoyaltyCustomer(null)}
                  className="p-1 text-emerald-700 hover:text-red-600"
                  title={t.loyalty.posClearCustomer}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={loyaltyQuery}
                  onChange={(e) => setLoyaltyQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleLoyaltyLookup();
                    }
                  }}
                  placeholder={t.loyalty.returnLookupPlaceholder}
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={loyaltySearching || !loyaltyQuery.trim()}
                  onClick={handleLoyaltyLookup}
                  className="rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-40 flex items-center gap-1"
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t.loyalty.returnSaleOptional}
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={saleIdInput}
              onChange={(e) => setSaleIdInput(e.target.value.replace(/[^\d]/g, ''))}
              placeholder="ID (ex: 42)"
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-emerald-600 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t.placeholders.notes}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
          />
        </div>

        <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600">{t.ret.refundTotal}</span>
          <span className="font-mono text-lg font-bold text-red-600 tabular-nums">
            {formatDZD(draftTotalCents, lang, currency)}
          </span>
        </div>

        <button
          type="button"
          disabled={draftItems.length === 0 || !activeCashSession}
          onClick={submitReturn}
          className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-45"
        >
          {t.ret.submitReturn}
        </button>
      </div>

      {/* Return History */}
      <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">{t.ret.history}</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.receipt.returnNo}</th>
                <th className="px-4 py-3 text-start font-medium">{t.date}</th>
                <th className="px-4 py-3 text-start font-medium">{t.inv.operator}</th>
                <th className="px-4 py-3 text-end font-medium">{t.total}</th>
                <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {returnsList.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">{r.return_number}</td>
                  <td className="px-4 py-3 text-xs text-slate-600 tabular-nums">
                    {formatDateTime(r.created_at, lang)}
                  </td>
                  <td className="px-4 py-3 text-slate-700">
                    <div>{r.user_name_snapshot}</div>
                    {r.loyalty_points_reversed ? (
                      <div className="mt-0.5 inline-flex items-center gap-1 rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800">
                        {t.loyalty.receiptPointsReversed}: -{r.loyalty_points_reversed} {t.loyalty.points}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-end font-mono font-semibold text-red-600 tabular-nums">
                    -{formatDZD(r.total_cents, lang, currency)}
                  </td>
                  <td className="px-4 py-3 text-end">
                    <button
                      type="button"
                      onClick={() => viewReturnReceipt(r.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      <span>{t.printBtn}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {returnsList.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                    {t.noData}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {printedReturn && (
        <ThermalReceiptModal
          returnInvoice={printedReturn}
          onClose={() => setPrintedReturn(null)}
        />
      )}
    </div>
  );
};
