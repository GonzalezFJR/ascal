/** Small comparison helpers of the parity stages. */
export function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (Number.isNaN(x) || Number.isNaN(y)) {
      if (Number.isNaN(x) !== Number.isNaN(y)) return Number.POSITIVE_INFINITY;
      continue;
    }
    m = Math.max(m, Math.abs(x - y));
  }
  return m;
}

export function maxAngDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i]) || Number.isNaN(b[i])) {
      if (Number.isNaN(a[i]) !== Number.isNaN(b[i])) return Number.POSITIVE_INFINITY;
      continue;
    }
    m = Math.max(m, Math.abs(((a[i] - b[i] + 540) % 360) - 180));
  }
  return m;
}

export function sameInts(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const fmt = (v: number) => (v === 0 ? "0" : v.toExponential(1));

/** Bit-identity of a float32 result with a dumped array (inline list or cache descriptor), NaN equal to NaN. */
export function sameF32(
  a: Float32Array,
  ref: unknown,
  sha: (v: ArrayBufferView) => string,
  inline: (v: unknown) => Float64Array,
): { ok: boolean; diff: number } {
  if (ref && typeof ref === "object" && "__array__" in (ref as object)) {
    const r = ref as { sha256: string; cache: string };
    if (sha(a) === r.sha256) return { ok: true, diff: 0 };
    return { ok: false, diff: maxAbsDiff(a, inline(ref)) };
  }
  const e = Float32Array.from(inline(ref));
  let ok = e.length === a.length;
  for (let i = 0; ok && i < a.length; i++) if (!Object.is(a[i], e[i])) ok = false;
  return { ok, diff: ok ? 0 : maxAbsDiff(a, e) };
}
