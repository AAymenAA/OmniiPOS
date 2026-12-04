import type { Language } from '../types/omnipos';

export function formatDZD(cents: number | null | undefined, lang: Language = 'fr', currency = 'DZD'): string {
  const value = (Number(cents || 0) / 100);
  const formatted = new Intl.NumberFormat(lang === 'ar' ? 'ar-DZ' : 'fr-DZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  if (currency === 'DZD') {
    return lang === 'ar' ? `${formatted} د.ج` : `${formatted} DA`;
  }
  return `${formatted} ${currency}`;
}

export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  const value = Number((Number(cents) / 100).toFixed(2));
  return String(Object.is(value, -0) ? 0 : value);
}

export function inputToCents(val: string | number): number {
  const num = typeof val === 'number' ? val : Number.parseFloat(String(val).replace(',', '.'));
  if (Number.isNaN(num)) return 0;
  return Math.round(num * 100);
}

export function sanitizeIntegerInput(val: string, allowNegative = false): string {
  if (val === '') return '';
  const trimmed = val.trim();
  if (trimmed === '-' && allowNegative) return '-';
  const num = Number.parseFloat(trimmed.replace(',', '.'));
  if (!Number.isNaN(num) && (trimmed.includes('.') || trimmed.includes(','))) {
    const rounded = Math.round(num);
    return allowNegative ? String(rounded) : String(Math.max(0, rounded));
  }
  return allowNegative
    ? trimmed.replace(/[^\d-]/g, '').replace(/(?!^)-/g, '')
    : trimmed.replace(/\D/g, '');
}

export function blockDecimalKeyDown(e: { key: string; preventDefault: () => void }): void {
  if (e.key === '.' || e.key === ',' || e.key === 'e' || e.key === 'E') {
    e.preventDefault();
  }
}

export function formatQty(qty: number | null | undefined): string {
  const n = Number(qty || 0);
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '');
}

export function formatDateTime(ts: string | null | undefined, lang: Language = 'fr'): string {
  if (!ts) return '—';
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return ts;
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-DZ', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(d);
}

export function todayDateInput(): string {
  return new Date().toISOString().slice(0, 10);
}
