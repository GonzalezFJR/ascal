/**
 * Python's json.dumps output (indent, ensure_ascii, repr of floats), so that files written by the TS pipeline
 * (calibration.json, result.json) have the same bytes as the Python ones.
 *
 * JavaScript has one number type: values under the keys in `intKeys` are written as Python ints, every other number
 * as a Python float (`4.0`, `1e-05`, `NaN`, `Infinity`).
 */
import { pyRepr } from "./numeric/pymath.ts";

export const MODEL_INT_KEYS: ReadonlySet<string> = new Set(["width", "height", "fit_nfev", "fit_status", "n_pairs"]);

export interface PyJsonOptions {
  indent?: number | null;
  intKeys?: ReadonlySet<string>;
  /** keys whose list elements are ints */
  intListKeys?: ReadonlySet<string>;
  separators?: [string, string];
}

function pyString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (c < 0x20 || c > 0x7e) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

function pyFloatJson(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (x === Number.POSITIVE_INFINITY) return "Infinity";
  if (x === Number.NEGATIVE_INFINITY) return "-Infinity";
  return pyRepr(x);
}

export function pyJsonDumps(value: unknown, opts: PyJsonOptions = {}): string {
  const indent = opts.indent ?? null;
  const intKeys = opts.intKeys ?? MODEL_INT_KEYS;
  const intListKeys = opts.intListKeys ?? new Set<string>();
  const [itemSep, keySep] = opts.separators ?? (indent === null ? [", ", ": "] : [",", ": "]);

  const enc = (v: unknown, level: number, asInt: boolean): string => {
    if (v === null || v === undefined) return "null";
    if (v === true) return "true";
    if (v === false) return "false";
    if (typeof v === "number") return asInt && Number.isFinite(v) ? String(Math.trunc(v)) : pyFloatJson(v);
    if (typeof v === "string") return pyString(v);
    const nl = indent === null ? "" : `\n${" ".repeat(indent * (level + 1))}`;
    const close = indent === null ? "" : `\n${" ".repeat(indent * level)}`;
    if (Array.isArray(v) || ArrayBuffer.isView(v)) {
      const arr = Array.from(v as ArrayLike<unknown>);
      if (!arr.length) return "[]";
      return `[${nl}${arr.map((x) => enc(x, level + 1, asInt)).join(itemSep + nl)}${close}]`;
    }
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    if (!entries.length) return "{}";
    const parts = entries.map(
      ([k, x]) => pyString(k) + keySep + enc(x, level + 1, intKeys.has(k) || intListKeys.has(k)),
    );
    return `{${nl}${parts.join(itemSep + nl)}${close}}`;
  };
  return enc(value, 0, false);
}
