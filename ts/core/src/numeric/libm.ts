/**
 * Bit-exact ports of the libm functions numpy calls on the reference machine, and an exact float64 fused
 * multiply-add.
 *
 * numpy 2.5 on x86-64 without AVX-512 evaluates np.exp on float64 with the C library's exp. On glibc 2.28+ that is
 * the ARM optimized-routines algorithm (sysdeps/ieee754/dbl-64/e_exp.c), and on CPUs with FMA and AVX2 the IFUNC
 * selects the copy compiled with -mfma -mavx2 (__exp_fma), whose contractions were read from the disassembly of
 * glibc 2.39's libm.so.6. The table and constants below were extracted from that library (they are the same
 * __exp_data as musl's). V8's Math.exp (fdlibm) differs from it in about a quarter of the kernel values.
 */

const buf = new ArrayBuffer(8);
const F64 = new Float64Array(buf);
const U32 = new Uint32Array(buf); // little-endian: U32[0] low word, U32[1] high word

function fromWords(hi: number, lo: number): number {
  U32[0] = lo;
  U32[1] = hi;
  return F64[0];
}

// ---------------------------------------------------------------------------------------------------------------
// fma

const SPLIT = 134217729; // 2^27 + 1

/** The neighbouring double of finite non-zero x in the direction of `up` (positive) or down. */
function nextToward(x: number, up: boolean): number {
  F64[0] = x;
  let lo = U32[0];
  let hi = U32[1];
  // moving away from zero increments the magnitude bits
  if (up === x > 0) {
    lo = (lo + 1) >>> 0;
    if (lo === 0) hi = (hi + 1) >>> 0;
  } else {
    if (lo === 0) hi = (hi - 1) >>> 0;
    lo = (lo - 1) >>> 0;
  }
  return fromWords(hi, lo);
}

/** value = m * 2^e with m a signed BigInt (finite x). */
function decompose(x: number): [bigint, number] {
  F64[0] = x;
  const hi = U32[1];
  const lo = U32[0];
  const ex = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let e: number;
  if (ex === 0) e = -1074;
  else {
    m |= 1n << 52n;
    e = ex - 1075;
  }
  return [hi >>> 31 ? -m : m, e];
}

/** Round m * 2^e (m != 0) to the nearest double, ties to even, with subnormals and overflow. */
function roundScaled(m: bigint, e: number): number {
  const neg = m < 0n;
  let a = neg ? -m : m;
  const bits = a.toString(2).length;
  // keep 53 significant bits, or fewer when the result is subnormal (lowest bit weight 2^-1074)
  let shift = Math.max(bits - 53, -1074 - e);
  if (shift > 0) {
    const s = BigInt(shift);
    const rem = a & ((1n << s) - 1n);
    a >>= s;
    const half = 1n << (s - 1n);
    if (rem > half || (rem === half && (a & 1n) === 1n)) a += 1n;
  } else shift = 0;
  // a < 2^54 and the scale is a power of two: the products below are exact unless they overflow
  let v = Number(a);
  let k = e + shift;
  while (k > 0) {
    const step = Math.min(k, 1000);
    v *= 2 ** step;
    k -= step;
  }
  while (k < 0) {
    const step = Math.max(k, -1000);
    v *= 2 ** step;
    k -= step;
  }
  return neg ? -v : v;
}

export function fmaExact(a: number, b: number, c: number): number {
  const [ma, ea] = decompose(a);
  const [mb, eb] = decompose(b);
  const [mc, ec] = decompose(c);
  const mp = ma * mb;
  const ep = ea + eb;
  const e0 = Math.min(ep, ec);
  const s = (mp << BigInt(ep - e0)) + (mc << BigInt(ec - e0));
  if (s === 0n) return a * b + c; // exact zero: IEEE sign rules
  return roundScaled(s, e0);
}

/**
 * fma(a, b, c): a * b + c with one rounding (round to nearest, ties to even), as the FMA3 instructions compute it.
 * Error-free transformations in the common case, BigInt arithmetic near overflow or underflow.
 */
