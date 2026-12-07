/**
 * Camera model for all-sky (fisheye) cameras (port of ascal/model.py; fitting is in fit.ts).
 *
 * Projection chain (sky -> sensor), see docs/model.md:
 * 1. rigid rotation of the optical axis (tilt): s_c = R(tau_x, tau_y) s
 * 2. radial function of Kannala & Brandt (2006): r = f (theta + k3 theta^3 + k5 theta^5 + ...)
 * 3. image rotation psi with respect to north: u0 = r sin(psi - az_c), v0 = -r cos(psi - az_c)
 * 4. optional Brown-Conrady decentering (p1, p2); x = cx + u, y = cy + v
 *
 * Altitude/azimuth in degrees, azimuth from north through east; pixel x to the right and y downward, origin at the
 * top-left corner and pixel centres at integer coordinates. f in pixels per radian.
 *
 * Arithmetic follows the numpy expressions of the Python code term by term (including x**2 as x*x, numpy's fast path
 * for squares, and libm pow for the other powers).
 */
import { D2R, pymod, R2D } from "./numeric/pymath.ts";

export type Mat3 = [number, number, number, number, number, number, number, number, number]; // row-major

/** R = R_y(tau_y) R_x(tau_x): the rotation that takes the topocentric frame to the camera frame. */
export function rotationMatrix(tauXDeg: number, tauYDeg: number): Mat3 {
  const ax = tauXDeg * D2R;
  const ay = tauYDeg * D2R;
  const cx = Math.cos(ax);
  const sx = Math.sin(ax);
  const cy = Math.cos(ay);
  const sy = Math.sin(ay);
  const rx: Mat3 = [1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx];
  const ry: Mat3 = [cy, 0.0, sy, 0.0, 1.0, 0.0, -sy, 0.0, cy];
  return matmul3(ry, rx);
}

function matmul3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return o;
}

/** (alt, az) -> (alt', az') through the rotation R (transpose = false: v' = R v; true: v' = R^T v). */
function rotateAltaz(
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  R: Mat3,
  transpose: boolean,
): [Float64Array, Float64Array] {
  const n = alt.length;
  const oa = new Float64Array(n);
  const oz = new Float64Array(n);
  // altaz_to_vec(...) @ R.T  ->  w_i = sum_j v_j R[i][j];   altaz_to_vec(...) @ R  ->  w_i = sum_j v_j R[j][i]
  const m = transpose
    ? [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]]
    : [R[0], R[1], R[2], R[3], R[4], R[5], R[6], R[7], R[8]];
  for (let k = 0; k < n; k++) {
    const a = alt[k] * D2R;
    const z = az[k] * D2R;
    const v0 = Math.cos(a) * Math.sin(z);
    const v1 = Math.cos(a) * Math.cos(z);
    const v2 = Math.sin(a);
    const w0 = v0 * m[0] + v1 * m[1] + v2 * m[2];
    const w1 = v0 * m[3] + v1 * m[4] + v2 * m[5];
    const w2 = v0 * m[6] + v1 * m[7] + v2 * m[8];
    oa[k] = Math.asin(Math.min(Math.max(w2, -1.0), 1.0)) * R2D;
    oz[k] = pymod(Math.atan2(w0, w1) * R2D, 360.0);
  }
  return [oa, oz];
}

/** th ** e as numpy computes it for a Python int exponent. */
function ipow(th: number, e: number): number {
  return e === 2 ? th * th : e === 1 ? th : e === 0 ? 1.0 : th ** e;
}

