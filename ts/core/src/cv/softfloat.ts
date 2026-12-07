/**
 * OpenCV's softdouble exp (modules/core/src/softfloat.cpp, f64_exp), used by getGaussianKernel. Every operation of
 * softdouble is an IEEE double operation with round-to-nearest-even, so plain JS arithmetic reproduces it.
 */

const f64 = new Float64Array(1);
const u64 = new BigUint64Array(f64.buffer);

/** The double with bit pattern `bits`. */
export function fromRaw(bits: bigint): number {
  u64[0] = bits;
  return f64[0];
}

const EXPTAB_SCALE = 6;
const EXPTAB_MASK = (1 << EXPTAB_SCALE) - 1;
const EXPPOLY_32F_A0 = fromRaw(0x3f83ce0f3e46f431n);
const EXP_TAB = [
  0x3ff0000000000000n,
  0x3ff02c9a3e778061n,
  0x3ff059b0d3158574n,
  0x3ff0874518759bc8n,
  0x3ff0b5586cf9890fn,
  0x3ff0e3ec32d3d1a2n,
  0x3ff11301d0125b51n,
  0x3ff1429aaea92de0n,
  0x3ff172b83c7d517bn,
  0x3ff1a35beb6fcb75n,
  0x3ff1d4873168b9aan,
  0x3ff2063b88628cd6n,
  0x3ff2387a6e756238n,
  0x3ff26b4565e27cddn,
  0x3ff29e9df51fdee1n,
  0x3ff2d285a6e4030bn,
  0x3ff306fe0a31b715n,
  0x3ff33c08b26416ffn,
  0x3ff371a7373aa9cbn,
  0x3ff3a7db34e59ff7n,
  0x3ff3dea64c123422n,
  0x3ff4160a21f72e2an,
  0x3ff44e086061892dn,
  0x3ff486a2b5c13cd0n,
  0x3ff4bfdad5362a27n,
  0x3ff4f9b2769d2ca7n,
  0x3ff5342b569d4f82n,
  0x3ff56f4736b527dan,
  0x3ff5ab07dd485429n,
  0x3ff5e76f15ad2148n,
  0x3ff6247eb03a5585n,
  0x3ff6623882552225n,
  0x3ff6a09e667f3bcdn,
  0x3ff6dfb23c651a2fn,
  0x3ff71f75e8ec5f74n,
  0x3ff75feb564267c9n,
  0x3ff7a11473eb0187n,
  0x3ff7e2f336cf4e62n,
  0x3ff82589994cce13n,
  0x3ff868d99b4492edn,
  0x3ff8ace5422aa0dbn,
  0x3ff8f1ae99157736n,
  0x3ff93737b0cdc5e5n,
  0x3ff97d829fde4e50n,
  0x3ff9c49182a3f090n,
  0x3ffa0c667b5de565n,
  0x3ffa5503b23e255dn,
  0x3ffa9e6b5579fdbfn,
  0x3ffae89f995ad3adn,
  0x3ffb33a2b84f15fbn,
  0x3ffb7f76f2fb5e47n,
  0x3ffbcc1e904bc1d2n,
  0x3ffc199bdd85529cn,
  0x3ffc67f12e57d14bn,
  0x3ffcb720dcef9069n,
  0x3ffd072d4a07897cn,
  0x3ffd5818dcfba487n,
  0x3ffda9e603db3285n,
  0x3ffdfc97337b9b5fn,
  0x3ffe502ee78b3ff6n,
  0x3ffea4afa2a490dan,
  0x3ffefa1bee615a27n,
  0x3fff50765b6e4540n,
  0x3fffa7c1819e90d8n,
].map(fromRaw);
const EXP_PRESCALE = fromRaw(0x3ff71547652b82fen) * (1 << EXPTAB_SCALE);
const EXP_POSTSCALE = 1 / (1 << EXPTAB_SCALE);
const EXP_MAX_VAL = 3000 * (1 << EXPTAB_SCALE);
const A5 = 1 / EXPPOLY_32F_A0;
const A4 = fromRaw(0x3fe62e42fefa39f1n) / EXPPOLY_32F_A0;
const A3 = fromRaw(0x3fcebfbdff82a45an) / EXPPOLY_32F_A0;
const A2 = fromRaw(0x3fac6b08d81fec75n) / EXPPOLY_32F_A0;
const A1 = fromRaw(0x3f83b2a72b4f3cd3n) / EXPPOLY_32F_A0;
const A0 = fromRaw(0x3f55e7aa1566c2a4n) / EXPPOLY_32F_A0;

/** Round half to even, as softfloat's round_near_even. */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** cv::exp(softdouble). */
export function softExp(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Number.POSITIVE_INFINITY) return x;
  if (x === Number.NEGATIVE_INFINITY) return 0;
  f64[0] = x;
  const expBits = Number((u64[0] >> 52n) & 0x7ffn);
  let x0 = expBits > 1023 + 10 ? (x < 0 || Object.is(x, -0) ? -EXP_MAX_VAL : EXP_MAX_VAL) : x * EXP_PRESCALE;
  const val0 = roundHalfEven(x0) | 0;
  let t = (val0 >> EXPTAB_SCALE) + 1023;
  t = t < 0 ? 0 : t > 2047 ? 2047 : t;
  u64[0] = BigInt(t) << 52n;
  const buf = f64[0];
  x0 = (x0 - roundHalfEven(x0)) * EXP_POSTSCALE;
  return (
    buf * EXPPOLY_32F_A0 * EXP_TAB[val0 & EXPTAB_MASK] * (((((A0 * x0 + A1) * x0 + A2) * x0 + A3) * x0 + A4) * x0 + A5)
  );
}