export function fma(a: number, b: number, c: number): number {
  const ph = a * b;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return ph + c;
  // a * b is finite (exact, before rounding): an infinite or NaN c decides
  if (!Number.isFinite(c)) return c;
  if (a === 0 || b === 0) return ph + c;
  // the exact product is not zero: the result is its rounding, sign kept even when it underflows to zero
  if (c === 0) return ph;
  if (!Number.isFinite(ph)) return fmaExact(a, b, c);
  const aa = Math.abs(a);
  const ab = Math.abs(b);
  const ap = Math.abs(ph);
  if (aa > 1e290 || ab > 1e290 || ap < 1e-280 || ap > 1e300 || Math.abs(c) > 1e300) return fmaExact(a, b, c);
  // a * b = ph + pl exactly (Dekker)
  let t = SPLIT * a;
  const ahi = t - (t - a);
  const alo = a - ahi;
  t = SPLIT * b;
  const bhi = t - (t - b);
  const blo = b - bhi;
  const pl = ahi * bhi - ph + ahi * blo + alo * bhi + alo * blo;
  // ph + c = sh + sl; sl + pl = th + tl; sh + th = rh + rl; rl + tl = w + e  (all exact: TwoSum)
  const sh = ph + c;
  let bb = sh - ph;
  const sl = ph - (sh - bb) + (c - bb);
  const th = sl + pl;
  bb = th - sl;
  const tl = sl - (th - bb) + (pl - bb);
  const rh = sh + th;
  bb = rh - sh;
  const rl = sh - (rh - bb) + (th - bb);
  const w = rl + tl;
  bb = w - rl;
  const e = rl - (w - bb) + (tl - bb);
  // a * b + c = rh + w + e exactly, |e| <= ulp(w) / 2
  const res = rh + w;
  if (e === 0) return res;
  bb = res - rh;
  const err2 = rh - (res - bb) + (w - bb); // rh + w = res + err2
  if (err2 === 0 || res === 0) return res;
  // only an exact tie in rh + w can round differently: e then decides the side
  const nb = nextToward(res, err2 > 0);
  if (2 * Math.abs(err2) !== Math.abs(nb - res)) return res;
  return e > 0 === err2 > 0 ? nb : res;
}

// ---------------------------------------------------------------------------------------------------------------
// exp

const INV_LN2_N = fromWords(0x40671547, 0x652b82fe); // 0x1.71547652b82fep0 * 128
const SHIFT = fromWords(0x43380000, 0); // 0x1.8p52
const NEG_LN2_HI_N = fromWords(0xbf762e42, 0xfefa0000);
const NEG_LN2_LO_N = fromWords(0xbd0cf79a, 0xbc9e3b3a);
const C2 = fromWords(0x3fdfffff, 0xfffffdbd);
const C3 = fromWords(0x3fc55555, 0x5555543c);
const C4 = fromWords(0x3fa55555, 0xcf172b91);
const C5 = fromWords(0x3f811111, 0x67a4d017);

