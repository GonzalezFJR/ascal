/**
 * Reading the reference dumps written by make_golden.py (gzipped JSON, PLAN.md §4.1).
 *
 * Conventions of the dumps: non-finite floats are the strings "nan", "inf", "-inf"; arrays above 50 000 elements
 * are descriptors {__array__, shape, dtype, sha256, cache} whose bytes are in the content-addressed cache.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

export const PARITY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const GOLDEN_DIRS = [join(PARITY_DIR, "golden"), join(PARITY_DIR, "golden-local")];
export const CACHE_DIR = process.env.ASCAL_PARITY_CACHE ?? join(PARITY_DIR, "cache");

export interface ArrayRef {
  __array__: true;
  shape: number[];
  dtype: string;
  sha256: string;
  cache: string;
  stats?: { min: number; max: number; mean: number; median: number; n_nonfinite: number };
  count_true?: number;
}

export interface Event {
  seq: number;
  fn: string;
  parent: number | null;
  args?: any;
  out?: any;
  raised?: { type: string; message: string };
  call_s?: number;
}

export interface Frame {
  id: string;
  dir: string;
  local: boolean;
}

export function frames(): Frame[] {
  const out: Frame[] = [];
  for (const root of GOLDEN_DIRS) {
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root).sort()) {
      const dir = join(root, id);
      if (statSync(dir).isDirectory()) out.push({ id, dir, local: root.endsWith("-local") });
    }
  }
  return out;
}

const dumpCache = new Map<string, unknown>();

export function dump<T = any>(frame: Frame, name: string): T {
  const p = join(frame.dir, `${name}.json.gz`);
  if (!dumpCache.has(p)) dumpCache.set(p, JSON.parse(gunzipSync(readFileSync(p)).toString("utf8")));
  return dumpCache.get(p) as T;
}

export function events(frame: Frame, name: string, fn?: string): Event[] {
  const all = dump<Event[]>(frame, name);
  return fn ? all.filter((e) => e.fn === fn) : all;
}

/** "nan" / "inf" / "-inf" strings of the dumps -> numbers. */
export function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (v === "nan") return Number.NaN;
  if (v === "inf") return Number.POSITIVE_INFINITY;
  if (v === "-inf") return Number.NEGATIVE_INFINITY;
  if (v === null) return Number.NaN;
  throw new Error(`not a number: ${JSON.stringify(v)}`);
}

export function isRef(v: unknown): v is ArrayRef {
  return typeof v === "object" && v !== null && (v as ArrayRef).__array__ === true;
}

export function cacheAvailable(ref: ArrayRef): boolean {
  return existsSync(join(CACHE_DIR, ref.cache));
}

const CTORS = {
  float32: Float32Array,
  float64: Float64Array,
  int16: Int16Array,
  int32: Int32Array,
  int64: BigInt64Array,
  uint8: Uint8Array,
  bool: Uint8Array,
} as const;

/** Bytes of a cached array as a typed array (bool -> Uint8Array of 0/1). */
export function cached(ref: ArrayRef): Float32Array | Float64Array | Int16Array | Int32Array | Uint8Array {
  const buf = readFileSync(join(CACHE_DIR, ref.cache));
  const dtype = ref.cache.slice(ref.cache.lastIndexOf(".") + 1) as keyof typeof CTORS;
  const C = CTORS[dtype];
  if (!C || C === BigInt64Array) throw new Error(`unsupported cached dtype ${dtype}`);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new (C as any)(ab);
}

/** A dumped array (inline list, possibly nested, or cache descriptor) as a flat Float64Array. */
export function f64(v: unknown): Float64Array {
  if (isRef(v)) return Float64Array.from(cached(v) as ArrayLike<number>);
  const flat = (v as unknown[]).flat(Number.POSITIVE_INFINITY) as unknown[];
  return Float64Array.from(flat, num);
}

export function bools(v: unknown): boolean[] {
  if (isRef(v)) return Array.from(cached(v), (x) => x !== 0);
  return (v as unknown[]).flat(Number.POSITIVE_INFINITY).map((x) => Boolean(x));
}

export function sha256(a: ArrayBufferView): string {
  return createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");
}
