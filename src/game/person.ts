import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Assets } from "./assets";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export type Pose =
  | "stand"
  | "sit"
  | "sitCards"
  | "sitWrite"
  | "bars"
  | "pockets"
  | "crossed"
  | "lie"
  | "lean"
  | "rail"
  | "phone";

export interface Waypoint {
  x: number;
  z: number;
  wait?: number;
  face?: number; // heading (radians) to turn toward on arrival
  pose?: Pose;
  speed?: number;
}

export interface PersonOpts {
  kind: "inmate" | "guard";
  skin?: number;
  hair?: number;
  hairStyle?: "buzz" | "short" | "bald" | "long";
  beard?: boolean;
  height?: number;
  build?: number;
  top?: "orange" | "white" | "grey";
  pants?: "orange" | "grey" | "jeans";
  detail?: "high" | "low";
  /** silhouette variant 0..2 – gives the crowd some body-shape variety */
  variant?: number;
}

interface Joints {
  hipL: number; hipR: number; kneeL: number; kneeR: number;
  shL: number; shR: number; shLz: number; shRz: number; elL: number; elR: number;
  torsoX: number; headX: number; rootY: number; bodyX: number;
}

const BASE: Joints = {
  hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, shL: 0, shR: 0, shLz: 0.085, shRz: -0.085, elL: -0.16, elR: -0.16,
  torsoX: 0, headX: 0, rootY: 0, bodyX: 0,
};

const POSES: Record<Pose, Partial<Joints>> = {
  stand: {},
  pockets: { shL: 0.2, shR: 0.2, elL: -0.85, elR: -0.85, shLz: 0.22, shRz: -0.22 },
  crossed: { shL: -0.8, shR: -0.8, elL: -2.15, elR: -2.15, shLz: -0.3, shRz: 0.3 },
  bars: { shL: -1.2, shR: -1.05, elL: -0.7, elR: -0.85, shLz: 0.06, shRz: -0.06, torsoX: 0.05 },
  rail: { shL: -1.0, shR: -1.0, elL: -1.15, elR: -1.15, torsoX: 0.22, headX: 0.1 },
  lean: { shL: -0.32, shR: 0.1, elL: -0.55, elR: -1.75, torsoX: -0.08, hipL: -0.08, hipR: 0.1 },
  phone: { shR: -2.35, elR: -1.95, shL: 0.15, elL: -0.6, shRz: -0.28 },
  sit: { hipL: -1.5, hipR: -1.5, kneeL: 1.5, kneeR: 1.5, rootY: -0.44, shL: -0.5, shR: -0.5, elL: -0.9, elR: -0.9, torsoX: 0.08 },
  sitCards: { hipL: -1.5, hipR: -1.5, kneeL: 1.5, kneeR: 1.5, rootY: -0.44, shL: -1.05, shR: -1.05, elL: -1.15, elR: -1.15, shLz: 0.18, shRz: -0.18, torsoX: 0.28, headX: 0.35 },
  sitWrite: { hipL: -1.5, hipR: -1.5, kneeL: 1.5, kneeR: 1.5, rootY: -0.44, shL: -0.95, shR: -1.05, elL: -1.1, elR: -1.25, shLz: 0.12, shRz: -0.2, torsoX: 0.4, headX: 0.45 },
  lie: { bodyX: -Math.PI / 2, shL: 0.0, shR: 0.0, shLz: 0.12, shRz: -0.12, elL: -0.3, elR: -0.3 },
};

/* ------------------------------------------------------------------ */
/*  Geometry helpers                                                   */
/* ------------------------------------------------------------------ */

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
function M(x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q.clone(), new THREE.Vector3(sx, sy, sz));
}

type Part = [THREE.BufferGeometry, THREE.Matrix4];

/** merge a list of (geometry, matrix) into one smooth geometry */
function merge(parts: Part[]) {
  const geos = parts.map(([g, m]) => {
    const c = g.clone();
    c.applyMatrix4(m);
    return c;
  });
  const out = mergeGeometries(geos, false)!;
  geos.forEach((g) => g.dispose());
  return out;
}

/** axis-aligned box part */
function box(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): Part[] {
  return [[new THREE.BoxGeometry(w, h, d), M(x, y, z, 1, 1, 1, rx, ry, rz)]];
}

/* --------------------------- lofting ------------------------------ */

interface Ring {
  /** position along the loft axis */
  t: number;
  /** radius on the first perpendicular axis */
  a: number;
  /** radius on the second perpendicular axis */
  b: number;
  /** centre offset on the first perpendicular axis */
  ca?: number;
  /** centre offset on the second perpendicular axis */
  cb?: number;
  /** superellipse exponent: 1 = ellipse, 0.6 = boxier */
  sq?: number;
  /** twist of the ring, radians */
  rot?: number;
}

/**
 * Smooth body-of-revolution-like loft through a list of elliptical rings.
 * axis "y": rings lie in XZ (limbs, torso). axis "z": rings lie in XY (feet).
 */
function loft(rings: Ring[], axis: "y" | "z", segs: number, capStart = false, capEnd = false) {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const twoPi = Math.PI * 2;

  const ringPoint = (r: Ring, ang: number): [number, number, number] => {
    const e = r.sq ?? 1;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const cr = r.rot ? Math.cos(r.rot) : 1;
    const sr = r.rot ? Math.sin(r.rot) : 0;
    let u = Math.sign(c) * Math.pow(Math.abs(c), e) * r.a;
    let v = Math.sign(s) * Math.pow(Math.abs(s), e) * r.b;
    if (r.rot) {
      const uu = u * cr - v * sr;
      const vv = u * sr + v * cr;
      u = uu;
      v = vv;
    }
    u += r.ca ?? 0;
    v += r.cb ?? 0;
    if (axis === "y") return [u, r.t, v];
    return [u, v, r.t];
  };

  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * twoPi;
      const p = ringPoint(r, ang);
      pos.push(p[0], p[1], p[2]);
      uv.push(j / segs, i / Math.max(1, rings.length - 1));
    }
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j;
      const b = i * segs + ((j + 1) % segs);
      const c = (i + 1) * segs + j;
      const d = (i + 1) * segs + ((j + 1) % segs);
      if (axis === "y") idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  // caps
  const cap = (r: Ring, flip: boolean) => {
    const base = pos.length / 3;
    const c = ringPoint({ ...r, a: 0, b: 0 }, 0);
    pos.push(c[0], c[1], c[2]);
    uv.push(0.5, flip ? 1 : 0);
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * twoPi;
      const p = ringPoint(r, ang);
      pos.push(p[0], p[1], p[2]);
      uv.push(j / segs, flip ? 1 : 0);
    }
    for (let j = 0; j < segs; j++) {
      const a = base + 1 + j;
      const b = base + 1 + ((j + 1) % segs);
      if (flip) idx.push(base, b, a);
      else idx.push(base, a, b);
    }
  };
  const first = rings[0];
  const last = rings[rings.length - 1];
  if (capStart) cap(first, false);
  if (capEnd) cap(last, true);

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** horizontal cross-sections (torso, thighs, arms…) */
const loftY = (rings: Ring[], segs: number, capStart = false, capEnd = false) => loft(rings, "y", segs, capStart, capEnd);

/** mirror a geometry across X while keeping the winding (and normals) sane */
function mirrorX(geo: THREE.BufferGeometry) {
  const c = geo.clone();
  c.applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1));
  const index = c.getIndex();
  if (index) {
    const a = index.array as unknown as number[];
    for (let i = 0; i < a.length; i += 3) {
      const t = a[i + 1];
      a[i + 1] = a[i + 2];
      a[i + 2] = t;
    }
    index.needsUpdate = true;
  }
  c.computeVertexNormals();
  return c;
}