// __exp_data.tab: 128 pairs (tail as a double, 2^(i/128) bits minus i << 45)
const TAB = [
  "0000000000000000",
  "3ff0000000000000",
  "3c9b3b4f1a88bf6e",
  "3feff63da9fb3335",
  "bc7160139cd8dc5d",
  "3fefec9a3e778061",
  "bc905e7a108766d1",
  "3fefe315e86e7f85",
  "3c8cd2523567f613",
  "3fefd9b0d3158574",
  "bc8bce8023f98efa",
  "3fefd06b29ddf6de",
  "3c60f74e61e6c861",
  "3fefc74518759bc8",
  "3c90a3e45b33d399",
  "3fefbe3ecac6f383",
  "3c979aa65d837b6d",
  "3fefb5586cf9890f",
  "3c8eb51a92fdeffc",
  "3fefac922b7247f7",
  "3c3ebe3d702f9cd1",
  "3fefa3ec32d3d1a2",
  "bc6a033489906e0b",
  "3fef9b66affed31b",
  "bc9556522a2fbd0e",
  "3fef9301d0125b51",
  "bc5080ef8c4eea55",
  "3fef8abdc06c31cc",
  "bc91c923b9d5f416",
  "3fef829aaea92de0",
  "3c80d3e3e95c55af",
  "3fef7a98c8a58e51",
  "bc801b15eaa59348",
  "3fef72b83c7d517b",
  "bc8f1ff055de323d",
  "3fef6af9388c8dea",
  "3c8b898c3f1353bf",
  "3fef635beb6fcb75",
  "bc96d99c7611eb26",
  "3fef5be084045cd4",
  "3c9aecf73e3a2f60",
  "3fef54873168b9aa",
  "bc8fe782cb86389d",
  "3fef4d5022fcd91d",
  "3c8a6f4144a6c38d",
  "3fef463b88628cd6",
  "3c807a05b0e4047d",
  "3fef3f49917ddc96",
  "3c968efde3a8a894",
  "3fef387a6e756238",
  "3c875e18f274487d",
  "3fef31ce4fb2a63f",
  "3c80472b981fe7f2",
  "3fef2b4565e27cdd",
  "bc96b87b3f71085e",
  "3fef24dfe1f56381",
  "3c82f7e16d09ab31",
  "3fef1e9df51fdee1",
  "bc3d219b1a6fbffa",
  "3fef187fd0dad990",
  "3c8b3782720c0ab4",
  "3fef1285a6e4030b",
  "3c6e149289cecb8f",
  "3fef0cafa93e2f56",
  "3c834d754db0abb6",
  "3fef06fe0a31b715",
  "3c864201e2ac744c",
  "3fef0170fc4cd831",
  "3c8fdd395dd3f84a",
  "3feefc08b26416ff",
  "bc86a3803b8e5b04",
  "3feef6c55f929ff1",
  "bc924aedcc4b5068",
  "3feef1a7373aa9cb",
  "bc9907f81b512d8e",
  "3feeecae6d05d866",
  "bc71d1e83e9436d2",
  "3feee7db34e59ff7",
  "bc991919b3ce1b15",
  "3feee32dc313a8e5",
  "3c859f48a72a4c6d",
  "3feedea64c123422",
  "bc9312607a28698a",
  "3feeda4504ac801c",
  "bc58a78f4817895b",
  "3feed60a21f72e2a",
  "bc7c2c9b67499a1b",
  "3feed1f5d950a897",
  "3c4363ed60c2ac11",
  "3feece086061892d",
  "3c9666093b0664ef",
  "3feeca41ed1d0057",
  "3c6ecce1daa10379",
  "3feec6a2b5c13cd0",
  "3c93ff8e3f0f1230",
  "3feec32af0d7d3de",
  "3c7690cebb7aafb0",
  "3feebfdad5362a27",
  "3c931dbdeb54e077",
  "3feebcb299fddd0d",
  "bc8f94340071a38e",
  "3feeb9b2769d2ca7",
  "bc87deccdc93a349",
  "3feeb6daa2cf6642",
  "bc78dec6bd0f385f",
  "3feeb42b569d4f82",
  "bc861246ec7b5cf6",
  "3feeb1a4ca5d920f",
  "3c93350518fdd78e",
  "3feeaf4736b527da",
  "3c7b98b72f8a9b05",
  "3feead12d497c7fd",
  "3c9063e1e21c5409",
  "3feeab07dd485429",
  "3c34c7855019c6ea",
  "3feea9268a5946b7",
  "3c9432e62b64c035",
  "3feea76f15ad2148",
  "bc8ce44a6199769f",
  "3feea5e1b976dc09",
  "bc8c33c53bef4da8",
  "3feea47eb03a5585",
  "bc845378892be9ae",
  "3feea34634ccc320",
  "bc93cedd78565858",
  "3feea23882552225",
  "3c5710aa807e1964",
  "3feea155d44ca973",
  "bc93b3efbf5e2228",
  "3feea09e667f3bcd",
  "bc6a12ad8734b982",
  "3feea012750bdabf",
  "bc6367efb86da9ee",
  "3fee9fb23c651a2f",
  "bc80dc3d54e08851",
  "3fee9f7df9519484",
  "bc781f647e5a3ecf",
  "3fee9f75e8ec5f74",
  "bc86ee4ac08b7db0",
  "3fee9f9a48a58174",
  "bc8619321e55e68a",
  "3fee9feb564267c9",
  "3c909ccb5e09d4d3",
  "3feea0694fde5d3f",
  "bc7b32dcb94da51d",
  "3feea11473eb0187",
  "3c94ecfd5467c06b",
  "3feea1ed0130c132",
  "3c65ebe1abd66c55",
  "3feea2f336cf4e62",
  "bc88a1c52fb3cf42",
  "3feea427543e1a12",
  "bc9369b6f13b3734",
  "3feea589994cce13",
  "bc805e843a19ff1e",
  "3feea71a4623c7ad",
  "bc94d450d872576e",
  "3feea8d99b4492ed",
  "3c90ad675b0e8a00",
  "3feeaac7d98a6699",
  "3c8db72fc1f0eab4",
  "3feeace5422aa0db",
  "bc65b6609cc5e7ff",
  "3feeaf3216b5448c",
  "3c7bf68359f35f44",
  "3feeb1ae99157736",
  "bc93091fa71e3d83",
  "3feeb45b0b91ffc6",
  "bc5da9b88b6c1e29",
  "3feeb737b0cdc5e5",
  "bc6c23f97c90b959",
  "3feeba44cbc8520f",
  "bc92434322f4f9aa",
  "3feebd829fde4e50",
  "bc85ca6cd7668e4b",
  "3feec0f170ca07ba",
  "3c71affc2b91ce27",
  "3feec49182a3f090",
  "3c6dd235e10a73bb",
  "3feec86319e32323",
  "bc87c50422622263",
  "3feecc667b5de565",
  "3c8b1c86e3e231d5",
  "3feed09bec4a2d33",
  "bc91bbd1d3bcbb15",
  "3feed503b23e255d",
  "3c90cc319cee31d2",
  "3feed99e1330b358",
  "3c8469846e735ab3",
  "3feede6b5579fdbf",
  "bc82dfcd978e9db4",
  "3feee36bbfd3f37a",
  "3c8c1a7792cb3387",
  "3feee89f995ad3ad",
  "bc907b8f4ad1d9fa",
  "3feeee07298db666",
  "bc55c3d956dcaeba",
  "3feef3a2b84f15fb",
  "bc90a40e3da6f640",
  "3feef9728de5593a",
  "bc68d6f438ad9334",
  "3feeff76f2fb5e47",
  "bc91eee26b588a35",
  "3fef05b030a1064a",
  "3c74ffd70a5fddcd",
  "3fef0c1e904bc1d2",
  "bc91bdfbfa9298ac",
  "3fef12c25bd71e09",
  "3c736eae30af0cb3",
  "3fef199bdd85529c",
  "3c8ee3325c9ffd94",
  "3fef20ab5fffd07a",
  "3c84e08fd10959ac",
  "3fef27f12e57d14b",
  "3c63cdaf384e1a67",
  "3fef2f6d9406e7b5",
  "3c676b2c6c921968",
  "3fef3720dcef9069",
  "bc808a1883ccb5d2",
  "3fef3f0b555dc3fa",
  "bc8fad5d3ffffa6f",
  "3fef472d4a07897c",
  "bc900dae3875a949",
  "3fef4f87080d89f2",
  "3c74a385a63d07a7",
  "3fef5818dcfba487",
  "bc82919e2040220f",
  "3fef60e316c98398",
  "3c8e5a50d5c192ac",
  "3fef69e603db3285",
  "3c843a59ac016b4b",
  "3fef7321f301b460",
  "bc82d52107b43e1f",
  "3fef7c97337b9b5f",
  "bc892ab93b470dc9",
  "3fef864614f5a129",
  "3c74b604603a88d3",
  "3fef902ee78b3ff6",
  "3c83c5ec519d7271",
  "3fef9a51fbc74c83",
  "bc8ff7128fd391f0",
  "3fefa4afa2a490da",
  "bc8dae98e223747d",
  "3fefaf482d8e67f1",
  "3c8ec3bc41aa2008",
  "3fefba1bee615a27",
  "3c842b94c3a9eb32",
  "3fefc52b376bba97",
  "3c8a64a931d185ee",
  "3fefd0765b6e4540",
  "bc8e37bae43be3ed",
  "3fefdbfdad9cbe14",
  "3c77893b4d91cd9d",
  "3fefe7c1819e90d8",
  "3c5305c14160cc89",
  "3feff3c22b8f71f1",
];
const TAIL = new Float64Array(128);
const SB_HI = new Uint32Array(128);
const SB_LO = new Uint32Array(128);
for (let i = 0; i < 128; i++) {
  const t = TAB[2 * i];
  TAIL[i] = fromWords(Number.parseInt(t.slice(0, 8), 16), Number.parseInt(t.slice(8), 16));
  const s = TAB[2 * i + 1];
  SB_HI[i] = Number.parseInt(s.slice(0, 8), 16);
  SB_LO[i] = Number.parseInt(s.slice(8), 16);
}

