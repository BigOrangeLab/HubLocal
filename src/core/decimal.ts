// SPDX-License-Identifier: GPL-3.0-or-later
//
// Exact decimals, for the filters that Jinjava computes with Java's
// BigDecimal: add, multiply, divide, sum and abs.

import { ExpressionAbort } from './errors.ts';
import { JDouble } from './runtime.ts';
import { javaDouble } from './java.ts';

/** `n` × 10^-`scale`, as BigDecimal holds a number. */
export interface Decimal { n: bigint; scale: number }

/** The most digits a result may have, so one template can't exhaust the process. */
const MAX_DIGITS = 10_000;

const pow10 = (e: number) => 10n ** BigInt(e);

/** new BigDecimal(String): no spaces, no grouping. undefined if the text isn't a number. */
export function parseDecimal(text: string): Decimal | undefined {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(text);
  if (!m || !(m[2] || m[3])) return undefined;
  const frac = m[3] ?? '';
  const scale = frac.length - Number(m[4] ?? 0);
  if (text.length > MAX_DIGITS || Math.abs(scale) > MAX_DIGITS) throw new ExpressionAbort(`"${text.slice(0, 40)}" has too many digits (the limit is ${MAX_DIGITS})`);
  return { n: BigInt((m[1] === '-' ? '-' : '') + (m[2] + frac)), scale };
}

/** new BigDecimal(double): the binary value written out in full, so 0.1 is 0.1000000000000000055511151231257827... */
export function exactDecimal(x: number): Decimal | undefined {
  if (!Number.isFinite(x)) return undefined;
  if (Number.isInteger(x)) return { n: BigInt(x), scale: 0 };
  let scale = 0;
  // Doubling a double is exact, and a double has at most 1074 binary places.
  while (!Number.isInteger(x)) { x *= 2; scale++; }
  return { n: BigInt(x) * 5n ** BigInt(scale), scale };
}

/** A number as BigDecimal reads its value: a BigDecimal result keeps its digits, a double is written out in full. */
export function numberDecimal(v: number | JDouble): Decimal | undefined {
  if (v instanceof JDouble && v.scale !== undefined) return parseDecimal(v.toString());
  return exactDecimal(Number(v));
}

const align = (a: Decimal, b: Decimal): [bigint, bigint, number] => {
  const scale = Math.max(a.scale, b.scale);
  return [a.n * pow10(scale - a.scale), b.n * pow10(scale - b.scale), scale];
};

export function addDecimal(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b);
  return { n: x + y, scale };
}

export function multiplyDecimal(a: Decimal, b: Decimal): Decimal {
  return { n: a.n * b.n, scale: a.scale + b.scale };
}

/** BigDecimal.divide(divisor, HALF_UP): the result has the dividend's scale. `b` must not be 0. */
export function divideDecimal(a: Decimal, b: Decimal): Decimal {
  let num = a.n;
  let den = b.n;
  if (b.scale >= 0) num *= pow10(b.scale); else den *= pow10(-b.scale);
  if ((num < 0n) !== (den < 0n)) { const m = num < 0n ? -num : num; const d = den < 0n ? -den : den; return { n: -((m * 2n + d) / (d * 2n)), scale: a.scale }; }
  if (num < 0n) { num = -num; den = -den; }
  return { n: (num * 2n + den) / (den * 2n), scale: a.scale };
}

/** BigDecimal.toString(): plain, or with an exponent when the scale is negative or the number is very small. */
function decimalText({ n, scale }: Decimal): string {
  const sign = n < 0n ? '-' : '';
  const digits = (n < 0n ? -n : n).toString();
  const adjusted = digits.length - 1 - scale;
  if (scale === 0) return sign + digits;
  if (scale > 0 && adjusted >= -6) {
    const all = digits.padStart(scale + 1, '0');
    return `${sign}${all.slice(0, all.length - scale)}.${all.slice(all.length - scale)}`;
  }
  return `${sign}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ''}${adjusted ? `E${adjusted > 0 ? '+' : ''}${adjusted}` : ''}`;
}

/** A decimal as a template value: a whole number, or one that prints exactly as the BigDecimal does. */
export function decimalValue(d: Decimal): number | JDouble {
  const text = decimalText(d);
  const value = Number(text);
  return d.scale === 0 && Number.isSafeInteger(value) ? value : new JDouble(value, Math.max(d.scale, 0), text);
}

/**
 * A number as a Java float (32 bits): '3.14159265358'|float prints 3.1415927,
 * and arithmetic sees the float's own value ('3.14'|float * 2 is 6.28000020980835).
 */
export function toFloat32(x: number): number | JDouble {
  const f = Math.fround(x);
  return Number.isFinite(f) ? new JDouble(f, undefined, javaDouble(shortest32(f))) : f;
}

/** The number with the fewest digits that still reads back as the same float, as Float.toString picks. */
function shortest32(f: number): number {
  for (let p = 1; p < 9; p++) {
    const s = Number(f.toPrecision(p));
    if (Math.fround(s) === f) return s;
  }
  return Number(f.toPrecision(9));
}
