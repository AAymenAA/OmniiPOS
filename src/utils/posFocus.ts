export type PosKeypadTarget = { type: 'barcode' } | { type: 'qty'; key: string };

export function shouldAcceptGlobalScannerKey(
  targetTag: string | undefined,
  keypadTarget: PosKeypadTarget
): boolean {
  if (keypadTarget.type === 'qty') {
    return false;
  }
  const normalizedTag = (targetTag || '').toUpperCase();
  if (normalizedTag === 'INPUT' || normalizedTag === 'TEXTAREA' || normalizedTag === 'SELECT') {
    return false;
  }
  return true;
}

export function shouldRefocusBarcodeAfterLookupError(
  keypadTarget: PosKeypadTarget,
  activeTag: string | undefined,
  isSearchFocused: boolean
): boolean {
  if (keypadTarget.type !== 'barcode') {
    return false;
  }
  if (isSearchFocused) {
    return true;
  }
  const normalizedTag = (activeTag || '').toUpperCase();
  return normalizedTag !== 'INPUT' && normalizedTag !== 'TEXTAREA' && normalizedTag !== 'SELECT';
}

export function resolveKeypadBaseValue(
  currentValue: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
  isInputFocused: boolean
): string {
  if (
    isInputFocused &&
    currentValue.length > 0 &&
    selectionStart === 0 &&
    typeof selectionEnd === 'number' &&
    selectionEnd === currentValue.length
  ) {
    return '';
  }
  return currentValue;
}
