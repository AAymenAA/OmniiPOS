import React, { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { ReturnInvoice, SaleInvoice } from '../types/omnipos';
import { formatDateTime, formatDZD, formatQty } from '../utils/format';

interface ThermalReceiptModalProps {
  sale?: SaleInvoice | null;
  returnInvoice?: ReturnInvoice | null;
  autoPrint?: boolean;
  hideChangeDetails?: boolean;
  embedded?: boolean;
  onClose: () => void;
}

export const ThermalReceiptModal: React.FC<ThermalReceiptModalProps> = ({
  sale,
  returnInvoice,
  autoPrint = false,
  embedded = false,
  onClose,
}) => {
  const { lang, t, settings } = useApp();
  const [paperWidth, setPaperWidth] = useState<'58mm' | '80mm'>(
    settings?.receipt_paper_width === '58mm' ? '58mm' : '80mm'
  );

  useEffect(() => {
    if (!sale && !returnInvoice) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, returnInvoice, sale]);

  useEffect(() => {
    if (!autoPrint || (!sale && !returnInvoice)) return;
    const timer = window.setTimeout(() => {
      window.print();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [autoPrint, returnInvoice, sale]);

  if (!sale && !returnInvoice) return null;

  const isReturn = Boolean(returnInvoice);
  const currency = settings?.currency || 'DZD';
  const footerText =
    lang === 'ar'
      ? settings?.receipt_footer_ar || t.appName
      : settings?.receipt_footer_fr || t.appName;

  const handlePrint = () => {
    window.print();
  };

  return (
    <div
      className={
        embedded
          ? 'h-full min-h-0 flex flex-col'
          : 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:static print:bg-transparent print:p-0'
      }
    >
      <div
        className={
          embedded
            ? 'w-full h-full min-h-0 flex flex-col overflow-hidden'
            : 'w-full max-w-lg h-[min(85vh,640px)] flex flex-col rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden print:h-auto print:overflow-visible print:border-0 print:shadow-none'
        }
      >
        {!embedded && (
          <div className="no-print shrink-0 flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-900">
              {isReturn ? t.receipt.returnTitle : t.receipt.title}
            </h3>
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setPaperWidth('58mm')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  paperWidth === '58mm' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.receipt.paper58}
              </button>
              <button
                type="button"
                onClick={() => setPaperWidth('80mm')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  paperWidth === '80mm' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.receipt.paper80}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <Printer className="h-3.5 w-3.5" />
              {t.printBtn}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          </div>
        )}

        {/* Printable Thermal Sheet (scrolls inside fixed-height modal if long) */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto bg-slate-100 ${
            embedded ? 'p-3 sm:p-5' : 'p-6'
          } flex justify-center items-start print:overflow-visible print:bg-white print:p-0`}
        >
          <div
            className={`receipt-paper bg-white text-slate-900 border border-slate-200 p-4 font-mono text-xs shadow-xs ${
              paperWidth === '58mm' ? 'thermal-58mm w-[220px]' : 'thermal-80mm w-[302px]'
            }`}
          >
            <div className="text-center border-b border-dashed border-slate-400 pb-2.5 mb-2.5">
              <div className="text-sm font-bold">{settings?.store_name || 'OmniPOS Market'}</div>
              {settings?.store_address && <div className="text-[11px]">{settings.store_address}</div>}
              {settings?.store_phone && <div className="text-[11px]">{settings.store_phone}</div>}
              <div className="mt-1 font-semibold">
                {isReturn ? t.receipt.returnTitle : t.receipt.title}
              </div>
              {sale?.status === 'voided' && (
                <div className="mt-1 inline-block rounded border border-rose-600 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                  {t.loyalty.voidedBadge}
                </div>
              )}
            </div>

            <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 mb-2 text-[11px]">
              <div className="flex justify-between">
                <span>{isReturn ? t.receipt.returnNo : t.receipt.invoiceNo}:</span>
                <span className="font-semibold">
                  {sale ? sale.invoice_number : returnInvoice?.return_number}
                </span>
              </div>
              <div className="flex justify-between">
                <span>{t.date}:</span>
                <span>{formatDateTime(sale ? sale.created_at : returnInvoice?.created_at, lang)}</span>
              </div>
              <div className="flex justify-between">
                <span>{t.receipt.cashier}:</span>
                <span>{sale ? sale.cashier_name_snapshot : returnInvoice?.user_name_snapshot}</span>
              </div>
              {(sale?.customer_name_snapshot || returnInvoice?.customer_name_snapshot) && (
                <div className="flex justify-between">
                  <span>{t.loyalty.receiptCustomer}:</span>
                  <span className="font-semibold">
                    {sale ? sale.customer_name_snapshot : returnInvoice?.customer_name_snapshot}
                  </span>
                </div>
              )}
              {sale?.customer_card_number_snapshot && (
                <div className="flex justify-between">
                  <span>{t.loyalty.receiptCard}:</span>
                  <span className="font-mono" dir="ltr">{sale.customer_card_number_snapshot}</span>
                </div>
              )}
            </div>

            <div className="border-b border-dashed border-slate-400 pb-2 mb-2">
              <div className="flex justify-between font-bold text-[10px] mb-1 border-b border-slate-200 pb-1">
                <span>{t.nav.products}</span>
                <span>{t.total}</span>
              </div>
              {sale?.items?.map((item) => {
                const itemDiscountCents = Number(item.discount_amount_cents || 0);
                const hasPromoDiscount = itemDiscountCents > 0;
                const isTieredPack =
                  !hasPromoDiscount &&
                  !item.is_pack &&
                  item.units_per_pack_snapshot >= 2 &&
                  item.qty >= item.units_per_pack_snapshot &&
                  item.line_total_cents !== Math.round(item.qty * item.unit_price_cents);
                const packs = isTieredPack
                  ? Math.floor((item.qty + 1e-9) / item.units_per_pack_snapshot)
                  : 0;
                const remUnits = isTieredPack
                  ? Math.max(0, Math.round((item.qty - packs * item.units_per_pack_snapshot) * 1000) / 1000)
                  : 0;
                const packPrice =
                  isTieredPack && packs > 0
                    ? Math.round((item.line_total_cents - Math.round(remUnits * item.unit_price_cents)) / packs)
                    : 0;
                const discountedQty = Number(item.discounted_qty || 0);
                const regularQty = Math.max(0, Math.round((item.qty - discountedQty) * 1000) / 1000);
                const origUnitCents = Number(item.original_unit_price_cents || item.unit_price_cents);

                return (
                  <div key={item.id} className="py-1 border-b border-dotted border-slate-200 last:border-0">
                    <div className="font-medium truncate">
                      {item.product_name_snapshot}{' '}
                      {item.is_pack ? `(${t.pos.packBadge} x${item.units_per_pack_snapshot})` : ''}
                      {hasPromoDiscount && item.discount_label_snapshot ? ` (${item.discount_label_snapshot})` : ''}
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-700">
                      <span className="tabular-nums">
                        {hasPromoDiscount
                          ? `${formatQty(discountedQty)} × ${formatDZD(item.unit_price_cents, lang, currency)}${
                              regularQty > 0
                                ? ` + ${formatQty(regularQty)} × ${formatDZD(origUnitCents, lang, currency)}`
                                : ''
                            }`
                          : isTieredPack
                            ? `${formatQty(item.qty)} (${packs} ${t.pos.packBadge} × ${formatDZD(packPrice, lang, currency)}${
                                remUnits > 0
                                  ? ` + ${formatQty(remUnits)} × ${formatDZD(item.unit_price_cents, lang, currency)}`
                                  : ''
                              })`
                            : `${formatQty(item.qty)} × ${formatDZD(item.unit_price_cents, lang, currency)}`}
                      </span>
                      <span className="font-semibold tabular-nums">
                        {formatDZD(item.line_total_cents, lang, currency)}
                      </span>
                    </div>
                    {hasPromoDiscount && (
                      <div className="flex justify-between text-[10px] text-emerald-700 tabular-nums">
                        <span>
                          {t.discounts.receiptNormalUnit}: {formatDZD(origUnitCents, lang, currency)}
                        </span>
                        <span>-{formatDZD(itemDiscountCents, lang, currency)}</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {returnInvoice?.items?.map((item, idx) => (
                <div key={idx} className="py-1 border-b border-dotted border-slate-200 last:border-0">
                  <div className="font-medium truncate">
                    {item.product_name_snapshot} ({item.condition === 'sellable' ? t.ret.sellable : t.ret.damaged})
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-700">
                    <span className="tabular-nums">
                      {formatQty(item.qty)} × {formatDZD(item.unit_price_cents, lang, currency)}
                    </span>
                    <span className="font-semibold tabular-nums">
                      -{formatDZD(item.line_total_cents, lang, currency)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1 text-[11px]">
              {sale && Number(sale.promo_discount_cents || 0) > 0 && (
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>{t.discounts.receiptPromoDiscount}:</span>
                  <span className="tabular-nums">
                    -{formatDZD(Number(sale.promo_discount_cents || 0), lang, currency)}
                  </span>
                </div>
              )}
              {sale && Number(sale.loyalty_discount_cents || 0) > 0 && (
                <>
                  <div className="flex justify-between">
                    <span>{t.loyalty.receiptSubtotal}:</span>
                    <span className="tabular-nums">
                      {formatDZD(Number(sale.subtotal_cents || sale.total_cents + Number(sale.loyalty_discount_cents || 0)), lang, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>{t.loyalty.receiptDiscount}:</span>
                    <span className="tabular-nums">
                      -{formatDZD(Number(sale.loyalty_discount_cents || 0), lang, currency)}
                    </span>
                  </div>
                </>
              )}
              <div className="flex justify-between text-sm font-bold">
                <span>{t.total}:</span>
                <span className="tabular-nums">
                  {formatDZD(sale ? sale.total_cents : returnInvoice?.total_cents, lang, currency)}
                </span>
              </div>
              {sale && (
                <>
                  <div className="flex justify-between">
                    <span>{t.receipt.paymentMethod}:</span>
                    <span>{t.receipt.cashOnly}</span>
                  </div>
                </>
              )}
              {sale && sale.customer_id && (
                <div className="mt-2 pt-2 border-t border-dashed border-slate-400 space-y-0.5 text-[11px]">
                  {Number(sale.loyalty_points_redeemed || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>{t.loyalty.receiptPointsRedeemed}:</span>
                      <span className="font-semibold tabular-nums" dir="ltr">
                        -{sale.loyalty_points_redeemed} {t.loyalty.points}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>{t.loyalty.receiptPointsEarned}:</span>
                    <span className="font-semibold tabular-nums" dir="ltr">
                      +{Number(sale.loyalty_points_earned || 0)} {t.loyalty.points}
                    </span>
                  </div>
                  {sale.loyalty_points_balance_after !== null && sale.loyalty_points_balance_after !== undefined && (
                    <div className="flex justify-between font-bold">
                      <span>{t.loyalty.receiptPointsBalance}:</span>
                      <span className="tabular-nums">
                        {sale.loyalty_points_balance_after} {t.loyalty.points}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {returnInvoice && Number(returnInvoice.loyalty_points_reversed || 0) > 0 && (
                <div className="mt-2 pt-2 border-t border-dashed border-slate-400 flex justify-between text-[11px] font-bold">
                  <span>{t.loyalty.receiptPointsReversed}:</span>
                  <span className="tabular-nums" dir="ltr">
                    -{returnInvoice.loyalty_points_reversed} {t.loyalty.points}
                  </span>
                </div>
              )}
            </div>

            <div className="mt-3 pt-2 border-t border-dashed border-slate-400 text-center text-[10px] text-slate-600">
              {footerText}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
