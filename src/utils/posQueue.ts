import type { Product } from '../types/omnipos';
import { calculateEffectiveLinePricing, type PosCartLine } from './posCart';

export interface HeldInvoice {
  id: string;
  ticketNumber: number;
  label: string;
  createdAt: string;
  items: PosCartLine[];
}

export function getHeldInvoicesStorageKey(userId?: number | null): string {
  return `omnipos:pos-held-invoices:${userId ?? 'guest'}`;
}

function cloneCartLines(items: PosCartLine[]): PosCartLine[] {
  return items.map((line) => ({
    ...line,
    product: {
      ...line.product,
      extra_barcodes: line.product.extra_barcodes ? [...line.product.extra_barcodes] : undefined,
    },
  }));
}

export function loadHeldInvoices(storageKey: string): HeldInvoice[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is HeldInvoice =>
        Boolean(entry) &&
        typeof entry.id === 'string' &&
        typeof entry.ticketNumber === 'number' &&
        typeof entry.createdAt === 'string' &&
        Array.isArray(entry.items) &&
        entry.items.length > 0
    );
  } catch {
    return [];
  }
}

export function saveHeldInvoices(storageKey: string, queue: HeldInvoice[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (queue.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(queue));
    }
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

export function summarizeHeldInvoice(invoice: HeldInvoice): {
  linesCount: number;
  unitsCount: number;
  totalCents: number;
} {
  let units = 0;
  let totalCents = 0;
  for (const line of invoice.items) {
    units += line.qty;
    totalCents += calculateEffectiveLinePricing(line.product, line.qty).lineTotalCents;
  }
  return {
    linesCount: invoice.items.length,
    unitsCount: Math.round(units * 1000) / 1000,
    totalCents,
  };
}

export function holdCartToQueue(
  queue: HeldInvoice[],
  cart: PosCartLine[],
  label = ''
): { queue: HeldInvoice[]; held: HeldInvoice } {
  const maxTicket = queue.reduce((max, inv) => Math.max(max, inv.ticketNumber), 0);
  const held: HeldInvoice = {
    id: `held-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ticketNumber: maxTicket + 1,
    label: label.trim(),
    createdAt: new Date().toISOString(),
    items: cloneCartLines(cart),
  };
  return {
    queue: [...queue, held],
    held,
  };
}

export function updateHeldInvoiceLabel(
  queue: HeldInvoice[],
  heldId: string,
  label: string
): HeldInvoice[] {
  return queue.map((inv) => (inv.id === heldId ? { ...inv, label } : inv));
}

export function removeHeldInvoice(queue: HeldInvoice[], heldId: string): HeldInvoice[] {
  return queue.filter((inv) => inv.id !== heldId);
}

export function resumeHeldInvoice(
  queue: HeldInvoice[],
  heldId: string,
  currentCart: PosCartLine[],
  latestProducts: Product[] = []
): {
  queue: HeldInvoice[];
  cart: PosCartLine[];
  resumed: HeldInvoice | null;
  autoHeld: HeldInvoice | null;
} {
  const target = queue.find((inv) => inv.id === heldId);
  if (!target) {
    return { queue, cart: currentCart, resumed: null, autoHeld: null };
  }

  let nextQueue = queue.filter((inv) => inv.id !== heldId);
  let autoHeld: HeldInvoice | null = null;
  if (currentCart.length > 0) {
    const parked = holdCartToQueue(nextQueue, currentCart);
    nextQueue = parked.queue;
    autoHeld = parked.held;
  }

  const productMap = new Map<number, Product>();
  for (const p of latestProducts) {
    productMap.set(p.id, p);
  }

  const restoredCart: PosCartLine[] = target.items.map((line) => {
    const latest = productMap.get(line.product.id);
    return {
      ...line,
      product: latest ? { ...latest } : { ...line.product },
    };
  });

  return {
    queue: nextQueue,
    cart: restoredCart,
    resumed: target,
    autoHeld,
  };
}