export interface ModelDict {
  model?: string;
  cx: number;
  cy: number;
  f: number;
  psi?: number;
  tau_x?: number;
  tau_y?: number;
  k?: number[];
  p?: number[] | null;
  width?: number;
  height?: number;
  mirror?: boolean;
  derived?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export interface ModelInit {
  cx: number;
  cy: number;
  f: number;
  psi?: number;
  tauX?: number;
  tauY?: number;
  k?: ArrayLike<number>;
  p?: ArrayLike<number> | null;
  width?: number;
  height?: number;
  meta?: Record<string, unknown>;
  mirror?: boolean;
}

export const PARAM_NAMES = ["cx", "cy", "f", "psi", "tau_x", "tau_y"] as const;

/** All-sky camera model (model A of the paper; model B when p is set). */
export class CameraModel {
  cx: number;
  cy: number;
  f: number;
  psi: number;
  tauX: number;
  tauY: number;
  k: Float64Array;
  p: Float64Array | null;
  width: number;
  height: number;
  meta: Record<string, unknown>;
  mirror: boolean;

  constructor(init: ModelInit) {
    this.cx = init.cx;
    this.cy = init.cy;
    this.f = init.f;
    this.psi = init.psi ?? 0.0;
    this.tauX = init.tauX ?? 0.0;
    this.tauY = init.tauY ?? 0.0;
    this.k = Float64Array.from(init.k ?? [-0.03, 0.0]);
    this.p = init.p == null ? null : Float64Array.from(init.p);
    this.width = init.width ?? 0;
    this.height = init.height ?? 0;
    this.meta = { ...(init.meta ?? {}) };
    this.mirror = init.mirror ?? false;
  }

  get decentering(): boolean {
    return this.p !== null;
  }

  get nParams(): number {
    return 6 + this.k.length + (this.decentering ? 2 : 0);
  }

  copy(changes: Partial<ModelInit> = {}): CameraModel {
    return new CameraModel({
      cx: this.cx,
      cy: this.cy,
      f: this.f,
      psi: this.psi,
      tauX: this.tauX,
      tauY: this.tauY,
      k: this.k,
      p: this.p,
      width: this.width,
      height: this.height,
      meta: this.meta,
      mirror: this.mirror,
      ...changes,
    });
  }

  // ------------------------------------------------------------------ radial
  /** r(theta) in pixels for zenith distance theta (radians) in the camera frame. */
  radius1(th: number): number {
    let out = th;
    for (let i = 1; i <= this.k.length; i++) out = out + this.k[i - 1] * ipow(th, 2 * i + 1);
    return this.f * out;
  }

  /** dr/dtheta in pixels per radian (local plate scale). */
  dradius1(th: number): number {
    let out = 1.0;
    for (let i = 1; i <= this.k.length; i++) out = out + (2 * i + 1) * this.k[i - 1] * ipow(th, 2 * i);
    return this.f * out;
  }

  radius(th: ArrayLike<number>): Float64Array {
    return Float64Array.from(th, (t) => this.radius1(t));
  }

  dradius(th: ArrayLike<number>): Float64Array {
    return Float64Array.from(th, (t) => this.dradius1(t));
  }

  /** Zenith distance (radians) for a radius in pixels; Newton on the odd polynomial (30 iterations). */
  theta1(r: number, iterations = 30): number {
    let th = Math.min(Math.max(r / this.f, 0.0), Math.PI);
    for (let it = 0; it < iterations; it++) {
      const g = this.radius1(th) - r;
      const dg = this.dradius1(th);
      th = Math.min(Math.max(th - g / (Math.abs(dg) > 1e-9 ? dg : 1e-9), 0.0), Math.PI);
    }
    return th;
  }

  theta(r: ArrayLike<number>, iterations = 30): Float64Array {
    return Float64Array.from(r, (v) => this.theta1(v, iterations));
  }

  // ------------------------------------------------------------------ tilt
  skyToCamera(alt: ArrayLike<number>, az: ArrayLike<number>): [Float64Array, Float64Array] {
    return rotateAltaz(alt, az, rotationMatrix(this.tauX, this.tauY), false);
  }

  cameraToSky(altC: ArrayLike<number>, azC: ArrayLike<number>): [Float64Array, Float64Array] {
    return rotateAltaz(altC, azC, rotationMatrix(this.tauX, this.tauY), true);
  }

