export interface PosLayoutPrefs {
  catalogWidthPercent: number;
  keypadHeightPx: number;
}

export const DEFAULT_POS_LAYOUT: PosLayoutPrefs = {
  catalogWidthPercent: 54,
  keypadHeightPx: 106,
};

export const MIN_CATALOG_WIDTH_PERCENT = 34;
export const MAX_CATALOG_WIDTH_PERCENT = 64;
export const MIN_KEYPAD_HEIGHT_PX = 92;
export const MAX_KEYPAD_HEIGHT_PX = 200;

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampPosLayout(raw: Partial<PosLayoutPrefs> | null | undefined): PosLayoutPrefs {
  return {
    catalogWidthPercent: clampNumber(
      Number(raw?.catalogWidthPercent),
      MIN_CATALOG_WIDTH_PERCENT,
      MAX_CATALOG_WIDTH_PERCENT,
      DEFAULT_POS_LAYOUT.catalogWidthPercent
    ),
    keypadHeightPx: clampNumber(
      Number(raw?.keypadHeightPx),
      MIN_KEYPAD_HEIGHT_PX,
      MAX_KEYPAD_HEIGHT_PX,
      DEFAULT_POS_LAYOUT.keypadHeightPx
    ),
  };
}

export function computeCatalogWidthPercentFromPointer(
  containerRect: { left: number; right: number; width: number },
  clientX: number,
  isRtl: boolean
): number {
  if (!Number.isFinite(containerRect.width) || containerRect.width <= 0) {
    return DEFAULT_POS_LAYOUT.catalogWidthPercent;
  }
  const rawOffset = isRtl ? containerRect.right - clientX : clientX - containerRect.left;
  const pct = (rawOffset / containerRect.width) * 100;
  return clampNumber(
    pct,
    MIN_CATALOG_WIDTH_PERCENT,
    MAX_CATALOG_WIDTH_PERCENT,
    DEFAULT_POS_LAYOUT.catalogWidthPercent
  );
}

export function computeKeypadHeightFromPointer(
  keypadRect: { top: number },
  clientY: number
): number {
  const height = clientY - keypadRect.top;
  return clampNumber(
    height,
    MIN_KEYPAD_HEIGHT_PX,
    MAX_KEYPAD_HEIGHT_PX,
    DEFAULT_POS_LAYOUT.keypadHeightPx
  );
}

export function isDefaultPosLayout(layout: PosLayoutPrefs): boolean {
  return (
    layout.catalogWidthPercent === DEFAULT_POS_LAYOUT.catalogWidthPercent &&
    layout.keypadHeightPx === DEFAULT_POS_LAYOUT.keypadHeightPx
  );
}

export function getPosLayoutStorageKey(userId?: number | null): string {
  return `omnipos:pos-layout-prefs:${userId ?? 'guest'}`;
}

function resolveStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

export function loadPosLayoutPrefs(
  storageKey: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): PosLayoutPrefs {
  const targetStorage = resolveStorage(storage);
  if (!targetStorage) return { ...DEFAULT_POS_LAYOUT };
  try {
    const raw = targetStorage.getItem(storageKey);
    if (!raw) return { ...DEFAULT_POS_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<PosLayoutPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_POS_LAYOUT };
    return clampPosLayout(parsed);
  } catch {
    return { ...DEFAULT_POS_LAYOUT };
  }
}

export function savePosLayoutPrefs(
  storageKey: string,
  layout: PosLayoutPrefs,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): void {
  const targetStorage = resolveStorage(storage);
  if (!targetStorage) return;
  const clamped = clampPosLayout(layout);
  try {
    if (isDefaultPosLayout(clamped)) {
      targetStorage.removeItem(storageKey);
    } else {
      targetStorage.setItem(storageKey, JSON.stringify(clamped));
    }
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

const CATALOG_WIDTH_CLASSES: Record<number, string> = {
  34: 'lg:w-[34%]',
  35: 'lg:w-[35%]',
  36: 'lg:w-[36%]',
  37: 'lg:w-[37%]',
  38: 'lg:w-[38%]',
  39: 'lg:w-[39%]',
  40: 'lg:w-[40%]',
  41: 'lg:w-[41%]',
  42: 'lg:w-[42%]',
  43: 'lg:w-[43%]',
  44: 'lg:w-[44%]',
  45: 'lg:w-[45%]',
  46: 'lg:w-[46%]',
  47: 'lg:w-[47%]',
  48: 'lg:w-[48%]',
  49: 'lg:w-[49%]',
  50: 'lg:w-[50%]',
  51: 'lg:w-[51%]',
  52: 'lg:w-[52%]',
  53: 'lg:w-[53%]',
  54: 'lg:w-[54%]',
  55: 'lg:w-[55%]',
  56: 'lg:w-[56%]',
  57: 'lg:w-[57%]',
  58: 'lg:w-[58%]',
  59: 'lg:w-[59%]',
  60: 'lg:w-[60%]',
  61: 'lg:w-[61%]',
  62: 'lg:w-[62%]',
  63: 'lg:w-[63%]',
  64: 'lg:w-[64%]',
};

const KEYPAD_HEIGHT_STEPS = [92, 98, 106, 114, 122, 130, 138, 146, 154, 162, 170, 178, 186, 194, 200] as const;

const KEYPAD_HEIGHT_CLASSES: Record<number, string> = {
  92: 'lg:h-[92px]',
  98: 'lg:h-[98px]',
  106: 'lg:h-[106px]',
  114: 'lg:h-[114px]',
  122: 'lg:h-[122px]',
  130: 'lg:h-[130px]',
  138: 'lg:h-[138px]',
  146: 'lg:h-[146px]',
  154: 'lg:h-[154px]',
  162: 'lg:h-[162px]',
  170: 'lg:h-[170px]',
  178: 'lg:h-[178px]',
  186: 'lg:h-[186px]',
  194: 'lg:h-[194px]',
  200: 'lg:h-[200px]',
};

export function getCatalogWidthClass(percent: number): string {
  const clamped = clampNumber(
    percent,
    MIN_CATALOG_WIDTH_PERCENT,
    MAX_CATALOG_WIDTH_PERCENT,
    DEFAULT_POS_LAYOUT.catalogWidthPercent
  );
  return CATALOG_WIDTH_CLASSES[clamped] || CATALOG_WIDTH_CLASSES[DEFAULT_POS_LAYOUT.catalogWidthPercent];
}

export function snapKeypadHeightPx(heightPx: number): number {
  const clamped = clampNumber(
    heightPx,
    MIN_KEYPAD_HEIGHT_PX,
    MAX_KEYPAD_HEIGHT_PX,
    DEFAULT_POS_LAYOUT.keypadHeightPx
  );
  let best: number = KEYPAD_HEIGHT_STEPS[0];
  let bestDist = Math.abs(clamped - best);
  for (const step of KEYPAD_HEIGHT_STEPS) {
    const dist = Math.abs(clamped - step);
    if (dist < bestDist) {
      best = step;
      bestDist = dist;
    }
  }
  return best;
}

export function getKeypadHeightClass(heightPx: number): string {
  const snapped = snapKeypadHeightPx(heightPx);
  return KEYPAD_HEIGHT_CLASSES[snapped] || KEYPAD_HEIGHT_CLASSES[DEFAULT_POS_LAYOUT.keypadHeightPx];
}