/** glibc exp (FMA variant), bit-identical to np.exp on float64 on the reference machine. */
export function exp(x: number): number {
  F64[0] = x;
  const abstop = (U32[1] >>> 20) & 0x7ff;
  let special = false;
  if (abstop - 0x3c9 < 0 || abstop - 0x3c9 > 0x3f - 1) {
    if (abstop - 0x3c9 < 0) return 1.0 + x; // |x| < 2^-54
    if (abstop >= 0x409) {
      if (x === -Infinity) return 0;
      if (abstop >= 0x7ff) return 1.0 + x;
      return x < 0 ? 0 : Infinity; // __math_uflow / __math_oflow
    }
    special = true; // large |x|: the result may overflow or be subnormal
  }
  const kd0 = fma(x, INV_LN2_N, SHIFT);
  F64[0] = kd0;
  const ki = U32[0];
  const kd = kd0 - SHIFT;
  let r = fma(kd, NEG_LN2_HI_N, x);
  r = fma(kd, NEG_LN2_LO_N, r);
  const idx = ki & 0x7f;
  let sbHi = (SB_HI[idx] + (ki << 13)) >>> 0;
  const sbLo = SB_LO[idx];
  const r2 = r * r;
  const p23 = fma(r, C3, C2);
  const t = r + TAIL[idx];
  const p45 = fma(r, C5, C4);
  let tmp = fma(p23, r2, t);
  tmp = fma(r2 * r2, p45, tmp);
  if (!special) {
    const scale = fromWords(sbHi, sbLo);
    return fma(scale, tmp, scale);
  }
  if ((ki & 0x80000000) === 0) {
    sbHi = (sbHi - (1009 << 20)) >>> 0;
    const scale = fromWords(sbHi, sbLo);
    return 2 ** 1009 * fma(scale, tmp, scale);
  }
  sbHi = (sbHi + (1022 << 20)) >>> 0;
  const scale = fromWords(sbHi, sbLo);
  const m = scale * tmp;
  let y = scale + m;
  if (y < 1.0) {
    let lo = scale - y + m;
    const hi = 1.0 + y;
    lo = 1.0 - hi + y + lo;
    y = lo + hi - 1.0;
    if (y === 0) y = 0;
  }
  return 2 ** -1022 * y;
}

