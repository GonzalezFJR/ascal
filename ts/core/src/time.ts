/**
 * Instants as integer microseconds since 1970-01-01T00:00:00 UTC: the resolution of Python's datetime, which the
 * reference uses (a JS Date has only milliseconds). Naive datetimes of the Python code are UTC.
 */
import { rint } from "./numeric/pymath.ts";

export type Instant = number;

export interface Fields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  microsecond: number;
}

export function fromFields(f: Fields): Instant {
  return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second) * 1000 + f.microsecond;
}

export function fields(t: Instant): Fields {
  const us = ((t % 1000) + 1000) % 1000;
  const ms = (t - us) / 1000;
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    microsecond: d.getUTCMilliseconds() * 1000 + us,
  };
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** Parse an ISO 8601 date-time (as Python's datetime.fromisoformat). Without an offset the time is taken as UTC. */
export function parseIso(s: string): Instant {
  const m = ISO.exec(s.trim());
  if (!m) throw new Error(`not an ISO date-time: ${s}`);
  const us = m[7] ? Number(m[7].padEnd(6, "0")) : 0;
  let t = fromFields({
    year: +m[1],
    month: +m[2],
    day: +m[3],
    hour: +m[4],
    minute: +m[5],
    second: m[6] ? +m[6] : 0,
    microsecond: us,
  });
  if (m[8] && m[8] !== "Z") {
    const sign = m[8][0] === "-" ? -1 : 1;
    const hh = Number(m[8].slice(1, 3));
    const mm = Number(m[8].slice(-2));
    t -= sign * (hh * 60 + mm) * 60_000_000;
  }
  return t;
}

/** Python's naive datetime.isoformat(): microseconds only when non-zero. */
export function isoformat(t: Instant): string {
  const f = fields(t);
  const p = (v: number, n = 2) => String(v).padStart(n, "0");
  const base = `${p(f.year, 4)}-${p(f.month)}-${p(f.day)}T${p(f.hour)}:${p(f.minute)}:${p(f.second)}`;
  return f.microsecond ? `${base}.${p(f.microsecond, 6)}` : base;
}

/** t + timedelta(seconds=s): Python rounds the seconds to microseconds, half to even. */
export function addSeconds(t: Instant, s: number): Instant {
  return t + rint(s * 1e6);
}