let CAP_RAD = 7;
let CAP_SEG = 2;
const CAPSULE_CACHE = new Map<string, THREE.CapsuleGeometry>();
function capsuleGeo(radius: number, length: number, radial = CAP_RAD, capSeg = CAP_SEG) {
  const key = `${radius.toFixed(4)}-${length.toFixed(4)}-${radial}-${capSeg}`;
  let g = CAPSULE_CACHE.get(key);
  if (!g) {
    g = new THREE.CapsuleGeometry(radius, Math.max(0.0001, length), capSeg, radial);
    CAPSULE_CACHE.set(key, g);
  }
  return g;
}

const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _quat = new THREE.Quaternion();

/** capsule spanning two points */
function capsuleBetween(a: THREE.Vector3, b: THREE.Vector3, radius: number, radial = CAP_RAD, capSeg = CAP_SEG): Part[] {
  _dir.subVectors(b, a);
  const len = _dir.length();
  _dir.normalize();
  _quat.setFromUnitVectors(_up, _dir);
  _mid.addVectors(a, b).multiplyScalar(0.5);
  const g = capsuleGeo(radius, Math.max(0.0002, len), radial, capSeg);
  const m = new THREE.Matrix4().compose(_mid.clone(), _quat.clone(), new THREE.Vector3(1, 1, 1));
  return [[g, m]];
}

/** ellipsoid from a shared unit sphere */
const UNIT_SPHERE_HI = new THREE.SphereGeometry(1, 20, 14);
const UNIT_SPHERE_LO = new THREE.SphereGeometry(1, 12, 9);
const IRIS_DISC = new THREE.CircleGeometry(1, 16);
const PUPIL_DISC = new THREE.CircleGeometry(1, 12);
function ellipsoid(x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0, hi = true): Part[] {
  return [[hi ? UNIT_SPHERE_HI : UNIT_SPHERE_LO, M(x, y, z, sx, sy, sz, rx, ry, rz)]];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const k = clamp01((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};

/* ------------------------------------------------------------------ */
/*  Materials                                                          */
/* ------------------------------------------------------------------ */

const matCache = new Map<string, THREE.MeshStandardMaterial>();
function stdMat(color: number, rough = 0.7, metal = 0, map?: THREE.Texture | null, bump?: THREE.Texture | null, bumpScale = 0.01) {
  const k = `${color}|${rough}|${metal}|${map?.uuid ?? "-"}|${bump?.uuid ?? "-"}|${bumpScale}`;
  let m = matCache.get(k);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      roughness: rough,
      metalness: metal,
      map: map ?? null,
      bumpMap: bump ?? null,
      bumpScale,
    });
    matCache.set(k, m);
  }
  return m;
}

/* ------------------------------------------------------------------ */
/*  Skeleton metrics (metres, torso origin at the hip pivot)           */
/* ------------------------------------------------------------------ */

const HIP_Y = 0.94;
const THIGH = 0.44;
const UARM = 0.3;
const SHOULDER_Y = 0.44;
const SHOULDER_X = 0.166;
const HIP_X = 0.093;

/* ------------------------------------------------------------------ */
/*  Head sculpt                                                        */
/* ------------------------------------------------------------------ */

function gauss(x: number, y: number, cx: number, cy: number, sx: number, sy: number) {
  const dx = (x - cx) / sx;
  const dy = (y - cy) / sy;
  return Math.exp(-(dx * dx + dy * dy));
}

const HEAD = { sx: 0.0742, sy: 0.1165, sz: 0.1005, cy: 0.1075, cz: -0.003 };

/**
 * Sculpt a unit-sphere coordinate into a human skull. Everything happens in
 * normalised space first, then gets scaled into head-local metres.
 */
function sculpt(x0: number, y0: number, z0: number, v: number): [number, number, number] {
  let x = x0;
  let y = y0;
  let z = z0;
  const front = Math.max(0, z);

  // jaw + lower face taper (the skull narrows toward the chin)
  if (y < 0) {
    // blunt the bottom of the sphere so the chin is not a point
    y = -Math.pow(-y, 0.7);
    const k = Math.pow(-y, 1.08);
    x *= 1 - 0.47 * k;
    z *= 1 - 0.2 * k;
    // chin: push the bottom of the face forward
    z += 0.24 * smooth(0.36, 0.9, -y) * Math.pow(front, 1.4) * (1 - smooth(0.18, 0.72, Math.abs(x)));
  }
  // cranium: a touch narrower at the crown, fuller at the back
  if (y > 0.25) {
    const k = smooth(0.25, 1, y);
    x *= 1 - 0.05 * k;
    z -= 0.04 * k * Math.max(0, -z);
  }
  // flatten the frontal plane — faces are not spheres
  z *= 1 - 0.12 * Math.pow(front, 1.5);
  // forehead recedes near the hairline
  z -= 0.06 * gauss(x, y, 0, 0.85, 0.75, 0.28) * front;
  // brow ridge (just above the eyes)
  z += (0.05 + v * 0.012) * gauss(x, y, 0, 0.17, 0.72, 0.1) * Math.pow(front, 1.2);
  // eye sockets
  for (const s of [-1, 1]) {
    z -= 0.05 * gauss(x, y, s * 0.35, 0.07, 0.2, 0.11) * Math.pow(front, 1.1);
  }
  // cheekbones
  const sx = Math.sign(x || 1);
  x += sx * 0.035 * gauss(x, y, sx * 0.62, -0.12, 0.24, 0.2) * smooth(-0.5, 0.2, z);
  // cheek hollows under the bone
  x -= sx * 0.04 * gauss(x, y, sx * 0.58, -0.42, 0.24, 0.18) * smooth(-0.1, 0.5, z);
  // soft muzzle over the upper lip
  z += 0.018 * gauss(x, y, 0, -0.58, 0.32, 0.13) * Math.pow(front, 1.3);
  // jaw corners just under the ears
  x += sx * 0.015 * gauss(x, y, sx * 0.75, -0.55, 0.18, 0.16);
  // temples pinched in
  x *= 1 - 0.06 * gauss(Math.abs(x), y, 0.8, 0.25, 0.24, 0.26);

  // ---- nose: sculpted in head-local metres so it blends into the face
  let X = x * HEAD.sx;
  let Y = y * HEAD.sy + HEAD.cy;
  let Z = z * HEAD.sz + HEAD.cz;
  if (Z > 0.015) {
    const amp = noseAmp(Y);
    if (amp > 0) {
      const w = noseWidth(Y) * (1 + v * 0.06);
      const frontMask = smooth(0.01, 0.035, Z);
      Z += amp * Math.exp(-Math.pow(Math.abs(X) / w, 2.4)) * frontMask;
    }
  }
  return [X, Y, Z];
}

/** Forward protrusion of the nasal ridge at head-local height Y. */
function noseAmp(Y: number) {
  if (Y > 0.185) return 0;
  if (Y <= 0.045) return 0;
  const tip = 0.063;
  if (Y < tip) return 0.0195 * smooth(0, 1, (Y - 0.045) / (tip - 0.045));
  const t = clamp01((Y - tip) / (0.175 - tip));
  return 0.0195 * (1 - smooth(0, 1, t)) + 0.002 * smooth(0.15, 0.55, t);
}

/** Half width of the nasal ridge at head-local height Y. */
function noseWidth(Y: number) {
  const t = clamp01((0.175 - Y) / 0.11);
  return 0.0058 + 0.0058 * t * t;
}

/** Highest surface point of the finished skull near (x, y) – used to seat features. */
function surfaceZ(geo: THREE.BufferGeometry, x: number, y: number, tol = 0.005) {
  const p = geo.attributes.position as THREE.BufferAttribute;
  let best = -1;
  for (let i = 0; i < p.count; i++) {
    const px = p.getX(i);
    const py = p.getY(i);
    if (Math.abs(px - x) < tol && Math.abs(py - y) < tol) {
      const pz = p.getZ(i);
      if (pz > best) best = pz;
    }
  }
  return best;
}