  // ------------------------------------------------------------------ projections
  /** Sky (alt, az in degrees) -> pixel (x, y). Directions below the camera horizon give NaN. */
  project(alt: ArrayLike<number>, az: ArrayLike<number>): [Float64Array, Float64Array] {
    const [altC, azC] = this.skyToCamera(alt, az);
    const n = altC.length;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const lim = Math.PI / 2 + 0.2;
    const p1 = this.p ? this.p[0] : 0;
    const p2 = this.p ? this.p[1] : 0;
    const f = this.f;
    for (let i = 0; i < n; i++) {
      const th = (90.0 - altC[i]) * D2R;
      const r = th <= lim ? this.radius1(th) : Number.NaN;
      const ang = (this.psi - azC[i]) * D2R;
      let u = r * Math.sin(ang);
      let v = -r * Math.cos(ang);
      if (this.p) {
        const un = u / f;
        const vn = v / f;
        const r2 = un * un + vn * vn;
        const du = (p1 * (r2 + 2 * un * un) + 2 * p2 * un * vn) * f;
        const dv = (2 * p1 * un * vn + p2 * (r2 + 2 * vn * vn)) * f;
        u = u + du;
        v = v + dv;
      }
      let xx = this.cx + u;
      if (this.mirror) xx = this.width - 1 - xx;
      x[i] = xx;
      y[i] = this.cy + v;
    }
    return [x, y];
  }

  /** Pixel (x, y) -> sky (alt, az in degrees). */
  unproject(x: ArrayLike<number>, y: ArrayLike<number>): [Float64Array, Float64Array] {
    const n = x.length;
    const altC = new Float64Array(n);
    const azC = new Float64Array(n);
    const f = this.f;
    const p1 = this.p ? this.p[0] : 0;
    const p2 = this.p ? this.p[1] : 0;
    for (let i = 0; i < n; i++) {
      let xx = x[i];
      if (this.mirror) xx = this.width - 1 - xx;
      let u = xx - this.cx;
      let v = y[i] - this.cy;
      if (this.p) {
        const u0 = u;
        const v0 = v;
        for (let it = 0; it < 10; it++) {
          const un = u / f;
          const vn = v / f;
          const r2 = un * un + vn * vn;
          const du = (p1 * (r2 + 2 * un * un) + 2 * p2 * un * vn) * f;
          const dv = (2 * p1 * un * vn + p2 * (r2 + 2 * vn * vn)) * f;
          u = u0 - du;
          v = v0 - dv;
        }
      }
      const r = Math.hypot(u, v);
      altC[i] = 90.0 - this.theta1(r) * R2D;
      azC[i] = pymod(this.psi - Math.atan2(u, -v) * R2D, 360.0);
    }
    return this.cameraToSky(altC, azC);
  }

  // ------------------------------------------------------------------ derived quantities
  /** Angle between the optical axis and the zenith (degrees). */
  get totalTilt(): number {
    return Math.acos(Math.cos(this.tauX * D2R) * Math.cos(this.tauY * D2R)) * R2D;
  }

  get zenithPixel(): [number, number] {
    const [x, y] = this.project([90.0], [0.0]);
    return [x[0], y[0]];
  }

  get horizonRadius(): number {
    return this.radius1(Math.PI / 2);
  }

  /** Pixels per degree at zenith distance theta (degrees, camera frame). */
  plateScale(thetaDeg = 0.0): number {
    return (this.dradius1(thetaDeg * D2R) * Math.PI) / 180.0;
  }

  /** Solid angle seen by a pixel (steradian per pixel^2) at (x, y). */
  solidAngle(x: number, y: number): number {
    const u = x - this.cx;
    const v = y - this.cy;
    const r = Math.max(Math.hypot(u, v), 1e-6);
    const th = this.theta1(r);
    return Math.sin(th) / (r * this.dradius1(th));
  }

  // ------------------------------------------------------------------ parameter vector
  toVector(): Float64Array {
    const v = [this.cx, this.cy, this.f, this.psi, this.tauX, this.tauY, ...this.k];
    if (this.p) v.push(this.p[0], this.p[1]);
    return Float64Array.from(v);
  }

