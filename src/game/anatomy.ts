import * as THREE from "three";

/**
 * Anatomical body surfaces.
 *
 * Everything here is a parametric skin: a stack of cross-section rings (hips →
 * waist → ribs → chest → shoulders, or shoulder → elbow, hip → knee …) with a
 * muscle field layered on top as a radial offset. Pecs, the abdominals, the
 * obliques, the lats, the spine channel, the deltoid cap, biceps/triceps, the
 * forearm mass and the calves are all bumps in that field, so the silhouette
 * reads as a body instead of a tube.
 *
 * Clothing is built from the *same* surface with a small outward offset, which
 * is why the chest and shoulders show through the uniform.
 */

/* ----------------------------- helpers ----------------------------- */

const g = (v: number, c: number, s: number) => Math.exp(-((v - c) * (v - c)) / (2 * s * s));
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
/** smooth 0..1 ramp between a and b */
const ramp = (a: number, b: number, v: number) => {
  const k = clamp((v - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};

export interface Key {
  /** height along the axis */
  y: number;
  /** half-size on x */
  a: number;
  /** half-size on z */
  b: number;
  /** centre offset on x (limbs drift off-axis the way real ones do) */
  ca?: number;
  /** centre offset on z */
  cb?: number;
  /** superellipse exponent (1 = ellipse, 0.85 = slightly boxy) */
  sq?: number;
}

/** monotone-ish cubic interpolation through the key rings */
function profile(keys: Key[], y: number): Required<Key> {
  const n = keys.length;
  if (y <= keys[0].y) {
    const k = keys[0];
    return { y: k.y, a: k.a, b: k.b, cb: k.cb ?? 0, ca: k.ca ?? 0, sq: k.sq ?? 1 };
  }
  if (y >= keys[n - 1].y) {
    const k = keys[n - 1];
    return { y: k.y, a: k.a, b: k.b, cb: k.cb ?? 0, ca: k.ca ?? 0, sq: k.sq ?? 1 };
  }
  let i = 0;
  while (i < n - 2 && keys[i + 1].y < y) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const t = (y - k0.y) / (k1.y - k0.y);
  const s = t * t * (3 - 2 * t);
  const pick = (f: (k: Key) => number) => f(k0) + (f(k1) - f(k0)) * s;
  return {
    y,
    a: pick((k) => k.a),
    b: pick((k) => k.b),
    cb: pick((k) => k.cb ?? 0),
    ca: pick((k) => k.ca ?? 0),
    sq: pick((k) => k.sq ?? 1),
  };
}

function ringPoint(k: Required<Key>, ang: number): [number, number] {
  const e = k.sq;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const x = Math.sign(c) * Math.pow(Math.abs(c), e) * k.a;
  const z = Math.sign(s) * Math.pow(Math.abs(s), e) * k.b;
  return [x, z];
}

export interface SurfaceOpts {
  steps: number;
  segs: number;
  /** limit the shell to an arc of this width (radians); default is a full ring */
  arc?: number;
  /** where the arc starts */
  arcStart?: number;
  /** start/end height on the axis (defaults to the key range) */
  from?: number;
  to?: number;
  capStart?: boolean;
  capEnd?: boolean;
  /** radial offset in metres, positive pushes the surface outward */
  mod?: (y: number, ang: number) => number;
  /** multiply every vertex (used to build garments from the same field) */
  scale?: number;
}

/** build the lofted skin of a body section */
export function surface(rawKeys: Key[], o: SurfaceOpts): THREE.BufferGeometry {
  // rings are authored top-down or bottom-up; the sampler wants ascending y
  const keys = [...rawKeys].sort((p, q) => p.y - q.y);
  const y0 = o.from ?? keys[0].y;
  const y1 = o.to ?? keys[keys.length - 1].y;
  const segs = o.segs;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const twoPi = Math.PI * 2;
  const arc = o.arc ?? twoPi;
  const arcStart = o.arcStart ?? 0;
  const closed = arc >= twoPi - 1e-4;
  const cols = closed ? segs : segs + 1;
  /** a limb authored top-down needs its triangles flipped to face outward */
  const up = y1 > y0;

  for (let i = 0; i <= o.steps; i++) {
    const y = y0 + ((y1 - y0) * i) / o.steps;
    const k = profile(keys, y);
    for (let j = 0; j < cols; j++) {
      const ang = arcStart + (j / segs) * arc;
      let [x, z] = ringPoint(k, ang);
      if (o.mod) {
        const d = o.mod(y, ang);
        if (d !== 0) {
          const nx = x / (k.a * k.a);
          const nz = z / (k.b * k.b);
          const nl = Math.hypot(nx, nz) || 1;
          x += (nx / nl) * d;
          z += (nz / nl) * d;
        }
      }
      z += k.cb;
      x += k.ca;
      const sc = o.scale ?? 1;
      pos.push(x * sc, y, z * sc);
      uv.push(j / segs, i / o.steps);
    }
  }
  for (let i = 0; i < o.steps; i++) {
    for (let j = 0; j < (closed ? segs : segs); j++) {
      const a = i * cols + j;
      const b = i * cols + (closed ? (j + 1) % segs : j + 1);
      const c = (i + 1) * cols + j;
      const d = (i + 1) * cols + (closed ? (j + 1) % segs : j + 1);
      idx.push(a, c, b, b, c, d);
    }
  }

  const cap = (y: number, flip: boolean) => {
    const k = profile(keys, y);
    const base = pos.length / 3;
    pos.push(k.ca, y, k.cb);
    uv.push(0.5, flip ? 1 : 0);
    for (let j = 0; j < segs; j++) {
      const ang = (j / segs) * twoPi;
      const [x, z] = ringPoint(k, ang);
      const sc = o.scale ?? 1;
      pos.push((x + k.ca) * sc, y, z + k.cb);
      uv.push(j / segs, flip ? 1 : 0);
    }
    for (let j = 0; j < segs; j++) {
      const a = base + 1 + j;
      const b = base + 1 + ((j + 1) % segs);
      if (flip) idx.push(base, b, a);
      else idx.push(base, a, b);
    }
  };
  if (!up) {
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
  }
  // caps face away from the surface along the travel direction
  if (o.capStart) cap(y0, !up);
  if (o.capEnd) cap(y1, up);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------ torso ------------------------------ */

export interface Shape {
  /** how heavy the frame is: 1 = average, 1.15 = big, 0.85 = wiry */
  build: number;
  /** extra belt line */
  belly: number;
  /** 0..1 how defined the muscles are (guards are fitter than the crowd) */
  muscle: number;
  /** silhouette variant, 0..2 */
  variant: number;
}

const TORSO_KEYS = (s: Shape): Key[] => {
  const b = s.build;
  const belly = s.belly;
  const wide = s.variant === 0 ? 1.02 : s.variant === 2 ? 0.98 : 1;
  return [
    { y: -0.145, a: 0.104 * b, b: 0.076 * b, sq: 0.86 },
    { y: -0.1, a: 0.119 * b, b: 0.086 * b, sq: 0.88 },
    { y: -0.04, a: 0.128 * b * belly, b: 0.091 * b * belly, sq: 0.88 },
    { y: 0.02, a: 0.124 * b * belly, b: 0.09 * b * belly, sq: 0.88, cb: 0.002 },
    { y: 0.09, a: 0.124 * b * belly, b: 0.091 * b * belly, sq: 0.88, cb: 0.003 },
    { y: 0.17, a: 0.132 * b, b: 0.094 * b, sq: 0.86, cb: 0.004 },
    { y: 0.25, a: 0.142 * b, b: 0.098 * b, sq: 0.84, cb: 0.003 },
    { y: 0.32, a: 0.15 * b * wide, b: 0.099 * b, sq: 0.8 },
    { y: 0.385, a: 0.154 * b * wide, b: 0.098 * b, sq: 0.82 },
    { y: 0.43, a: 0.152 * b * wide, b: 0.092 * b, sq: 0.86 },
    { y: 0.462, a: 0.138 * b, b: 0.085 * b, sq: 0.92 },
    { y: 0.485, a: 0.116 * b, b: 0.08 * b, sq: 1 },
    { y: 0.505, a: 0.094 * b, b: 0.074 * b, sq: 1 },
  ];
};

/**
 * Muscle field for the trunk. `ang` = 0 is the right side, PI/2 the front,
 * PI the left, 3PI/2 the back.
 *
 * Muscles are built as *plates*: a flat-topped mass with a rounded rim, which
 * is what reads as anatomy, plus creases where neighbouring masses meet.
 */
export function torsoMuscle(y: number, ang: number, s: Shape): number {
  const m = 0.5 + 0.5 * clamp(s.muscle, 0, 1);
  const front = Math.sin(ang); // +1 front, -1 back
  const back = -front;
  const side = Math.abs(Math.cos(ang));
  let d = 0;
  // a plate: 1 inside the rectangle centred on (ac, yc), rounded rim
  const plate = (v: number, c: number, w: number) => {
    const k = clamp(1 - Math.abs(v - c) / w, 0, 1);
    return k * k * (3 - 2 * k);
  };
  const bump = (ac: number, yc: number, aw: number, yw: number, amp: number) =>
    plate(ang, ac, aw) * plate(y, yc, yw) * amp;
  const mirror = (dw: number, ac: number, yc: number, aw: number, yw: number, amp: number) =>
    bump(Math.PI / 2 - dw + ac, yc, aw, yw, amp) + bump(Math.PI / 2 + dw + ac, yc, aw, yw, amp);

  /* --- pectorals: two hard-edged plates either side of the sternum --- */
  d += mirror(0.4, 0, 0.35, 0.36, 0.1, 0.019 * m);
  // the shelf under each pec is a crease, not a slope
  d += mirror(0.4, 0, 0.262, 0.34, 0.042, -0.007 * m);
  // sternum channel between the plates
  d += bump(Math.PI / 2, 0.34, 0.1, 0.11, -0.007 * m);
  // collarbone ridge above the pecs
  d += mirror(0.62, 0.06, 0.415, 0.3, 0.016, 0.005);

  /* --- abdominals: three rows of paired blocks --- */
  for (let r = 0; r < 3; r++) {
    const yc = 0.115 + r * 0.062;
    d += mirror(0.2, 0, yc, 0.19, 0.038, 0.008 * m);
    // the crease under each row
    d += bump(Math.PI / 2, yc - 0.034, 0.42, 0.016, -0.004 * m);
  }
  // linea alba down the middle
  d += bump(Math.PI / 2, 0.15, 0.06, 0.15, -0.005 * m);
  // navel
  d += bump(Math.PI / 2, 0.045, 0.05, 0.02, -0.006);

  /* --- obliques, and the serratus fingers above them --- */
  d += mirror(0.8, 0, 0.14, 0.24, 0.1, 0.009 * m);
  for (let i = 0; i < 3; i++) {
    d += mirror(0.95 + i * 0.1, 0, 0.2 + i * 0.05, 0.14, 0.028, 0.004 * m);
  }

  /* --- lats: the V that widens the back under the arms --- */
  d += mirror(1.55, 0, 0.3, 0.44, 0.14, 0.016 * m);
  // erector ridges either side of the spine
  d += mirror(Math.PI - 0.45, 0, 0.26, 0.26, 0.22, 0.006 * m);
  // spine channel
  d += bump(-Math.PI / 2, 0.26, 0.1, 0.24, -0.006 * m);

  /* --- trapezius sweeping out of the neck --- */
  d += (g(back, 0.7, 0.45) + g(side, 0.75, 0.4) * 0.45) * ramp(0.39, 0.47, y) * 0.015 * m;
  d += g(back, 0.95, 0.22) * ramp(0.38, 0.47, y) * 0.01 * m;
  // the dip between the shoulder blades
  d += bump(-Math.PI / 2, 0.4, 0.2, 0.06, -0.006 * m);
  return d;
}

/** the trunk, either bare skin or a garment shell built on the same field */
export function torsoSurface(s: Shape, detail: "high" | "low", kind: "skin" | "shirt"): THREE.BufferGeometry {
  const hi = detail === "high";
  const keys = TORSO_KEYS(s);
  const damp = kind === "shirt" ? 0.68 : 1;
  const grow = kind === "shirt" ? 0.014 : 0;
  return surface(keys, {
    steps: hi ? 56 : 22,
    segs: hi ? 46 : 18,
    from: -0.15,
    to: keys[keys.length - 1].y,
    capStart: false,
    capEnd: true,
    mod: (y, ang) => torsoMuscle(y, ang, s) * damp + grow,
  });
}

/** a band of the trunk shell between two heights (collar, belt, hem) */
export function torsoBand(
  s: Shape, y0: number, y1: number, grow: number, detail: "high" | "low",
  arc?: number, arcStart?: number,
): THREE.BufferGeometry {
  const hi = detail === "high";
  const keys = TORSO_KEYS(s);
  return surface(keys, {
    steps: hi ? 14 : 7,
    segs: hi ? 48 : 24,
    from: y0,
    to: y1,
    arc, arcStart,
    mod: (y, ang) => torsoMuscle(y, ang, s) * 0.68 + grow,
  });
}

/** exact point on the dressed trunk, for badges / pockets / plackets */
export function torsoPoint(s: Shape, y: number, ang: number, grow = 0): [number, number] {
  const keys = TORSO_KEYS(s);
  const k = profile(keys, y);
  const [x0, z0] = ringPoint(k, ang);
  const d = torsoMuscle(y, ang, s) * 0.68 + grow;
  const nx = x0 / (k.a * k.a);
  const nz = z0 / (k.b * k.b);
  const nl = Math.hypot(nx, nz) || 1;
  return [x0 + (nx / nl) * d, z0 + (nz / nl) * d + k.cb];
}

/* --------------------------- neck + throat ------------------------- */

export function neckSurface(detail: "high" | "low", grow = 0): THREE.BufferGeometry {
  const hi = detail === "high";
  const keys: Key[] = [
    { y: -0.17, a: 0.088 + grow, b: 0.082 + grow, cb: -0.008, sq: 0.95 },
    { y: -0.12, a: 0.079 + grow, b: 0.073 + grow, cb: -0.011, sq: 0.95 },
    { y: -0.07, a: 0.074 + grow, b: 0.069 + grow, cb: -0.014, sq: 0.95 },
    { y: -0.02, a: 0.051 + grow, b: 0.05 + grow, cb: -0.017, sq: 0.95 },
    { y: 0.03, a: 0.045 + grow, b: 0.046 + grow, cb: -0.018, sq: 0.95 },
    { y: 0.05, a: 0.042 + grow, b: 0.044 + grow, cb: -0.019, sq: 1 },
  ];
  return surface(keys, {
    steps: hi ? 20 : 10,
    segs: hi ? 22 : 12,
    mod: (y, ang) => {
      const front = Math.sin(ang);
      const side = Math.abs(Math.cos(ang));
      // sternocleidomastoids: two cords from behind the ear to the notch
      let d = -g(front, 0.55, 0.5) * ramp(-0.13, -0.02, y) * 0.0035;
      d += g(front, 0.94, 0.22) * ramp(-0.12, 0.0, y) * 0.0055; // throat / larynx
      // trapezius sweeping up the back of the neck
      d += g(-front, 0.75, 0.45) * (1 - ramp(-0.05, 0.03, y)) * 0.016;
      d += g(side, 0.8, 0.4) * ramp(-0.14, 0.03, y) * 0.006;
      return d;
    },
  });
}

/* ------------------------------- arms ------------------------------ */

export interface LimbOpts {
  detail: "high" | "low";
  kind: "skin" | "cloth";
  muscle: number;
  build: number;
  /** cut the surface short (used for sleeves) */
  from?: number;
  to?: number;
  /** override the fabric thickness */
  grow?: number;
}

/** upper arm: shoulder at y = 0, elbow at y = -len */
export function upperArmSurface(o: LimbOpts, len: number): THREE.BufferGeometry {
  const hi = o.detail === "high";
  const b = o.build;
  const grow = o.grow ?? (o.kind === "cloth" ? 0.0105 : 0);
  const keys: Key[] = [
    { y: 0.05, a: 0.032 * b + grow, b: 0.034 * b + grow, sq: 1 },
    { y: 0.032, a: 0.044 * b + grow, b: 0.046 * b + grow, sq: 0.96, ca: 0.001 },
    { y: 0.008, a: 0.051 * b + grow, b: 0.053 * b + grow, sq: 0.95, ca: 0.002 },
    { y: -0.03, a: 0.051 * b + grow, b: 0.053 * b + grow, sq: 0.95, ca: 0.005 },
    { y: -0.1, a: 0.047 * b + grow, b: 0.05 * b + grow, sq: 0.96, ca: 0.009 },
    { y: -0.17, a: 0.042 * b + grow, b: 0.045 * b + grow, sq: 0.98, ca: 0.013 },
    { y: -0.24, a: 0.036 * b + grow, b: 0.039 * b + grow, sq: 1, ca: 0.018 },
    { y: -len + 0.01, a: 0.034 * b + grow, b: 0.037 * b + grow, sq: 1, ca: 0.02 },
    { y: -len - 0.01, a: 0.033 * b + grow, b: 0.036 * b + grow, sq: 1, ca: 0.021 },
  ];
  if (o.kind === "cloth") keys.push({ y: 0.075, a: 0.006, b: 0.007, sq: 1 });
  const m = 0.5 + 0.5 * clamp(o.muscle, 0, 1);
  const damp = o.kind === "cloth" ? 0.72 : 1;
  return surface(keys, {
    steps: hi ? 26 : 11,
    segs: hi ? 22 : 12,
    from: o.from ?? 0.053,
    to: o.to ?? -len - 0.02,
    capStart: false,
    mod: (y, ang) => {
      const front = Math.sin(ang);
      const outer = Math.cos(ang);
      let d = 0;
      // deltoid cap: bulges over the outside of the shoulder
      d += (g(y, -0.01, 0.045) * (0.5 + 0.5 * outer)) * 0.011 * m;
      // biceps
      d += g(front, 1, 0.55) * g(y, -0.1, 0.055) * 0.0105 * m;
      // triceps, a flatter mass at the back
      d += g(front, -1, 0.6) * g(y, -0.11, 0.075) * 0.0085 * m;
      // the hollow between them at the sides
      d -= g(Math.abs(outer), 1, 0.35) * g(y, -0.14, 0.06) * 0.0025;
      return d * damp;
    },
  });
}

/** forearm: elbow at y = 0, wrist at y = -len */
export function forearmSurface(o: LimbOpts, len: number): THREE.BufferGeometry {
  const hi = o.detail === "high";
  const b = o.build;
  const grow = o.grow ?? (o.kind === "cloth" ? 0.011 : 0);
  const keys: Key[] = [
    { y: 0.02, a: 0.036 * b + grow, b: 0.038 * b + grow, sq: 0.98, ca: 0.02 },
    { y: -0.02, a: 0.04 * b + grow, b: 0.042 * b + grow, sq: 0.96, ca: 0.021 },
    { y: -0.06, a: 0.04 * b + grow, b: 0.041 * b + grow, sq: 0.95, ca: 0.022 },
    { y: -0.12, a: 0.035 * b + grow, b: 0.037 * b + grow, sq: 0.96, ca: 0.024 },
    { y: -0.19, a: 0.03 * b + grow, b: 0.032 * b + grow, sq: 1, ca: 0.026 },
    { y: -len + 0.01, a: 0.0265 * b + grow, b: 0.029 * b + grow, sq: 1, ca: 0.027 },
    { y: -len - 0.008, a: 0.0255 * b + grow, b: 0.028 * b + grow, sq: 1, ca: 0.028 },
  ];
  const m = 0.5 + 0.5 * clamp(o.muscle, 0, 1);
  const damp = o.kind === "cloth" ? 0.72 : 1;
  return surface(keys, {
    steps: hi ? 22 : 10,
    segs: hi ? 20 : 12,
    from: o.from ?? 0.03,
    to: o.to ?? -len - 0.015,
    capStart: true,
    mod: (y, ang) => {
      const front = Math.sin(ang);
      const outer = Math.abs(Math.cos(ang));
      let d = 0;
      // brachioradialis / flexor mass just below the elbow
      d += g(y, -0.05, 0.055) * (0.35 + 0.65 * outer) * 0.0085 * m;
      d += g(front, 0.85, 0.6) * g(y, -0.045, 0.05) * 0.004 * m;
      // the flat plane of the ulna on the little-finger side
      d -= g(front, -0.7, 0.5) * g(y, -0.1, 0.07) * 0.002;
      // wrist tendons stand out near the joint
      d += g(y, -len + 0.03, 0.03) * (0.4 + 0.6 * front) * 0.0022;
      return d * damp;
    },
  });
}

/* ------------------------------- legs ------------------------------ */

/** thigh: hip at y = 0, knee at y = -len */
export function thighSurface(o: LimbOpts, len: number): THREE.BufferGeometry {
  const hi = o.detail === "high";
  const b = o.build;
  const grow = o.grow ?? (o.kind === "cloth" ? 0.017 : 0);
  const keys: Key[] = [
    { y: 0.07, a: 0.072 * b + grow, b: 0.079 * b + grow, sq: 0.92 },
    { y: 0.0, a: 0.076 * b + grow, b: 0.082 * b + grow, sq: 0.92 },
    { y: -0.09, a: 0.074 * b + grow, b: 0.08 * b + grow, sq: 0.94 },
    { y: -0.19, a: 0.068 * b + grow, b: 0.074 * b + grow, sq: 0.96 },
    { y: -0.29, a: 0.06 * b + grow, b: 0.065 * b + grow, sq: 0.98 },
    { y: -0.38, a: 0.053 * b + grow, b: 0.057 * b + grow, sq: 1 },
    { y: -len + 0.01, a: 0.052 * b + grow, b: 0.055 * b + grow, sq: 1 },
    { y: -len - 0.012, a: 0.05 * b + grow, b: 0.053 * b + grow, sq: 1 },
  ];
  const m = 0.5 + 0.5 * clamp(o.muscle, 0, 1);
  const damp = o.kind === "cloth" ? 0.72 : 1;
  return surface(keys, {
    steps: hi ? 22 : 10,
    segs: hi ? 22 : 12,
    from: o.from ?? 0.075,
    to: o.to ?? -len - 0.02,
    capStart: true,
    mod: (y, ang) => {
      const front = Math.sin(ang);
      const inner = -Math.cos(ang);
      let d = 0;
      // quadriceps: the big mass on the front, highest in the middle third
      d += g(front, 1, 0.75) * g(y, -0.12, 0.11) * 0.012 * m;
      // vastus lateralis, the outer sweep
      d += g(-inner, 0.95, 0.5) * g(y, -0.1, 0.1) * 0.007 * m;
      // hamstring
      d += g(front, -1, 0.7) * g(y, -0.09, 0.09) * 0.0075 * m;
      // inner thigh / adductor
      d += g(inner, 0.85, 0.5) * g(y, -0.03, 0.08) * 0.006 * m;
      return d * damp;
    },
  });
}

/** shin: knee at y = 0, ankle at y = -len */
export function shinSurface(o: LimbOpts, len: number): THREE.BufferGeometry {
  const hi = o.detail === "high";
  const b = o.build;
  const grow = o.grow ?? (o.kind === "cloth" ? 0.015 : 0);
  const keys: Key[] = [
    { y: 0.07, a: 0.055 * b + grow, b: 0.057 * b + grow, sq: 0.96 },
    { y: 0.02, a: 0.056 * b + grow, b: 0.059 * b + grow, sq: 0.96 },
    { y: -0.02, a: 0.055 * b + grow, b: 0.058 * b + grow, sq: 0.96, cb: -0.004 },
    { y: -0.08, a: 0.049 * b + grow, b: 0.052 * b + grow, sq: 0.96, cb: -0.005 },
    { y: -0.16, a: 0.042 * b + grow, b: 0.045 * b + grow, sq: 0.98, cb: -0.003 },
    { y: -0.26, a: 0.033 * b + grow, b: 0.036 * b + grow, sq: 1 },
    { y: -0.35, a: 0.028 * b + grow, b: 0.031 * b + grow, sq: 1 },
    { y: -len + 0.01, a: 0.026 * b + grow, b: 0.03 * b + grow, sq: 1 },
    { y: -len - 0.01, a: 0.025 * b + grow, b: 0.029 * b + grow, sq: 1 },
  ];
  const m = 0.5 + 0.5 * clamp(o.muscle, 0, 1);
  const damp = o.kind === "cloth" ? 0.72 : 1;
  return surface(keys, {
    steps: hi ? 20 : 10,
    segs: hi ? 20 : 12,
    from: o.from ?? 0.072,
    to: o.to ?? -len - 0.015,
    capStart: true,
    mod: (y, ang) => {
      const front = Math.sin(ang);
      let d = 0;
      // calf: two heads at the back, tapering into the achilles
      d += g(front, -0.95, 0.7) * g(y, -0.1, 0.065) * 0.014 * m;
      d += g(front, -0.6, 0.35) * g(y, -0.06, 0.05) * 0.004 * m;
      // shin bone ridge down the front
      d += g(front, 1, 0.22) * ramp(-0.22, -0.05, y) * 0.0035;
      // the flat inside of the tibia
      d -= g(front, 0.75, 0.3) * ramp(-0.2, -0.04, y) * 0.002;
      return d * damp;
    },
  });
}

/* ------------------------------- hands ----------------------------- */

/**
 * A relaxed hand hanging from the wrist (wrist at y = 0, fingers toward -y).
 * Palm plate, thenar pad, four fingers with knuckles and nails, and a thumb.
 */
export function handSurface(detail: "high" | "low", mesh: (a: THREE.Vector3, b: THREE.Vector3, r: number) => THREE.BufferGeometry): {
  palm: THREE.BufferGeometry;
  parts: { geo: THREE.BufferGeometry; m: THREE.Matrix4 }[];
} {
  const hi = detail === "high";
  // wrist at y = 0, knuckles at y = -0.095, palm facing -z
  const palm: Key[] = [
    { y: 0.012, a: 0.0245, b: 0.0265, sq: 0.95 },
    { y: -0.008, a: 0.0295, b: 0.0205, sq: 0.85 },
    { y: -0.032, a: 0.0355, b: 0.0175, sq: 0.78 },
    { y: -0.058, a: 0.0395, b: 0.016, sq: 0.74 },
    { y: -0.078, a: 0.0405, b: 0.015, sq: 0.72 },
    { y: -0.088, a: 0.0385, b: 0.0125, sq: 0.8 },
  ];
  const palmGeo = surface(palm, {
    steps: hi ? 14 : 8,
    segs: hi ? 20 : 10,
    capStart: true,
    capEnd: true,
    mod: (y, ang) => {
      const back = -Math.sin(ang);
      const side = Math.abs(Math.cos(ang));
      // knuckles stand proud on the back of the hand, thenar pad on the palm
      let d = g(back, 1, 0.5) * g(y, -0.086, 0.018) * 0.004;
      d += g(Math.sin(ang), 1, 0.75) * g(y, -0.028, 0.03) * 0.0035 * (1 - side * 0.4);
      return d;
    },
  });

  const parts: { geo: THREE.BufferGeometry; m: THREE.Matrix4 }[] = [];
  const id = new THREE.Matrix4();
  const push = (geo: THREE.BufferGeometry) => parts.push({ geo, m: id });
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // four fingers: index .. little, three phalanges with a relaxed curl
  const fx = [-0.0285, -0.0098, 0.0092, 0.0272];
  const flen = [0.076, 0.083, 0.079, 0.063];
  const frad = [0.0081, 0.0084, 0.008, 0.0072];
  for (let f = 0; f < 4; f++) {
    const px = fx[f];
    let p = v(px, -0.076, -0.001);
    let curl = 0.22 + f * 0.02;
    const segN = hi ? 3 : 2;
    const frac = [0.42, 0.33, 0.25];
    for (let sIdx = 0; sIdx < segN; sIdx++) {
      const len = flen[f] * (segN === 3 ? frac[sIdx] : sIdx === 0 ? 0.55 : 0.45);
      curl += sIdx === 0 ? 0 : 0.34;
      const dir = v(Math.sin((f - 1.5) * 0.06), -Math.cos(curl), -Math.sin(curl));
      const q = p.clone().addScaledVector(dir, len);
      const r = frad[f] * (1 - sIdx * 0.13);
      push(mesh(p, q, r));
      // knuckle bump on the first joint
      if (sIdx === 0) push(mesh(p.clone().add(v(0, 0.002, -0.003)), p.clone().add(v(0, 0.002, -0.003)), r * 1.06));
      p = q;
    }
    // fingernail
    push(mesh(p.clone().add(v(0, 0.0015, 0.0015)), p.clone().add(v(0, 0.001, -0.004)), frad[f] * 0.62));
  }

  // thumb: rises from the thenar pad, points down and forward
  {
    const base = v(-0.028, -0.022, 0.007);
    const mid = v(-0.042, -0.058, 0.023);
    const tip = v(-0.044, -0.088, 0.036);
    push(mesh(base, mid, 0.0098));
    push(mesh(mid, tip, 0.008));
    push(mesh(v(-0.026, -0.024, 0.009), v(-0.026, -0.024, 0.009), 0.0128));
    push(mesh(tip.clone().add(v(0, 0.002, -0.002)), tip.clone().add(v(0, 0.002, -0.006)), 0.0052));
  }
  return { palm: palmGeo, parts };
}