// ---------------------------------------------------------------------------------------------------------------
// log1p

const LN2_HI = fromWords(0x3fe62e42, 0xfee00000);
const LN2_LO = fromWords(0x3dea39ef, 0x35793c76);
const LP1 = fromWords(0x3fe55555, 0x55555593);
const LP2 = fromWords(0x3fd99999, 0x9997fa04);
const LP3 = fromWords(0x3fd24924, 0x94229359);
const LP4 = fromWords(0x3fcc71c5, 0x1d8e78af);
const LP5 = fromWords(0x3fc74664, 0x96cb03de);
const LP6 = fromWords(0x3fc39a09, 0xd078c69f);
const LP7 = fromWords(0x3fc2f112, 0xdf3e5244);
const TWO3 = fromWords(0x3fe55555, 0x55555555); // 0.66666666666666666

/**
 * glibc log1p, bit-identical to np.log1p on float64 on the reference machine: fdlibm's s_log1p.c as glibc 2.39
 * compiles it with -mfma (__log1p_fma, selected by the IFUNC on CPUs with FMA and AVX2); the fused operations
 * were read from the disassembly.
 */
export function log1p(x: number): number {
  F64[0] = x;
  const hx = U32[1] | 0;
  const ax = hx & 0x7fffffff;
  let k = 1;
  let f = 0;
  let c = 0;
  let hu = 0;
  if (hx < 0x3fda827a) {
    // x < 0.41422
    if (ax >= 0x3ff00000) return x === -1.0 ? Number.NEGATIVE_INFINITY : Number.NaN; // x <= -1
    if (ax < 0x3e200000) {
      // |x| < 2^-29
      if (ax < 0x3c900000) return x;
      return fma(-(x * x), 0.5, x);
    }
    // -0.2929 < x < 0.41422: k = 0 (glibc tests hx + 0x402d413c > 0x402d413c as unsigned)
    if ((hx + 0x402d413c) >>> 0 > 0x402d413c) {
      k = 0;
      f = x;
      hu = 1;
    }
  } else if (hx >= 0x7ff00000) return x + x;
  if (k !== 0) {
    let u: number;
    if (hx < 0x43400000) {
      u = 1.0 + x;
      F64[0] = u;
      hu = U32[1];
      k = (hu >> 20) - 1023;
      c = k > 0 ? 1.0 - (u - x) : x - (u - 1.0); // correction term
      c /= u;
    } else {
      u = x;
      hu = hx;
      k = (hu >> 20) - 1023;
      c = 0;
    }
    hu &= 0x000fffff;
    F64[0] = u;
    if (hu < 0x6a09e)
      U32[1] = hu | 0x3ff00000; // normalise u
    else {
      k += 1;
      U32[1] = hu | 0x3fe00000; // normalise u / 2
      hu = (0x00100000 - hu) >> 2;
    }
    f = F64[0] - 1.0;
  }
  const hfsq = 0.5 * f * f;
  if (hu === 0) {
    // |f| < 2^-20
    if (f === 0) return k === 0 ? 0 : fma(k, LN2_HI, fma(k, LN2_LO, c));
    const R = fma(-f, TWO3, 1.0) * hfsq;
    if (k === 0) return f - R;
    return fma(k, LN2_HI, -(R - fma(k, LN2_LO, c) - f));
  }
  const s = f / (2.0 + f);
  const z = s * s;
  const R2 = fma(z, LP3, LP2);
  const R3 = fma(z, LP5, LP4);
  const R4 = fma(z, LP7, LP6);
  const z2 = z * z;
  const z4 = z2 * z2;
  const z6 = z4 * z2;
  let R = fma(z, LP1, z2 * R2);
  R = fma(z4, R3, R);
  R = fma(z6, R4, R);
  const sr = (R + hfsq) * s;
  if (k === 0) return f - (hfsq - sr);
  return fma(k, LN2_HI, -(hfsq - (sr + fma(k, LN2_LO, c)) - f));
}

