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

const DATE_EXT = /^(\d{4})-(\d{2})-(\d{2})/;
const DATE_BASIC = /^(\d{4})(\d{2})(\d{2})/;
const TIME_EXT = /^(\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?/;
const TIME_BASIC = /^(\d{2})(?:(\d{2})(?:(\d{2})(?:[.,](\d+))?)?)?/;
const TZ = /^(?:Z|([+-])(\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?)$/;

/**
 * Python 3.12 datetime.fromisoformat for the forms FITS headers and forms use: YYYY-MM-DD or YYYYMMDD, then
 * optionally any single separator and HH[:MM[:SS[.f]]] (or HHMMSS), then optionally Z or an offset. Fractions beyond
 * microseconds are truncated. Returns the instant (naive times as if UTC) and whether an offset was given.
 */
export function fromIsoformat(s: string): { t: Instant; aware: boolean } {
  const bad = () => new Error(`Invalid isoformat string: '${s}'`);
  const ext = s.length >= 7 && s[4] === "-";
  const dm = (ext ? DATE_EXT : DATE_BASIC).exec(s);
  if (!dm) throw bad();
  let rest = s.slice(dm[0].length);
  const f: Fields = { year: +dm[1], month: +dm[2], day: +dm[3], hour: 0, minute: 0, second: 0, microsecond: 0 };
  let offset = 0;
  let aware = false;
  if (rest.length) {
    rest = rest.slice(1); // any single separator
    const tm = (rest.includes(":") || !/^\d{4,}/.test(rest) ? TIME_EXT : TIME_BASIC).exec(rest);
    if (!tm) throw bad();
    f.hour = +tm[1];
    f.minute = tm[2] ? +tm[2] : 0;
    f.second = tm[3] ? +tm[3] : 0;
    f.microsecond = tm[4] ? Number(tm[4].slice(0, 6).padEnd(6, "0")) : 0;
    rest = rest.slice(tm[0].length);
    if (rest.length) {
      const z = TZ.exec(rest);
      if (!z) throw bad();
      aware = true;
      if (z[1]) {
        const sign = z[1] === "-" ? -1 : 1;
        offset = sign * ((+z[2] * 60 + (z[3] ? +z[3] : 0)) * 60 + (z[4] ? +z[4] : 0)) * 1_000_000;
      }
    }
  }
  const dim = f.month >= 1 && f.month <= 12 ? new Date(Date.UTC(f.year, f.month, 0)).getUTCDate() : 0;
  if (f.year < 1 || !dim || f.day < 1 || f.day > dim) throw new Error("day is out of range for month");
  if (f.hour > 23 || f.minute > 59 || f.second > 59) throw new Error("hour must be in 0..23");
  return { t: fromFields(f) - offset, aware };
}
