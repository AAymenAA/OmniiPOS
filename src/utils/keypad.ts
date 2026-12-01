export type KeypadAction = 'CLEAR' | 'BACKSPACE' | '.' | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '-';

export interface NumericFieldOptions {
  allowDecimal?: boolean;
  allowNegative?: boolean;
}

export function applyKeypadKey(
  current: string,
  key: string,
  options: NumericFieldOptions = {}
): string {
  const { allowDecimal = true, allowNegative = false } = options;

  if (key === 'CLEAR') {
    return '';
  }

  if (key === 'BACKSPACE') {
    return current.slice(0, -1);
  }

  if (key === '.' || key === ',') {
    if (!allowDecimal) return current;
    if (current === '' || current === undefined) return '0.';
    if (current === '-') return '-0.';
    if (current.includes('.')) return current;
    return `${current}.`;
  }

  if (key === '-') {
    if (!allowNegative) return current;
    if (current.startsWith('-')) return current.slice(1);
    return `-${current}`;
  }

  if (/^\d+$/.test(key)) {
    if (current === '' && key === '00') return '0';
    if (current === '0') return key === '00' ? '0' : key;
    if (current === '-0') return key === '00' ? '-0' : `-${key}`;
    return `${current}${key}`;
  }

  return current;
}

export function sanitizeTypedNumericValue(
  raw: string,
  options: NumericFieldOptions = {}
): string {
  const { allowDecimal = true, allowNegative = false } = options;
  if (raw === '') return '';

  const normalized = raw.replace(/,/g, '.').trim();
  if (allowNegative && normalized === '-') return '-';

  if (!allowDecimal) {
    const hasDot = normalized.includes('.');
    if (hasDot) {
      const parsed = Number.parseFloat(normalized);
      if (!Number.isNaN(parsed)) {
        const rounded = Math.round(parsed);
        return allowNegative ? String(rounded) : String(Math.max(0, rounded));
      }
    }
    return allowNegative
      ? normalized.replace(/[^\d-]/g, '').replace(/(?!^)-/g, '')
      : normalized.replace(/\D/g, '');
  }

  let result = '';
  let seenDot = false;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '-' && allowNegative && i === 0) {
      result += ch;
    } else if (ch === '.' && !seenDot) {
      seenDot = true;
      result += result === '' || result === '-' ? '0.' : '.';
    } else if (ch >= '0' && ch <= '9') {
      result += ch;
    }
  }
  return result;
}

export function applyBarcodeKeypadKey(current: string, key: string): string {
  if (key === 'CLEAR') {
    return '';
  }
  if (key === 'BACKSPACE') {
    return current.slice(0, -1);
  }
  if (/^\d+$/.test(key)) {
    return `${current}${key}`;
  }
  return current;
}