// ---------------------------------------------------------------------------------------------------------------
// hypot

function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  return [p, fma(a, b, -p)];
}

/**
 * Correctly rounded hypot(x, y). Python's math.hypot (3.12) and glibc's hypot (np.hypot) are correctly rounded
 * except in rare hard cases; V8's Math.hypot is not (it divides by the larger argument). The sum of squares is
 * kept as a double-double and the square root is moved to the neighbour when the exact value lies beyond a midpoint.
 */
export function hypot(x: number, y: number): number {
  x = Math.abs(x);
  y = Math.abs(y);
  if (x === Infinity || y === Infinity) return Infinity;
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
  if (y > x) [x, y] = [y, x];
  if (y === 0) return x;
  // scale by a power of two so that the squares neither overflow nor underflow
  let scale = 1;
  if (x > 2 ** 500) {
    x *= 2 ** -600;
    y *= 2 ** -600;
    scale = 2 ** 600;
  } else if (x < 2 ** -500) {
    x *= 2 ** 600;
    y *= 2 ** 600;
    scale = 2 ** -600;
  }
  const [xh, xl] = twoProd(x, x);
  const [yh, yl] = twoProd(y, y);
  const sh = xh + yh;
  const bb = sh - xh;
  const sl = xh - (sh - bb) + (yh - bb) + xl + yl;
  let c = Math.sqrt(sh + sl);
  // d = s - c^2 (accurate to ~2^-100 relative); the midpoints are c +- u/2 with (c +- u/2)^2 = c^2 +- c u + u^2/4
  for (let it = 0; it < 2; it++) {
    const [ch, cl] = twoProd(c, c);
    const d = sh - ch - cl + sl;
    const up = nextToward(c, true);
    const dn = nextToward(c, false);
    const uu = up - c;
    const ud = c - dn;
    if (d > c * uu + (uu * uu) / 4) c = up;
    else if (d < -c * ud + (ud * ud) / 4) c = dn;
    else break;
  }
  return c * scale;
}