/** Hair/beard shells: project a unit-sphere direction onto the skull surface. */
function skullSurface(dx: number, dy: number, dz: number, v: number, offset: number): [number, number, number] {
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;
  const p = sculpt(ux, uy, uz, v);
  if (offset === 0) return p;
  const cx = p[0];
  const cy = p[1] - HEAD.cy;
  const cz = p[2] - HEAD.cz;
  return [cx * offset, cy * offset + HEAD.cy, cz * offset + HEAD.cz];
}

export function headGeometry(hi: boolean, variant: number) {
  const WS = hi ? 48 : 26;
  const HS = hi ? 36 : 20;
  const g = new THREE.SphereGeometry(1, WS, HS);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = variant - 1; // -1, 0, 1
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = sculpt(pos.getX(i), pos.getY(i), pos.getZ(i), v);
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

/** Hair shell: sits on the skull above the hairline, sinks inside it below. */
function hairGeometry(hi: boolean, variant: number, style: "buzz" | "short" | "long") {
  const WS = hi ? 52 : 26;
  const HS = hi ? 40 : 18;
  const g = new THREE.SphereGeometry(1, WS, HS, 0, Math.PI * 2, 0, Math.PI * 0.86);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = variant - 1;
  const thick = style === "buzz" ? 0.012 : style === "long" ? 0.19 : 0.155; // fraction of skull radius
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    // hairline height in normalised space: high across the forehead,
    // dropping at the temples and down to the nape at the back
    const side = Math.abs(ux);
    const frontLine = 0.62 - 0.14 * side * side - 0.06 * Math.exp(-Math.pow(side / 0.16, 2));
    const backLine = -0.52 + 0.12 * side;
    const k = smooth(0.35, -0.45, uz);
    let line = frontLine * (1 - k) + backLine * k;
    // organic break-up so the hairline is not a perfect arc
    const ang = Math.atan2(ux, uz);
    line += 0.012 * Math.sin(ang * 9 + 1.3) + 0.007 * Math.sin(ang * 17 + 0.6);
    if (style === "buzz") line += 0.04;
    if (style === "long") line -= 0.05;
    const above = smooth(line - 0.06, line + 0.06, uy);
    const off = 1 + thick * above - 0.12 * (1 - above);
    // add a little volume at the crown
    const crown = smooth(0.2, 0.9, uy) * (style === "buzz" ? 0.02 : 0.08);
    const p = skullSurface(ux, uy, uz, v, off + crown * above);
    pos.setXYZ(i, p[0], p[1], p[2]);
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/** Beard shell over the jaw, sunk inside the skull everywhere else. */
function beardGeometry(hi: boolean, variant: number) {
  const WS = hi ? 28 : 18;
  const HS = hi ? 22 : 14;
  const g = new THREE.SphereGeometry(1, WS, HS, 0, Math.PI * 2, 0, Math.PI * 0.8);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = variant - 1;
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    // region: lower jaw, front + sides, up to the sideburns
    const inFront = smooth(-0.6, 0.15, uz);
    const top = -0.42 + 0.34 * Math.abs(ux) * inFront;
    const keep = smooth(top + 0.1, top - 0.1, uy) * smooth(-0.95, -0.42, uy);
    const off = 1 + 0.05 * keep - 0.15 * (1 - keep);
    const p = skullSurface(ux, uy, uz, v, off);
    pos.setXYZ(i, p[0], p[1], p[2]);
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/** Soft, baked shading for the head: sockets, nose creases, jaw shadow… */
function bakeFaceShading(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const n = pos.count;
  const colors = new Float32Array(n * 3);
  const eyeX = 0.0325;
  const eyeY = 0.1158;
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const front = smooth(0.02, 0.05, z);
    let k = 1;

    // eye sockets
    for (const sgn of [-1, 1]) {
      const dx = (x - sgn * eyeX) / 0.026;
      const dy = (y - eyeY - 0.0015) / 0.019;
      k -= 0.19 * Math.exp(-(dx * dx + dy * dy)) * front;
      // upper lid crease
      const cy = (y - eyeY - 0.011) / 0.006;
      k -= 0.12 * Math.exp(-(dx * dx * 1.1 + cy * cy)) * front;
    }
    // sides of the nose
    const noseSide = Math.exp(-Math.pow((Math.abs(x) - 0.0125) / 0.006, 2)) * smooth(0.03, 0.06, y) * smooth(0.115, 0.09, y);
    k -= 0.16 * noseSide * front;
    // under the nose / philtrum shadow
    k -= 0.14 * Math.exp(-Math.pow(x / 0.014, 2)) * Math.exp(-Math.pow((y - 0.0495) / 0.006, 2)) * front;
    // mouth corners
    for (const sgn of [-1, 1]) {
      k -= 0.11 * Math.exp(-Math.pow((x - sgn * 0.0255) / 0.009, 2)) * Math.exp(-Math.pow((y - 0.0335) / 0.008, 2)) * front;
    }
    // mentolabial crease
    k -= 0.08 * Math.exp(-Math.pow(x / 0.022, 2)) * Math.exp(-Math.pow((y - 0.0185) / 0.006, 2)) * front;
    // under the jaw + temples
    k -= 0.2 * smooth(0.02, -0.01, y);
    k -= 0.1 * smooth(0.05, 0.075, Math.abs(x)) * smooth(0.09, 0.14, y);
    // ear hollows
    k -= 0.12 * smooth(0.065, 0.08, Math.abs(x)) * smooth(0.13, 0.09, y) * smooth(0.05, 0.02, y);
    k = Math.max(0.66, Math.min(1, k));
    colors[i * 3] = k;
    colors[i * 3 + 1] = k * 0.995;
    colors[i * 3 + 2] = k * 0.99;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

/* ------------------------------------------------------------------ */
/*  Rig builder                                                        */
/* ------------------------------------------------------------------ */

type MatKey = "shirt" | "pants" | "shoe" | "sole" | "skin" | "headSkin" | "hair" | "eyeWhite" | "eyeDark" | "mouth" | "gear" | "metal" | "collar" | "patch";

interface PartList {
  geo: THREE.BufferGeometry;
  mat: MatKey;
}
const P = (geo: THREE.BufferGeometry, mat: MatKey): PartList => ({ geo, mat });
const list = (...parts: (Part | Part[])[]): THREE.BufferGeometry => merge(parts.flat() as Part[]);

interface Rig {
  torso: PartList[];
  head: PartList[];
  arm: PartList[];      // upper arm (+x side)
  armM: PartList[];
  forearm: PartList[];  // forearm & hand (+x side)
  forearmM: PartList[];
  thigh: PartList[];
  thighM: PartList[];
  shin: PartList[];
  shinM: PartList[];
  foot: PartList[];
  footM: PartList[];
}

const RIG_CACHE = new Map<string, Rig>();

function buildRig(o: PersonOpts): Rig {
  const kind = o.kind;
  const guard = kind === "guard";
  const hi = o.detail === "high";
  const variant = o.variant ?? 0;

  CAP_RAD = hi ? 8 : 6;
  CAP_SEG = hi ? 3 : 2;
  const bodySeg = hi ? 28 : 16;
  const limbSeg = hi ? 18 : 12;

  /* ---------------- torso (shirt) ---------------- */
  const belly = 1 + (variant === 2 ? 0.12 : variant === 0 ? -0.04 : 0);
  const shoulderW = 1 + (variant === 0 ? 0.02 : variant === 2 ? -0.02 : 0);
  const torsoRings: Ring[] = [
    { t: -0.115, a: 0.126, b: 0.082, sq: 0.85 },
    { t: -0.05, a: 0.145, b: 0.094, sq: 0.85 },
    { t: 0.03, a: 0.152 * belly, b: 0.1 * belly, sq: 0.85 },
    { t: 0.12, a: 0.147 * belly, b: 0.098 * belly, sq: 0.85, cb: 0.003 },
    { t: 0.22, a: 0.161, b: 0.106, sq: 0.85, cb: 0.004 },
    { t: 0.31, a: 0.178, b: 0.114, sq: 0.88, cb: 0.003 },
    { t: 0.385, a: 0.186 * shoulderW, b: 0.114, sq: 0.9 },
    { t: 0.43, a: 0.19 * shoulderW, b: 0.107, sq: 0.93 },
    { t: 0.462, a: 0.158 * shoulderW, b: 0.096, sq: 1 },
    { t: 0.492, a: 0.107, b: 0.086, sq: 1 },
    { t: 0.512, a: 0.082, b: 0.072, sq: 1 },
  ];
  const torsoParts: PartList[] = [P(loftY(torsoRings, bodySeg, true, true), "shirt")];

  // trapezius fill between the neck and the shoulders
  const trap: Part[] = [];
  for (const s of [-1, 1]) {
    trap.push(...ellipsoid(s * 0.1 * shoulderW, SHOULDER_Y - 0.012, -0.005, 0.075, 0.03, 0.062, 0, 0, s * -0.18, hi));
  }
  torsoParts.push(P(list(trap), "shirt"));

  /* collar + closure details */
  const collarRings: Ring[] = [
    { t: 0.5, a: 0.086, b: 0.075, sq: 1 },
    { t: 0.532, a: 0.079, b: 0.069, sq: 1 },
  ];
  torsoParts.push(P(loftY(collarRings, limbSeg, false, false), guard ? "collar" : "shirt"));

  if (guard) {
    // button placket down the chest
    torsoParts.push(P(list(box(0.022, 0.36, 0.012, 0, 0.3, 0.111)), "gear"));
    // shoulder patches
    for (const s of [-1, 1]) torsoParts.push(P(list(ellipsoid(s * 0.176 * shoulderW, 0.4, 0.045, 0.03, 0.035, 0.012, 0, 0, 0, false)), "patch"));
    // badge + name tag
    torsoParts.push(P(list(box(0.036, 0.045, 0.008, -0.105, 0.35, 0.112, 0, 0, 0.02)), "metal"));
    torsoParts.push(P(list(box(0.05, 0.016, 0.006, 0.1, 0.375, 0.111)), "patch"));
  } else {
    // chest pocket + seams, inmate jumpsuit
    if ((o.top ?? "orange") === "orange") {
      torsoParts.push(P(list(box(0.075, 0.058, 0.006, -0.075, 0.3, 0.111, 0, 0, 0.015)), "shirt"));
      torsoParts.push(P(list(box(0.078, 0.017, 0.004, -0.075, 0.27, 0.114, 0, 0, 0.015)), "patch"));
      torsoParts.push(P(list(box(0.07, 0.014, 0.004, -0.075, 0.328, 0.114, 0, 0, 0.015)), "patch"));
    }
  }

  /* belt */
  if (guard) {
    const beltRings: Ring[] = [
      { t: 0.028, a: 0.156, b: 0.103, sq: 0.85 },
      { t: 0.062, a: 0.155, b: 0.102, sq: 0.85 },
    ];
    torsoParts.push(P(loftY(beltRings, bodySeg), "gear"));
    const gear: Part[] = [
      [new THREE.BoxGeometry(0.05, 0.048, 0.032), M(0.0, 0.045, 0.108)],
      [new THREE.BoxGeometry(0.036, 0.062, 0.03), M(0.095, 0.03, 0.093, 1, 1, 1, 0, 0.25, 0)],
      [new THREE.BoxGeometry(0.03, 0.075, 0.03), M(-0.1, 0.025, 0.088, 1, 1, 1, 0, -0.3, 0)],
      [new THREE.BoxGeometry(0.022, 0.055, 0.026), M(0.13, 0.02, 0.07, 1, 1, 1, 0, 0.5, 0)],
    ];
    torsoParts.push(P(list(gear), "gear"));
    const metal: Part[] = [
      [new THREE.BoxGeometry(0.026, 0.026, 0.006), M(0.0, 0.045, 0.126)],
    ];
    torsoParts.push(P(list(metal), "metal"));
    // duty belt ring + keys
    torsoParts.push(P(list(ellipsoid(-0.152, 0.0, 0.06, 0.011, 0.011, 0.005, 0, 0, 0, false)), "metal"));
  } else {
    const beltRings: Ring[] = [
      { t: 0.0, a: 0.152 * belly, b: 0.099 * belly, sq: 0.85 },
      { t: 0.028, a: 0.15 * belly, b: 0.098 * belly, sq: 0.85 },
    ];
    torsoParts.push(P(loftY(beltRings, bodySeg), "pants"));
  }

  /* ---------------- pelvis (pants) ---------------- */
  const pelvisRings: Ring[] = [
    { t: -0.19, a: 0.088, b: 0.076, sq: 1 },
    { t: -0.155, a: 0.132, b: 0.093, sq: 0.9 },
    { t: -0.1, a: 0.15, b: 0.1, sq: 0.85 },
    { t: -0.035, a: 0.153, b: 0.1, sq: 0.85 },
    { t: 0.02, a: 0.15, b: 0.098, sq: 0.85 },
  ];
  torsoParts.push(P(loftY(pelvisRings, bodySeg, false, true), "pants"));

  /* ---------------- head ---------------- */
  const headParts: PartList[] = [];
  const skinHead: Part[] = [];
  skinHead.push([headGeometry(hi, variant), M(0, 0, 0)]);

  // neck: from inside the torso up under the jaw
  const neckRings: Ring[] = [
    { t: -0.14, a: 0.06, b: 0.056, cb: -0.012 },
    { t: -0.07, a: 0.053, b: 0.05, cb: -0.014 },
    { t: 0.0, a: 0.047, b: 0.047, cb: -0.016 },
    { t: 0.045, a: 0.043, b: 0.044, cb: -0.018 },
  ];
  skinHead.push([loftY(neckRings, limbSeg, false, false), M(0, 0, 0)]);

  // ears
  for (const s of [-1, 1]) {
    skinHead.push(...ellipsoid(s * 0.0762, 0.101, -0.016, 0.0062, 0.030, 0.021, 0, s * -0.28, s * 0.1, hi));
    skinHead.push(...ellipsoid(s * 0.0794, 0.097, -0.011, 0.0034, 0.018, 0.013, 0, s * -0.28, s * 0.1, false));
  }

  const headSkinGeo = list(skinHead);
  bakeFaceShading(headSkinGeo);
  headParts.push(P(headSkinGeo, "headSkin"));

  const sk = headSkinGeo;
  const fz = (x: number, y: number, tol?: number) => {
    const z = surfaceZ(sk, x, y, tol);
    return z < 0 ? 0.06 : z;
  };

  // nostril wings
  const wings: Part[] = [];
  wings.push(...ellipsoid(0, 0.0658, fz(0, 0.0658) + 0.0006, 0.0076, 0.0074, 0.0056, 0, 0, 0, hi));
  for (const s of [-1, 1]) {
    const wx = s * 0.0138;
    wings.push(...ellipsoid(wx, 0.0528, fz(wx, 0.0528) - 0.0046, 0.0064, 0.0062, 0.0064, 0, 0, 0, hi));
  }
  headParts.push(P(list(wings), "skin"));

  // eyes
  const eyeWhite: Part[] = [];
  const eyeDark: Part[] = [];
  const EYE_Y = 0.1158;
  const EYE_X = 0.0325;
  for (const s of [-1, 1]) {
    const ex = s * EYE_X;
    const sz = fz(ex, EYE_Y);
    eyeWhite.push(...ellipsoid(ex, EYE_Y, sz - 0.0058, 0.0138, 0.0096, 0.0062, 0, 0, 0, false));
    eyeDark.push([IRIS_DISC, M(ex, EYE_Y - 0.0003, sz + 0.0006, 0.0057, 0.0057, 1)]);
    eyeDark.push([PUPIL_DISC, M(ex, EYE_Y - 0.0003, sz + 0.0011, 0.0026, 0.0026, 1)]);
    // nostril slit
    eyeDark.push(...ellipsoid(s * 0.0072, 0.0535, fz(s * 0.0072, 0.0535) - 0.0050, 0.0024, 0.0019, 0.0022, 0, 0, s * 0.35, false));
  }
  headParts.push(P(list(eyeWhite), "eyeWhite"));
  headParts.push(P(list(eyeDark), "eyeDark"));

  // eyelids + lash line
  const lids: Part[] = [];
  for (const s of [-1, 1]) {
    const ex = s * EYE_X;
    const sz = fz(ex, EYE_Y);
    lids.push(...ellipsoid(ex, EYE_Y + 0.0082, sz - 0.0028, 0.0152, 0.0046, 0.0058, -0.24, 0, s * 0.06, hi));
    lids.push(...ellipsoid(ex, EYE_Y - 0.0063, sz - 0.0032, 0.0148, 0.0042, 0.0054, 0.16, 0, s * -0.04, hi));
    if (hi) lids.push(...ellipsoid(ex, EYE_Y + 0.0027, sz - 0.0080, 0.0158, 0.0115, 0.0058, 0, 0, 0, false));
  }
  headParts.push(P(list(lids), "skin"));

  const lash: Part[] = [];
  for (const s of [-1, 1]) {
    const sz = fz(s * EYE_X, EYE_Y);
    lash.push([capsuleGeo(0.0011, 0.023, 5, 1), M(s * EYE_X, EYE_Y + 0.0050, sz - 0.0009, 1, 1, 1, 0, 0, Math.PI / 2 + s * 0.06)]);
  }
  headParts.push(P(list(lash), "eyeDark"));

  // lips – a wide band that curves down at the corners
  const lipParts: Part[] = [];
  const LIP_Y = 0.0355;
  const lz = fz(0, LIP_Y);
  const upper: [number, number][] = [
    [-0.0245, 0.0338],
    [-0.0155, 0.0378],
    [-0.0055, 0.0396],
    [0.0055, 0.0396],
    [0.0155, 0.0378],
    [0.0245, 0.0338],
  ];
  const lower: [number, number][] = [
    [-0.0235, 0.0332],
    [-0.0135, 0.0288],
    [-0.0045, 0.0272],
    [0.0045, 0.0272],
    [0.0135, 0.0288],
    [0.0235, 0.0332],
  ];
  const addLip = (pts: [number, number][], r: number) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[i + 1];
      const z0 = fz(x0, y0) - 0.0006;
      const z1 = fz(x1, y1) - 0.0006;
      lipParts.push(...capsuleBetween(new THREE.Vector3(x0, y0, z0 - 0.0012), new THREE.Vector3(x1, y1, z1 - 0.0012), r));
    }
  };
  addLip(upper, 0.0036);
  addLip(lower, 0.0044);
  headParts.push(P(list(lipParts), "mouth"));

  // mouth opening (animated while talking)
  const mouthGeo = merge([ellipsoid(0, LIP_Y, lz - 0.0012, 0.0205, 0.0060, 0.0038, 0, 0, 0, hi)[0]]);
  headParts.push(P(mouthGeo, "mouthLine" as MatKey));

  /* hair */
  const style = (o.hairStyle ?? "short") as "buzz" | "short" | "bald" | "long";
  if (style !== "bald") {
    const hp: Part[] = [[hairGeometry(hi, variant, style), M(0, 0, 0)]];
    if (style === "long") {
      // hair falling behind the ears and past the nape
      hp.push([loftY([
        { t: 0.09, a: 0.052, b: 0.036, cb: -0.036 },
        { t: 0.02, a: 0.056, b: 0.042, cb: -0.044 },
        { t: -0.07, a: 0.056, b: 0.044, cb: -0.05 },
        { t: -0.15, a: 0.048, b: 0.038, cb: -0.052 },
      ], limbSeg), M(0, 0, 0)]);
    }
    headParts.push(P(list(hp), "hair"));
  }

  /* eyebrows */
  const brows: Part[] = [];
  for (const s of [-1, 1]) {
    const raw: [number, number][] = [
      [0.0115, 0.1330],
      [0.0275, 0.1375],
      [0.0430, 0.1365],
      [0.0555, 0.1312],
    ];
    const pts = raw.map(([x, y]) => new THREE.Vector3(s * x, y, fz(s * x, y) - 0.0008));
    for (let i = 0; i < pts.length - 1; i++) brows.push(...capsuleBetween(pts[i], pts[i + 1], i === 0 ? 0.0038 : 0.0030, 6, 1));
  }
  headParts.push(P(list(brows), "hair"));

  /* beard */
  if (o.beard) {
    const beard = beardGeometry(hi, variant);
    // carved-out mouth opening so the lips stay visible
    const bp = beard.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bp.count; i++) {
      const x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
      const lipZone = Math.exp(-Math.pow(x / 0.022, 2)) * Math.exp(-Math.pow((y - 0.0435) / 0.015, 2)) * (z > 0.05 ? 1 : 0);
      if (lipZone > 0.25) bp.setY(i, y - 0.001);
    }
    bp.needsUpdate = true;
    headParts.push(P(list([[beard, M(0, 0, 0)]]), "hair"));
    headParts.push(P(list([[capsuleGeo(0.0050, 0.030, 6, 2), M(0, LIP_Y + 0.0128, lz - 0.0018, 1, 1, 0.55, 0, 0, Math.PI / 2)]]), "hair"));
  }

  /* ---------------- arms ---------------- */
  const sleeveRings: Ring[] = [
    { t: 0.02, a: 0.04, b: 0.042, sq: 1 },
    { t: -0.02, a: 0.049, b: 0.05, sq: 1 },
    { t: -0.09, a: 0.0475, b: 0.0485, sq: 1 },
    { t: -0.19, a: 0.0425, b: 0.0435, sq: 1 },
    { t: -0.285, a: 0.0385, b: 0.0395, sq: 1 },
  ];
  const armParts: PartList[] = [];
  armParts.push(P(list(ellipsoid(-0.004, -0.012, 0, 0.05, 0.078, 0.054, 0, 0, 0.06, hi)), "shirt"));
  if (guard) {
    armParts.push(P(loftY(sleeveRings, limbSeg, false, false), "shirt"));
    // cuff
    armParts.push(P(loftY([{ t: -0.283, a: 0.0405, b: 0.0415 }, { t: -0.3, a: 0.0405, b: 0.0415 }], limbSeg), "shirt"));
  } else {
    // short sleeve, rolled cuff
    const shortSleeve: Ring[] = [
      { t: 0.02, a: 0.04, b: 0.042, sq: 1 },
      { t: -0.02, a: 0.049, b: 0.05, sq: 1 },
      { t: -0.095, a: 0.049, b: 0.05, sq: 1 },
    ];
    armParts.push(P(loftY(shortSleeve, limbSeg, false, false), "shirt"));
    armParts.push(P(loftY([{ t: -0.093, a: 0.0545, b: 0.0555 }, { t: -0.112, a: 0.053, b: 0.054 }], limbSeg), "shirt"));
  }

  /* forearm + hand */
  const foreParts: PartList[] = [];
  const foreRings: Ring[] = [
    { t: 0.0, a: 0.039, b: 0.04, sq: 1 },
    { t: -0.04, a: 0.0415, b: 0.0435, sq: 1 },
    { t: -0.1, a: 0.0355, b: 0.037, sq: 1 },
    { t: -0.17, a: 0.0285, b: 0.03, sq: 1 },
    { t: -0.24, a: 0.0235, b: 0.026, sq: 1 },
    { t: -0.265, a: 0.0225, b: 0.026, sq: 1 },
  ];
  if (guard) {
    // long sleeve down to the wrist
    const sleeveFore: Ring[] = [
      { t: 0.005, a: 0.042, b: 0.043, sq: 1 },
      { t: -0.06, a: 0.038, b: 0.039, sq: 1 },
      { t: -0.17, a: 0.030, b: 0.0315, sq: 1 },
      { t: -0.25, a: 0.0255, b: 0.028, sq: 1 },
    ];
    foreParts.push(P(loftY(sleeveFore, limbSeg, false, false), "shirt"));
    foreParts.push(P(loftY([{ t: -0.248, a: 0.0265, b: 0.029 }, { t: -0.262, a: 0.0255, b: 0.028 }], limbSeg), "shirt"));
  } else {
    foreParts.push(P(loftY(foreRings, limbSeg, true, false), "skin"));
  }

  // elbow joint filler (keeps the joint closed when the arm bends)
  foreParts.push(P(list(ellipsoid(0, -0.004, 0, 0.0385, 0.04, 0.04, 0, 0, 0, hi)), guard ? "shirt" : "skin"));

  // hand: palm + fingers + thumb, built around the wrist at y = -0.265
  const handParts: Part[] = [];
  const wristY = -0.265;
  const fingerSegments = hi ? 2 : 1;
  const palmRings: Ring[] = [
    { t: wristY, a: 0.0225, b: 0.026, sq: 0.9 },
    { t: wristY - 0.012, a: 0.028, b: 0.017, sq: 0.8 },
    { t: wristY - 0.055, a: 0.036, b: 0.016, sq: 0.75 },
    { t: wristY - 0.082, a: 0.038, b: 0.0145, sq: 0.75 },
    { t: wristY - 0.093, a: 0.034, b: 0.013, sq: 0.8 },
  ];
  handParts.push([loftY(palmRings, hi ? 14 : 10, true, true), M(0, 0, 0)]);
  // fingers
  const fingerX = [-0.0235, -0.008, 0.008, 0.0235];
  const fingerLen = [0.055, 0.062, 0.06, 0.048];
  for (let f = 0; f < 4; f++) {
    const x = fingerX[f];
    const base = new THREE.Vector3(x, wristY - 0.088, 0.0);
    const mid = new THREE.Vector3(x * 1.05, wristY - 0.088 - fingerLen[f] * 0.55, 0.004);
    const tip = new THREE.Vector3(x * 1.1, wristY - 0.088 - fingerLen[f], 0.012);
    if (fingerSegments === 2) {
      handParts.push(...capsuleBetween(base, mid, 0.0072));
      handParts.push(...capsuleBetween(mid, tip, 0.0063));
    } else {
      handParts.push(...capsuleBetween(base, tip, 0.0068));
    }
  }
  // thumb
  handParts.push(...capsuleBetween(new THREE.Vector3(-0.03, wristY - 0.03, 0.008), new THREE.Vector3(-0.042, wristY - 0.062, 0.024), 0.0088));
  handParts.push(...capsuleBetween(new THREE.Vector3(-0.042, wristY - 0.062, 0.024), new THREE.Vector3(-0.046, wristY - 0.085, 0.033), 0.0074));
  foreParts.push(P(list(handParts), "skin"));

  /* ---------------- legs ---------------- */
  const thighRings: Ring[] = [
    { t: 0.055, a: 0.088, b: 0.093, sq: 0.95 },
    { t: 0.0, a: 0.085, b: 0.09, sq: 0.95 },
    { t: -0.1, a: 0.079, b: 0.083, sq: 0.95 },
    { t: -0.22, a: 0.069, b: 0.073, sq: 1 },
    { t: -0.34, a: 0.060, b: 0.063, sq: 1 },
    { t: -0.42, a: 0.056, b: 0.058, sq: 1 },
    { t: -0.44, a: 0.054, b: 0.056, sq: 1 },
  ];
  const thighParts: PartList[] = [P(loftY(thighRings, limbSeg, true, false), "pants")];
  // baggy fabric folds
  thighParts.push(P(loftY([
    { t: -0.16, a: 0.073, b: 0.077, sq: 0.95 },
    { t: -0.2, a: 0.075, b: 0.079, sq: 0.95 },
  ], limbSeg), "pants"));

  const shinRings: Ring[] = [
    { t: 0.01, a: 0.0535, b: 0.0555, sq: 1 },
    { t: -0.05, a: 0.056, b: 0.058, sq: 1, cb: -0.004 },
    { t: -0.13, a: 0.05, b: 0.052, sq: 1, cb: -0.003 },
    { t: -0.24, a: 0.04, b: 0.043, sq: 1 },
    { t: -0.36, a: 0.032, b: 0.036, sq: 1 },
    { t: -0.43, a: 0.03, b: 0.034, sq: 1 },
  ];
  const shinParts: PartList[] = [P(loftY(shinRings, limbSeg, false, false), "pants")];
  shinParts.push(P(list(ellipsoid(0, 0.002, 0, 0.0545, 0.0555, 0.056, 0, 0, 0, hi)), "pants"));

  /* boot / sneaker */
  const footParts: PartList[] = [];
  const footY = -0.43; // ankle
  const upperRings: Ring[] = [
    { t: -0.088, a: 0.030, b: 0.026, ca: 0, cb: footY - 0.048, sq: 1 },
    { t: -0.06, a: 0.038, b: 0.040, ca: 0, cb: footY - 0.032, sq: 1 },
    { t: -0.01, a: 0.044, b: 0.046, ca: 0, cb: footY - 0.024, sq: 1 },
    { t: 0.05, a: 0.047, b: 0.040, ca: 0.001, cb: footY - 0.030, sq: 0.9 },
    { t: 0.11, a: 0.048, b: 0.030, ca: 0.002, cb: footY - 0.040, sq: 0.9 },
    { t: 0.165, a: 0.044, b: 0.022, ca: 0.003, cb: footY - 0.046, sq: 0.9 },
    { t: 0.196, a: 0.031, b: 0.014, ca: 0.004, cb: footY - 0.050, sq: 1 },
  ];
  // rings are lofted along +z with (a = x radius, b = y radius)
  footParts.push(P(loft(upperRings, "z", limbSeg, true, true), "shoe"));
  // ankle shaft (boots only)
  if (guard) {
    footParts.push(P(loftY([
      { t: footY + 0.055, a: 0.036, b: 0.04, cb: 0.004 },
      { t: footY - 0.02, a: 0.039, b: 0.042, cb: 0.002 },
    ], limbSeg, true, false), "shoe"));
  } else {
    // low sneaker collar
    footParts.push(P(loftY([
      { t: footY + 0.02, a: 0.033, b: 0.036, cb: 0.0 },
      { t: footY - 0.015, a: 0.038, b: 0.04, cb: 0.0 },
    ], limbSeg, true, false), "shoe"));
  }
  // sole
  footParts.push(P(loft([
    { t: -0.092, a: 0.032, b: 0.011, cb: footY - 0.058 },
    { t: -0.05, a: 0.042, b: 0.012, cb: footY - 0.058 },
    { t: 0.05, a: 0.049, b: 0.012, cb: footY - 0.060 },
    { t: 0.13, a: 0.049, b: 0.012, cb: footY - 0.061 },
    { t: 0.19, a: 0.040, b: 0.011, cb: footY - 0.058 },
    { t: 0.203, a: 0.028, b: 0.008, cb: footY - 0.054 },
  ], "z", limbSeg, true, true), "sole"));
  // laces / strap detail
  if (!guard) {
    footParts.push(P(loft([
      { t: 0.0, a: 0.043, b: 0.012, cb: footY - 0.03 },
      { t: 0.05, a: 0.044, b: 0.01, cb: footY - 0.038 },
    ], "z", 10, true, true), "sole"));
  }

  const rig: Rig = {
    torso: torsoParts,
    head: headParts,
    arm: armParts,
    armM: [],
    forearm: foreParts,
    forearmM: [],
    thigh: thighParts,
    thighM: [],
    shin: shinParts,
    shinM: [],
    foot: footParts,
    footM: [],
  };
  // mirrored side
  const mirrorList = (parts: PartList[]) => parts.map((p) => P(mirrorX(p.geo), p.mat));
  const uvScale: Record<string, number> = {
    skin: 7, headSkin: 6, shirt: 5, pants: 5, collar: 5, shoe: 3, sole: 3, hair: 3, mouth: 4, patch: 4, gear: 4, metal: 1,
  };
  for (const list of [rig.torso, rig.head, rig.arm, rig.armM, rig.forearm, rig.forearmM, rig.thigh, rig.thighM, rig.shin, rig.shinM, rig.foot, rig.footM]) {
    rigTrim(list);
    for (const part of list) tileUV(part.geo, uvScale[part.mat] ?? 1);
  }
  rig.armM = mirrorList(armParts);
  rig.forearmM = mirrorList(foreParts);
  rig.thighM = mirrorList(thighParts);
  rig.shinM = mirrorList(shinParts);
  rig.footM = mirrorList(footParts);
  return rig;
}

/** tile a geometry's UVs so fine fabric / skin detail reads at body scale */
function tileUV(geo: THREE.BufferGeometry, k: number) {
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute | undefined;
  if (!uv) return;
  const a = uv.array as unknown as number[];
  for (let i = 0; i < a.length; i++) a[i] *= k;
  uv.needsUpdate = true;
}

/** remove any degenerate geometry produced by single-ring lofts */
function rigTrim(parts: PartList[]) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const idx = parts[i].geo.getIndex();
    if (!idx || idx.count === 0) parts.splice(i, 1);
  }
}

