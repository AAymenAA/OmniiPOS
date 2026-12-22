import React from 'react';

// Standard Code 128B patterns (bar/space alternating module widths, sum = 11 each; Stop = 13 modules)
const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

export interface BarcodeBarRect {
  x: number;
  width: number;
}

export function encodeCode128B(value: string): { bars: BarcodeBarRect[]; totalWidth: number } {
  const sanitized = String(value || '')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code <= 126;
    })
    .join('');

  if (!sanitized) {
    return { bars: [], totalWidth: 0 };
  }

  const values: number[] = [START_CODE_B];
  let checksum = START_CODE_B;

  for (let i = 0; i < sanitized.length; i += 1) {
    const code = sanitized.charCodeAt(i) - 32;
    values.push(code);
    checksum += code * (i + 1);
  }

  values.push(checksum % 103);
  values.push(STOP_CODE);

  const quietZone = 10;
  let x = quietZone;
  const bars: BarcodeBarRect[] = [];

  for (const val of values) {
    const pattern = CODE128_PATTERNS[val];
    if (!pattern) continue;
    for (let i = 0; i < pattern.length; i += 1) {
      const width = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x, width });
      }
      x += width;
    }
  }

  return { bars, totalWidth: x + quietZone };
}

export interface Code128BarcodeProps {
  value: string;
  height?: number;
  showText?: boolean;
  className?: string;
}

export const Code128Barcode: React.FC<Code128BarcodeProps> = ({
  value,
  height = 56,
  showText = true,
  className = '',
}) => {
  const { bars, totalWidth } = encodeCode128B(value);
  if (bars.length === 0 || totalWidth === 0) return null;

  return (
    <div className={`inline-flex flex-col items-center bg-white px-2 py-1.5 rounded ${className}`}>
      <svg
        viewBox={`0 0 ${totalWidth} ${height}`}
        className="w-full max-w-[260px] h-auto"
        role="img"
        aria-label={value}
        shapeRendering="crispEdges"
      >
        <rect x={0} y={0} width={totalWidth} height={height} fill="#ffffff" />
        {bars.map((bar, idx) => (
          <rect
            key={`${bar.x}-${idx}`}
            x={bar.x}
            y={0}
            width={bar.width}
            height={height}
            fill="#000000"
          />
        ))}
      </svg>
      {showText && (
        <span
          className="mt-1 font-mono text-[11px] font-semibold tracking-[0.2em] text-slate-900 select-all"
          dir="ltr"
        >
          {value}
        </span>
      )}
    </div>
  );
};
