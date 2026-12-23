import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calculator, Check, Delete, RotateCcw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { applyKeypadKey, sanitizeTypedNumericValue } from '../utils/keypad';

export interface NumericKeypadPadProps {
  onKeyPress: (key: string) => void;
  allowDecimal?: boolean;
  onDone?: () => void;
  onStepPlus?: () => void;
  onStepMinus?: () => void;
  onMultiply?: () => void;
  onDivide?: () => void;
  canStepQty?: boolean;
  clearLabel?: string;
  doneLabel?: string;
  decimalTitle?: string;
  compact?: boolean;
  layout?: 'grid3' | 'pos4' | 'posHorizontal';
  fillHeight?: boolean;
  modeSwitcher?: React.ReactNode;
}

export const NumericKeypadPad: React.FC<NumericKeypadPadProps> = ({
  onKeyPress,
  allowDecimal = true,
  onDone,
  onStepPlus,
  onStepMinus,
  onMultiply,
  onDivide,
  canStepQty = false,
  clearLabel = 'Clear',
  doneLabel,
  decimalTitle,
  compact = false,
  layout = 'grid3',
  fillHeight = false,
  modeSwitcher,
}) => {
  const btnHeight = compact ? 'h-10 text-sm' : 'h-11 text-base';

  const digitBtnClass = `${btnHeight} rounded-lg border border-slate-200 bg-white font-mono font-semibold text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-[0.98] transition-all tabular-nums flex items-center justify-center select-none`;

  if (layout === 'posHorizontal') {
    const rowBtnHeight = fillHeight ? 'h-10 lg:h-full lg:min-h-[34px]' : 'h-10';
    const hBtn = `${rowBtnHeight} rounded-lg border font-mono flex items-center justify-center select-none transition-all duration-100 cursor-pointer`;
    const hDigit = `${hBtn} border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-base font-bold text-[#102D55] dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-slate-700 hover:border-[#174A83]/50 dark:hover:border-sky-400/50 active:scale-[0.96] tabular-nums`;
    const hClear = `${hBtn} border-red-200 dark:border-red-500/40 bg-red-50 dark:bg-red-950/40 px-3 text-sm font-bold text-red-600 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 active:scale-[0.96]`;
    const hBackspace = `${hBtn} border-[#102D55] bg-[#102D55] px-3 text-white hover:bg-[#174A83] active:scale-[0.96]`;
    const hValide = `${hBtn} font-sans border-[#00875A] bg-[#00875A] px-3.5 text-xs font-bold tracking-wide text-white hover:bg-[#059669] active:scale-[0.96] whitespace-nowrap`;

    return (
      <div
        className={`@container select-none ${
          fillHeight ? 'space-y-1.5 lg:space-y-0 lg:h-full lg:grid lg:grid-rows-2 lg:gap-1.5' : 'space-y-1.5'
        }`}
      >
        <div
          dir="ltr"
          className={`grid grid-cols-5 @[380px]:grid-cols-10 gap-1.5 ${fillHeight ? 'lg:h-full' : ''}`}
        >
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((digit) => (
            <button
              key={digit}
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onKeyPress(digit)}
              className={hDigit}
            >
              {digit}
            </button>
          ))}
        </div>

        <div className={`flex flex-wrap @[430px]:flex-nowrap items-stretch gap-1.5 ${fillHeight ? 'lg:h-full' : ''}`}>
          {modeSwitcher && (
            <div className={`flex-1 min-w-[160px] ${fillHeight ? 'lg:h-full' : ''}`}>
              {modeSwitcher}
            </div>
          )}
          <div dir="ltr" className={`flex items-stretch gap-1.5 shrink-0 ms-auto ${fillHeight ? 'lg:h-full' : ''}`}>
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onKeyPress('00')}
              className={`${hDigit} px-2.5 text-sm`}
            >
              00
            </button>
            <button
              type="button"
              tabIndex={-1}
              disabled={!allowDecimal}
              title={!allowDecimal ? decimalTitle : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onKeyPress('.')}
              className={`${hBtn} px-3 text-base font-bold ${
                allowDecimal
                  ? 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-[#102D55] dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-slate-700 hover:border-[#174A83]/50 active:scale-[0.96]'
                  : 'border-slate-200 dark:border-slate-700/60 bg-slate-100 dark:bg-slate-900/50 text-slate-400 cursor-not-allowed opacity-60'
              }`}
            >
              .
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label={clearLabel}
              title={clearLabel}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onKeyPress('CLEAR')}
              className={hClear}
            >
              C
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Backspace"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onKeyPress('BACKSPACE')}
              className={hBackspace}
            >
              <Delete className="h-4 w-4 stroke-[2.5]" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              title={doneLabel || 'VALIDE'}
              aria-label={doneLabel || 'VALIDE'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onDone}
              className={hValide}
            >
              VALIDE
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (layout === 'pos4') {
    const posBtnSize = fillHeight ? 'min-h-[44px] h-full w-full' : 'h-12 w-full';
    const posBaseBtn = `${posBtnSize} rounded-xl border font-mono flex items-center justify-center select-none transition-all duration-100 shadow-2xs cursor-pointer`;
    const posDigitClass = `${posBaseBtn} border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-2xl xl:text-[26px] font-bold text-[#102D55] dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-slate-700 hover:border-[#174A83]/50 active:scale-[0.95] tabular-nums`;
    const posBackspaceClass = `${posBaseBtn} border-[#102D55] bg-[#102D55] text-white hover:bg-[#174A83] active:scale-[0.95]`;
    const posClearClass = `${posBaseBtn} border-red-200 dark:border-red-500/40 bg-red-50 dark:bg-red-950/40 text-2xl xl:text-[26px] font-bold text-red-600 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 active:scale-[0.95]`;
    const posValideClass = `${posBaseBtn} font-sans border-[#00875A] bg-[#00875A] text-xs xl:text-sm font-bold tracking-wide text-white hover:bg-[#059669] active:scale-[0.96] px-1`;

    return (
      <div
        dir="ltr"
        className={`grid grid-cols-3 gap-2 select-none ${
          fillHeight ? 'h-full grid-rows-5' : ''
        }`}
      >
        {/* Row 1: 7 8 9 */}
        {['7', '8', '9'].map((digit) => (
          <button
            key={digit}
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKeyPress(digit)}
            className={posDigitClass}
          >
            {digit}
          </button>
        ))}

        {/* Row 2: 4 5 6 */}
        {['4', '5', '6'].map((digit) => (
          <button
            key={digit}
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKeyPress(digit)}
            className={posDigitClass}
          >
            {digit}
          </button>
        ))}

        {/* Row 3: 1 2 3 */}
        {['1', '2', '3'].map((digit) => (
          <button
            key={digit}
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKeyPress(digit)}
            className={posDigitClass}
          >
            {digit}
          </button>
        ))}

        {/* Row 4: 0 00 . */}
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('0')}
          className={posDigitClass}
        >
          0
        </button>
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('00')}
          className={posDigitClass}
        >
          00
        </button>
        <button
          type="button"
          tabIndex={-1}
          disabled={!allowDecimal}
          title={!allowDecimal ? decimalTitle : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('.')}
          className={`${posBaseBtn} text-2xl font-extrabold ${
            allowDecimal
              ? 'border-[#D8E3F1] bg-white text-[#102D55] hover:bg-[#EAF2FC] hover:border-[#93B4DC] active:bg-[#D8E7FA] active:scale-[0.95] active:shadow-inner'
              : 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed opacity-60'
          }`}
        >
          .
        </button>

        {/* Row 5: C, Backspace (Delete), VALIDE */}
        <button
          type="button"
          tabIndex={-1}
          aria-label={clearLabel}
          title={clearLabel}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('CLEAR')}
          className={posClearClass}
        >
          C
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Backspace"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('BACKSPACE')}
          className={posBackspaceClass}
        >
          <Delete className="h-6 w-6 stroke-[2.5]" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          title={doneLabel || 'VALIDE'}
          aria-label={doneLabel || 'VALIDE'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onDone}
          className={posValideClass}
        >
          VALIDE
        </button>
      </div>
    );
  }

  return (
    <div dir="ltr" className="space-y-2 select-none">
      <div className="grid grid-cols-3 gap-1.5">
        {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((digit) => (
          <button
            key={digit}
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKeyPress(digit)}
            className={digitBtnClass}
          >
            {digit}
          </button>
        ))}

        <button
          type="button"
          tabIndex={-1}
          disabled={!allowDecimal}
          title={!allowDecimal ? decimalTitle : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('.')}
          className={`${btnHeight} rounded-lg border border-slate-200 font-mono font-bold flex items-center justify-center select-none transition-all ${
            allowDecimal
              ? 'bg-white text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-[0.98]'
              : 'bg-slate-100 text-slate-400 cursor-not-allowed opacity-55'
          }`}
        >
          .
        </button>

        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('0')}
          className={digitBtnClass}
        >
          0
        </button>

        <button
          type="button"
          tabIndex={-1}
          aria-label="Backspace"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('BACKSPACE')}
          className={`${btnHeight} rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98] transition-all flex items-center justify-center select-none`}
        >
          <Delete className="h-4 w-4" />
        </button>
      </div>

      <div className={`grid gap-1.5 ${onDone ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKeyPress('CLEAR')}
          className="h-10 text-xs rounded-lg border border-red-200 bg-red-50 font-semibold text-red-700 hover:bg-red-100 dark:hover:bg-red-900/50 active:scale-[0.98] transition-all inline-flex items-center justify-center gap-1.5 select-none"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>{clearLabel}</span>
        </button>

        {onDone && (
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onDone}
            className="h-10 text-xs rounded-lg bg-emerald-600 font-semibold text-white hover:bg-emerald-700 active:scale-[0.98] transition-all inline-flex items-center justify-center gap-1.5 select-none"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{doneLabel || 'OK'}</span>
          </button>
        )}
      </div>
    </div>
  );
};

export interface NumericKeypadInputProps {
  value: string;
  onChangeValue: (next: string) => void;
  allowDecimal?: boolean;
  allowNegative?: boolean;
  min?: string | number;
  max?: string | number;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  compact?: boolean;
  hideIcon?: boolean;
  title?: string;
  onEnter?: () => void;
}

export const NumericKeypadInput: React.FC<NumericKeypadInputProps> = ({
  value,
  onChangeValue,
  allowDecimal = false,
  allowNegative = false,
  min,
  max,
  required,
  disabled = false,
  autoFocus = false,
  placeholder,
  className = '',
  wrapperClassName = '',
  compact = false,
  hideIcon = false,
  title,
  onEnter,
}) => {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 248,
  });

  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popWidth = 248;
    const popHeight = 315;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let top = rect.bottom + 6;
    if (top + popHeight > vh - 8 && rect.top - popHeight - 6 >= 8) {
      top = rect.top - popHeight - 6;
    } else if (top + popHeight > vh - 8) {
      top = Math.max(8, vh - popHeight - 8);
    }

    let left = rect.left;
    if (left + popWidth > vw - 8) {
      left = vw - popWidth - 8;
    }
    if (left < 8) left = 8;

    setCoords({ top, left, width: popWidth });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const handleReposition = () => updatePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const handlePadPress = (key: string) => {
    const next = applyKeypadKey(value, key, { allowDecimal, allowNegative });
    onChangeValue(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false);
      return;
    }
    if (e.key === 'Enter') {
      setOpen(false);
      if (onEnter) {
        e.preventDefault();
        onEnter();
      }
      return;
    }
    if (!allowDecimal && (e.key === '.' || e.key === ',')) {
      e.preventDefault();
      return;
    }
    if (e.key === 'e' || e.key === 'E' || e.key === '+') {
      e.preventDefault();
    }
  };

  const showBtn = !compact && !hideIcon && !disabled;

  return (
    <div ref={wrapperRef} className={`relative ${wrapperClassName}`}>
      <input
        ref={inputRef}
        type="text"
        inputMode={allowDecimal ? 'decimal' : 'numeric'}
        min={min}
        max={max}
        required={required}
        disabled={disabled}
        autoFocus={autoFocus}
        placeholder={placeholder}
        title={title}
        value={value}
        onFocus={() => {
          if (!disabled) setOpen(true);
        }}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
          onChangeValue(sanitizeTypedNumericValue(e.target.value, { allowDecimal, allowNegative }));
        }}
        className={`${className} ${showBtn ? 'pe-9' : ''}`}
      />
      {showBtn && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t.keypad.title}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (disabled) return;
            inputRef.current?.focus();
            setOpen((prev) => !prev);
          }}
          className="absolute end-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
        >
          <Calculator className="h-3.5 w-3.5" />
        </button>
      )}

      {open &&
        !disabled &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ top: coords.top, left: coords.left, width: coords.width }}
            className="fixed z-[80] rounded-xl border border-slate-200 bg-white p-3 shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="text-[11px] font-semibold text-slate-600">{t.keypad.title}</span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-bold text-slate-900 tabular-nums max-w-[120px] truncate">
                  {value || '—'}
                </span>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOpen(false)}
                  className="rounded-md p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <NumericKeypadPad
              allowDecimal={allowDecimal}
              clearLabel={t.keypad.clear}
              doneLabel={t.keypad.done}
              decimalTitle={t.keypad.decimalDisabled}
              compact
              onKeyPress={handlePadPress}
              onDone={() => {
                setOpen(false);
                onEnter?.();
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
};