function rigFor(o: PersonOpts): Rig {
  const key = `${o.kind}|${o.hairStyle ?? "short"}|${o.beard ? 1 : 0}|${o.top ?? "-"}|${o.pants ?? "-"}|${o.detail}|${o.variant ?? 0}`;
  let r = RIG_CACHE.get(key);
  if (!r) {
    r = buildRig(o);
    RIG_CACHE.set(key, r);
  }
  return r;
}

/* ------------------------------------------------------------------ */
/*  Person                                                             */
/* ------------------------------------------------------------------ */

export class Person {
  root = new THREE.Group();
  body = new THREE.Group();
  torso = new THREE.Group();
  headP = new THREE.Group();
  legL = new THREE.Group();
  legR = new THREE.Group();
  kneeL = new THREE.Group();
  kneeR = new THREE.Group();
  armL = new THREE.Group();
  armR = new THREE.Group();
  elbowL = new THREE.Group();
  elbowR = new THREE.Group();
  mouth: THREE.Mesh | null = null;
  blob: THREE.Mesh;

  kind: "inmate" | "guard";
  heading = 0;
  headingTarget: number | null = null;
  speed = 1.1;
  curSpeed = 0;
  phase = Math.random() * 6;
  talking = false;
  lookTarget: THREE.Vector3 | null = null;
  onStep?: (p: Person, jingle: boolean) => void;