  withVector(vec: ArrayLike<number>): CameraModel {
    const n = this.k.length;
    const k = Array.from({ length: n }, (_, i) => vec[6 + i]);
    const m = this.copy({
      cx: vec[0],
      cy: vec[1],
      f: vec[2],
      psi: pymod(vec[3], 360.0),
      tauX: vec[4],
      tauY: vec[5],
      k,
    });
    if (this.p) m.p = Float64Array.from([vec[6 + n], vec[7 + n]]);
    return m;
  }

  /** Characteristic scale of each parameter (for the least-squares solver). */
  scales(): Float64Array {
    const s = new Float64Array(this.nParams).fill(1.0);
    s.fill(10.0, 0, 3);
    s.fill(0.1, 3, 6);
    s.fill(1.0, 6, 6 + this.k.length);
    if (this.p) s.fill(1e-3, 6 + this.k.length);
    return s;
  }

  // ------------------------------------------------------------------ serialisation
  toDict(): ModelDict {
    const [zx, zy] = this.zenithPixel;
    const d: ModelDict = {
      model: `kannala-brandt + rigid rotation${this.decentering ? " + brown-conrady" : ""}`,
      cx: this.cx,
      cy: this.cy,
      f: this.f,
      psi: this.psi,
      tau_x: this.tauX,
      tau_y: this.tauY,
      k: Array.from(this.k),
      p: this.p ? Array.from(this.p) : null,
      width: this.width,
      height: this.height,
      mirror: this.mirror,
      derived: {
        focal_length_px_per_deg: (this.f * Math.PI) / 180.0,
        total_tilt_deg: this.totalTilt,
        zenith_pixel: [zx, zy],
        horizon_radius_px: this.horizonRadius,
        plate_scale_axis_arcmin_per_px: 60.0 / this.plateScale(0.0),
        plate_scale_horizon_arcmin_per_px: 60.0 / this.plateScale(90.0),
      },
    };
    if (Object.keys(this.meta).length) d.meta = this.meta;
    return d;
  }

  static fromDict(d: ModelDict): CameraModel {
    return new CameraModel({
      cx: d.cx,
      cy: d.cy,
      f: d.f,
      psi: d.psi ?? 0.0,
      tauX: d.tau_x ?? 0.0,
      tauY: d.tau_y ?? 0.0,
      k: d.k ?? [-0.03, 0.0],
      p: d.p ?? null,
      width: Math.trunc(d.width ?? 0),
      height: Math.trunc(d.height ?? 0),
      meta: { ...(d.meta ?? {}) },
      mirror: Boolean(d.mirror ?? false),
    });
  }

  /** Generic starting point: equidistant lens whose horizon is the illuminated disc. */
  static initial(
    width: number,
    height: number,
    cx?: number,
    cy?: number,
    horizonRadius?: number,
    psi = 0.0,
  ): CameraModel {
    const rh = horizonRadius ?? 0.475 * Math.min(width, height);
    return new CameraModel({
      cx: cx ?? width / 2,
      cy: cy ?? height / 2,
      f: (2 * rh) / Math.PI,
      psi,
      k: [-0.03, 0.0],
      width,
      height,
    });
  }
}

/** Predicted minus detected pixel position, interleaved (x0, y0, x1, y1, ...). NaN predictions count as 50 px. */
export function residuals(
  model: CameraModel,
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
): Float64Array {
  const [px, py] = model.project(alt, az);
  const n = px.length;
  const r = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    const a = px[i] - x[i];
    const b = py[i] - y[i];
    r[2 * i] = Number.isNaN(a) ? 50.0 : a;
    r[2 * i + 1] = Number.isNaN(b) ? 50.0 : b;
  }
  return r;
}

/** Euclidean residual per pair (np.linalg.norm(residuals(...), axis=1)). */
export function residualNorms(
  model: CameraModel,
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
): Float64Array {
  const r = residuals(model, alt, az, x, y);
  const n = r.length / 2;
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) d[i] = Math.sqrt(r[2 * i] * r[2 * i] + r[2 * i + 1] * r[2 * i + 1]);
  return d;
}
