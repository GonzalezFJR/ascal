/**
 * Python and numpy behaviours that leak into the results (PLAN.md §5.5), reproduced exactly.
 *
 * - `pymod`: Python's and numpy's float `%` (sign of the divisor; fmod plus correction).
 * - `rint`: round half to even (np.rint, Python 3 `round(x)`).
 * - `pyRound(x, nd)`: Python's `round(x, nd)` (correctly rounded decimal, ties to even on the exact binary value).
 * - `arange`, `linspace`: numpy's element formulas, including the length rule of arange.
 * - `median`, `percentile`: numpy's sort-based definitions (linear interpolation, numpy's lerp).
 * - `pyRepr`: Python's `repr(float)`, for files that must be byte-identical (calibration.json, pairs.csv).
 */

export const D2R = Math.PI / 180.0; // numpy deg2rad and math.radians multiply by this constant
export const R2D = 180.0 / Math.PI;

/** Python/numpy float modulo: the result has the sign of `b`. */
export function pymod(a: number, b: number): number {
  let m = a % b; // IEEE fmod, like C
  if (m !== 0) {
    if (b < 0 !== m < 0) m += b;
  } else {
    m = b < 0 ? -0 : 0;
  }
  return m;
}

/** Round half to even (np.rint, Python round(x) for floats). */
export function rint(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.floor(x);
  const d = x - f;
  const r = d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r; // the sign of zero is kept, as C rint
}

/** Python's round(x, nd) for a float, nd >= 0: exact decimal rounding of the binary value, ties to even. */
export function pyRound(x: number, nd: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  if (Math.abs(x) >= 1e21) return x;
  const neg = x < 0;
  const s = Math.abs(x).toFixed(100); // exact decimal expansion (a double has at most ~1074 fraction digits, but a
  // tie at digit nd needs the expansion to stop at nd + 1, well within 100 digits)
  const dot = s.indexOf(".");
  const intPart = s.slice(0, dot);
  const frac = s.slice(dot + 1);
  const keep = intPart + frac.slice(0, nd);
  const rest = frac.slice(nd);
  let up: boolean;
  if (rest[0] > "5") up = true;
  else if (rest[0] < "5") up = false;
  else if (/[1-9]/.test(rest.slice(1))) up = true;
  else up = Number(keep[keep.length - 1]) % 2 === 1; // exact tie: to even
  let digits = keep;
  if (up) {
    const arr = digits.split("");
    let i = arr.length - 1;
    while (i >= 0) {
      if (arr[i] === "9") {
        arr[i] = "0";
        i--;
      } else {
        arr[i] = String(Number(arr[i]) + 1);
        break;
      }
    }
    digits = (i < 0 ? "1" : "") + arr.join("");
  }
  const ip = digits.slice(0, digits.length - nd) || "0";
  const fp = digits.slice(digits.length - nd);
  const v = Number(nd > 0 ? `${ip}.${fp}` : ip);
  return neg ? -v : v;
}

export function clip(x: number, lo: number, hi: number): number {
  // np.clip(x, lo, hi) = minimum(maximum(x, lo), hi); NaN propagates
  if (Number.isNaN(x)) return x;
  return x < lo ? lo : Math.min(x, hi);
}

/** numpy.arange(start, stop, step) for floats: n = ceil((stop - start) / step), x_i = start + i * delta, where
 * delta = (start + step) - start (numpy fills the first two values and extrapolates from their difference). */
export function arange(start: number, stop: number, step: number): Float64Array {
  const n = Math.max(0, Math.ceil((stop - start) / step));
  const out = new Float64Array(n);
  if (n === 0) return out;
  out[0] = start;
  if (n === 1) return out;
  const second = start + step;
  out[1] = second;
  const delta = second - start;
  for (let i = 2; i < n; i++) out[i] = start + i * delta;
  return out;
}

/** numpy.linspace(start, stop, num) with endpoint: x_i = i * step + start, last value = stop. */
export function linspace(start: number, stop: number, num: number): Float64Array {
  const out = new Float64Array(num);
  const div = num - 1;
  const delta = stop - start;
  const step = div > 0 ? delta / div : Number.NaN;
  if (div > 0 && step === 0) {
    for (let i = 0; i < num; i++) out[i] = (i / div) * delta + start;
  } else {
    for (let i = 0; i < num; i++) out[i] = div > 0 ? i * step + start : start;
  }
  if (num > 1) out[num - 1] = stop;
  return out;
}