  targets: Waypoint[] = [];
  loop = false;
  idx = 0;
  waiting = 0;
  private resolvers: (() => void)[] = [];

  private cur: Joints = { ...BASE };
  private tgt: Joints = { ...BASE };
  private poseName: Pose = "stand";
  private idleLook = { yaw: 0, pitch: 0, t: 0, ty: 0, tp: 0 };
  private breathe = Math.random() * 6;
  private lastSin = 0;
  private seed = Math.random() * 100;

  constructor(assets: Assets, o: PersonOpts) {
    this.kind = o.kind;
    const guard = o.kind === "guard";
    const skinCol = o.skin ?? 0xe0ac86;
    const tex = (assets as unknown as { tex?: Partial<Assets["tex"]> }).tex ?? {};
    const skinTex = (tex.skin as THREE.Texture | undefined) ?? null;
    const skinBump = (tex.skinBump as THREE.Texture | undefined) ?? null;
    const clothTex = (tex.cloth as THREE.Texture | undefined) ?? null;
    const clothBump = (tex.clothBump as THREE.Texture | undefined) ?? null;

    const skin = stdMat(skinCol, 0.62, 0, skinTex, skinBump, 0.012);
    const hairCol = o.hair ?? 0x1c1511;
    const hair = stdMat(hairCol, 0.85);
    const eyeWhite = stdMat(0xdcd7cd, 0.24);
    const eyeDark = stdMat(0x241a12, 0.18);
    const mouthMat = stdMat(0xa06a60, 0.52);
    const mouthLine = stdMat(0x4a2320, 0.5);

    const uni = (mat: THREE.Material) => mat as THREE.MeshStandardMaterial;
    let shirtMat = guard ? uni(assets.m.uniformGuard) : uni(assets.m.uniformInmate);
    let pantsMat = guard ? uni(assets.m.pantsGuard) : uni(assets.m.uniformInmate);
    if (!guard) {
      if (o.top === "white") shirtMat = stdMat(0xdedcd4, 0.92, 0, clothTex, clothBump, 0.006);
      if (o.top === "grey") shirtMat = stdMat(0x6f747c, 0.92, 0, clothTex, clothBump, 0.006);
      if (o.pants === "grey") pantsMat = stdMat(0x555a63, 0.92, 0, clothTex, clothBump, 0.006);
      if (o.pants === "jeans") pantsMat = stdMat(0x2b3f61, 0.88, 0, clothTex, clothBump, 0.006);
    }
    const shoeMat = guard ? stdMat(0x14161a, 0.55) : stdMat(0xd6d4cb, 0.8, 0, clothTex, null, 0);
    const soleMat = guard ? stdMat(0x0a0b0d, 0.75) : stdMat(0x8e8d88, 0.85);
    const gearMat = stdMat(0x101114, 0.6);
    const metalMat = stdMat(0xb9a05a, 0.32, 0.9);
    const collarMat = stdMat(0xe8e7e0, 0.85, 0, clothTex, clothBump, 0.004);
    const patchMat = stdMat(0xcfd3da, 0.8);

    const headSkin = stdMat(skinCol, 0.62, 0, skinTex, skinBump, 0.012).clone();
    headSkin.vertexColors = true;

    const mats: Record<MatKey, THREE.Material> = {
      shirt: shirtMat,
      headSkin,
      pants: pantsMat,
      shoe: shoeMat,
      sole: soleMat,
      skin,
      hair,
      eyeWhite,
      eyeDark,
      mouth: mouthMat,
      gear: gearMat,
      metal: metalMat,
      collar: collarMat,
      patch: patchMat,
      ["mouthLine" as MatKey]: mouthLine,
    };

    const rig = rigFor(o);
    const H = o.height ?? 1;
    const build = o.build ?? 1;

    this.root.add(this.body);
    this.body.add(this.torso);
    this.torso.position.set(0, HIP_Y + 0.065, 0);

    const add = (parts: PartList[], parent: THREE.Object3D) => {
      for (const part of parts) {
        const mesh = new THREE.Mesh(part.geo, mats[part.mat] ?? skin);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        parent.add(mesh);
        if (part.mat === ("mouthLine" as MatKey)) {
          this.mouth = mesh;
          mesh.scale.y = 0.22;
        }
      }
    };

    add(rig.torso, this.torso);
    add(rig.head, this.headP);
    this.headP.position.set(0, 0.55, 0);
    this.torso.add(this.headP);

    // arms
    const mkArm = (arm: THREE.Group, elbow: THREE.Group, parts: PartList[], fore: PartList[], side: number) => {
      arm.position.set(side * SHOULDER_X * build, SHOULDER_Y - 0.026, 0);
      this.torso.add(arm);
      add(parts, arm);
      elbow.position.set(0, -UARM, 0);
      arm.add(elbow);
      add(fore, elbow);
    };
    mkArm(this.armR, this.elbowR, rig.arm, rig.forearm, 1);
    mkArm(this.armL, this.elbowL, rig.armM, rig.forearmM, -1);

    // legs
    const mkLeg = (leg: THREE.Group, knee: THREE.Group, thigh: PartList[], shin: PartList[], foot: PartList[], side: number) => {
      leg.position.set(side * HIP_X * build, -0.06, 0);
      this.torso.add(leg);
      add(thigh, leg);
      knee.position.set(0, -THIGH, 0);
      leg.add(knee);
      add(shin, knee);
      add(foot, knee);
    };
    mkLeg(this.legR, this.kneeR, rig.thigh, rig.shin, rig.foot, 1);
    mkLeg(this.legL, this.kneeL, rig.thighM, rig.shinM, rig.footM, -1);

    this.root.scale.set(H * (build > 1.05 ? 1.03 : build < 0.97 ? 0.98 : 1), H, H);

    // contact shadow
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), assets.m.blob);
    this.blob.rotation.x = -Math.PI / 2;
    this.blob.position.y = 0.012;
    this.blob.scale.setScalar(0.95);
    this.blob.renderOrder = 1;
    this.root.add(this.blob);
  }

  setPosition(x: number, y: number, z: number, heading = 0) {
    this.root.position.set(x, y, z);
    this.heading = heading;
    this.root.rotation.y = heading;
  }

  setPose(p: Pose, instant = false) {
    this.poseName = p;
    this.tgt = { ...BASE, ...POSES[p] };
    if (instant) this.cur = { ...this.tgt };
  }
  get pose() {
    return this.poseName;
  }

  setPath(wps: Waypoint[], loop = true) {
    this.targets = wps;
    this.loop = loop;
    this.idx = 0;
  }

  /** one-shot walk; resolves when finished */
  walk(wps: Waypoint[], speed?: number): Promise<void> {
    if (speed) this.speed = speed;
    this.loop = false;
    this.targets = wps;
    this.idx = 0;
    return new Promise((res) => this.resolvers.push(res));
  }

  /** stop moving immediately (used when a cutscene is skipped) */
  halt() {
    this.targets = [];
    this.waiting = 0;
    this.idx = 0;
    this.curSpeed = 0;
    this.finishRoute();
  }

  face(angle: number) {
    this.headingTarget = angle;
  }

  faceToward(x: number, z: number) {
    this.headingTarget = Math.atan2(x - this.root.position.x, z - this.root.position.z);
  }

  private finishRoute() {
    const r = this.resolvers;
    this.resolvers = [];
    r.forEach((f) => f());
  }

  update(dt: number, time: number) {
    const pos = this.root.position;
    // ----- route following
    let moving = false;
    let wantSpeed = 0;
    let remaining = 99;
    if (this.waiting > 0) {
      this.waiting -= dt;
    } else if (this.targets.length && this.idx < this.targets.length) {
      const wp = this.targets[this.idx];
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.1) {
        this.waiting = wp.wait ?? 0;
        if (wp.face !== undefined) this.headingTarget = wp.face;
        if (wp.pose) this.setPose(wp.pose);
        this.idx++;
        if (this.idx >= this.targets.length) {
          if (this.loop) this.idx = 0;
          else {
            this.targets = [];
            this.finishRoute();
          }
        }
      } else {
        const want = Math.atan2(dx, dz);
        let diff = want - this.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.heading += diff * Math.min(1, dt * 7);
        wantSpeed = (wp.speed ?? this.speed) * (Math.abs(diff) > 1.0 ? 0.1 : 1);
        moving = true;
        remaining = dist;
        this.headingTarget = null;
      }
    }
    this.curSpeed += (wantSpeed - this.curSpeed) * Math.min(1, dt * 5);
    if (moving && this.curSpeed > 0.02) {
      const step = Math.min(this.curSpeed * dt, remaining);
      pos.x += Math.sin(this.heading) * step;
      pos.z += Math.cos(this.heading) * step;
    }
    if (!moving && this.headingTarget !== null) {
      let diff = this.headingTarget - this.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.heading += diff * Math.min(1, dt * 5);
    }
    this.root.rotation.y = this.heading;

    // ----- pose blending
    const k = 1 - Math.exp(-dt * 6);
    const c = this.cur as unknown as Record<string, number>;
    const t = this.tgt as unknown as Record<string, number>;
    for (const key in c) c[key] += (t[key] - c[key]) * k;

    const walk = Math.min(1, this.curSpeed / 1.2);
    const j = this.cur;
    this.phase += dt * this.curSpeed * 4.4;
    const s = Math.sin(this.phase);
    const co = Math.cos(this.phase);
    const stand = this.poseName === "stand" || this.poseName === "pockets" || this.poseName === "crossed" ? 1 : 0.0;
    const wA = walk * (stand > 0 ? 1 : 0.0);

    // step events
    if (wA > 0.3 && Math.sign(s) !== Math.sign(this.lastSin) && this.onStep) {
      this.onStep(this, this.kind === "guard" && Math.random() < 0.6);
    }
    this.lastSin = s;

    this.breathe += dt * 1.6;
    const br = Math.sin(this.breathe) * 0.012;
    this.body.position.y = j.rootY + Math.abs(co) * 0.018 * wA;
    this.body.rotation.x = j.bodyX;
    this.torso.rotation.x = j.torsoX + br + wA * 0.05;
    this.torso.rotation.y = s * 0.075 * wA;

    const swing = 0.5 * wA;
    this.legL.rotation.x = j.hipL - s * swing;
    this.legR.rotation.x = j.hipR + s * swing;
    this.kneeL.rotation.x = j.kneeL + Math.max(0, co) * 0.95 * wA;
    this.kneeR.rotation.x = j.kneeR + Math.max(0, -co) * 0.95 * wA;
    this.legL.rotation.z = 0.02;
    this.legR.rotation.z = -0.02;

    const armSw = 0.45 * wA;
    this.armL.rotation.x = j.shL + s * armSw;
    this.armR.rotation.x = j.shR - s * armSw;
    this.armL.rotation.z = j.shLz + Math.abs(s) * 0.02 * wA;
    this.armR.rotation.z = j.shRz - Math.abs(s) * 0.02 * wA;
    this.elbowL.rotation.x = j.elL - wA * 0.28 - Math.max(0, -s) * 0.34 * wA;
    this.elbowR.rotation.x = j.elR - wA * 0.28 - Math.max(0, s) * 0.34 * wA;

    // ----- head: look at target or wander
    let yaw = 0;
    let pitch = 0;
    if (this.lookTarget) {
      const hx = this.lookTarget.x - pos.x;
      const hz = this.lookTarget.z - pos.z;
      let a = Math.atan2(hx, hz) - this.heading;
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      yaw = Math.max(-1.1, Math.min(1.1, a));
      const hd = Math.hypot(hx, hz);
      pitch = Math.max(-0.5, Math.min(0.5, Math.atan2(pos.y + 1.62 - this.lookTarget.y, Math.max(0.3, hd))));
    } else {
      const il = this.idleLook;
      il.t -= dt;
      if (il.t <= 0) {
        il.t = 2 + Math.random() * 4;
        il.ty = (Math.random() - 0.5) * 1.1;
        il.tp = (Math.random() - 0.4) * 0.25;
      }
      il.yaw += (il.ty - il.yaw) * Math.min(1, dt * 2);
      il.pitch += (il.tp - il.pitch) * Math.min(1, dt * 2);
      yaw = il.yaw;
      pitch = il.pitch;
    }
    let talkNod = 0;
    if (this.talking) {
      talkNod = Math.sin(time * 5.3 + this.seed) * 0.04 + Math.sin(time * 2.1) * 0.03;
      yaw += Math.sin(time * 1.3) * 0.06;
      if (this.mouth) {
        const open = Math.max(0, Math.sin(time * 17 + this.seed) * Math.sin(time * 6.3));
        const sy = 0.22 + open * 1.5;
        this.mouth.scale.y += (sy - this.mouth.scale.y) * Math.min(1, dt * 22);
      }
    } else if (this.mouth) {
      this.mouth.scale.y += (0.22 - this.mouth.scale.y) * Math.min(1, dt * 12);
    }
    this.headP.rotation.y += (yaw - this.headP.rotation.y) * Math.min(1, dt * 6);
    this.headP.rotation.x += (pitch + j.headX + talkNod - this.headP.rotation.x) * Math.min(1, dt * 6);
  }
}