function sortedCopy(a: ArrayLike<number>): Float64Array {
  const s = Float64Array.from(a);
  s.sort(); // numeric; NaN last, like numpy
  return s;
}

/** np.median of a float64 sample (NaN anywhere -> NaN, as numpy). */
export function median(a: ArrayLike<number>): number {
  const n = a.length;
  if (n === 0) return Number.NaN;
  const s = sortedCopy(a);
  if (Number.isNaN(s[n - 1])) return Number.NaN;
  const h = n >> 1;
  return n % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/** np.median of float32 data: numpy averages the two middle values in float32. */
export function medianF32(a: ArrayLike<number>): number {
  const n = a.length;
  if (n === 0) return Number.NaN;
  const s = sortedCopy(a);
  if (Number.isNaN(s[n - 1])) return Number.NaN;
  const h = n >> 1;
  return n % 2 ? s[h] : Math.fround(Math.fround(s[h - 1] + s[h]) / 2);
}

/** numpy's _lerp(a, b, t). */
function lerp(a: number, b: number, t: number): number {
  const d = b - a;
  return t >= 0.5 ? b - d * (1 - t) : a + d * t;
}

/** np.percentile(a, q) with the default "linear" method, on a sorted copy (NaN anywhere -> NaN). */
export function percentileSorted(s: ArrayLike<number>, q: number): number {
  const n = s.length;
  if (n === 0) return Number.NaN;
  if (Number.isNaN(s[n - 1])) return Number.NaN;
  const quantile = q / 100;
  const virtual = (n - 1) * quantile; // numpy's get_virtual_index for "linear"
  let prev = Math.floor(virtual);
  const gamma = virtual - prev;
  let next = prev + 1;
  if (prev < 0) prev = 0;
  if (prev > n - 1) prev = n - 1;
  if (next < 0) next = 0;
  if (next > n - 1) next = n - 1;
  return lerp(s[prev], s[next], gamma);
}

export function percentile(a: ArrayLike<number>, q: number): number {
  return percentileSorted(sortedCopy(a), q);
}

/** Python repr(float): shortest round-trip digits, exponent when exp < -4 or exp >= 16, ".0" on integral values. */
export function pyRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Number.POSITIVE_INFINITY) return "inf";
  if (x === Number.NEGATIVE_INFINITY) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const sign = x < 0 ? "-" : "";
  const e = Math.abs(x).toExponential(); // shortest digits, "d.ddde±x"
  const [mant, expStr] = e.split("e");
  const exp = Number(expStr);
  const digits = mant.replace(".", "");
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    const ee = Math.abs(exp) < 10 ? `0${Math.abs(exp)}` : String(Math.abs(exp));
    return `${sign}${m}e${exp < 0 ? "-" : "+"}${ee}`;
  }
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  if (digits.length <= exp + 1) return `${sign}${digits}${"0".repeat(exp + 1 - digits.length)}.0`;
  return `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
}

/** Stable argsort by decreasing value (ties keep index order). */
export function argsortDesc(a: ArrayLike<number>): Int32Array {
  const idx = Int32Array.from({ length: a.length }, (_, i) => i);
  const arr = Array.from(idx);
  arr.sort((i, j) => {
    const d = a[j] - a[i];
    return d !== 0 ? d : i - j;
  });
  return Int32Array.from(arr);
}

/**
 * Python's format(x, f".{d}f"): correctly rounded with ties to even on the exact binary value (JS toFixed rounds
 * exact ties up). nan/inf as Python prints them.
 */
export function pyFixed(x: number, d: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (Object.is(x, -0)) return `-${(0).toFixed(d)}`;
  const s = x.toFixed(d);
  // exact decimal expansion (toFixed with 100 digits is exact for |x| >= 2^-47)
  const ax = Math.abs(x);
  if (ax < 2 ** -47 || ax >= 1e21) return s;
  const full = ax.toFixed(100);
  const dot = full.indexOf(".");
  const rest = full.slice(dot + 1 + d);
  if (rest[0] !== "5" || /[1-9]/.test(rest.slice(1))) return s;
  // exact tie: round half to even
  const trunc = full.slice(0, dot + 1 + d).replace(/\.$/, "");
  const lastDigit = Number(trunc[trunc.length - 1] === "." ? trunc[trunc.length - 2] : trunc[trunc.length - 1]);
  const down = (x < 0 ? "-" : "") + trunc;
  return lastDigit % 2 === 0 ? down : s;
}
