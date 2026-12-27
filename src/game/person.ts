import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Assets } from "./assets";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export type Pose = "stand" | "sit" | "sitCards" | "sitWrite" | "bars" | "pockets" | "crossed" | "lie" | "lean" | "rail" | "phone";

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
}

interface Joints {
  hipL: number; hipR: number; kneeL: number; kneeR: number;
  shL: number; shR: number; shLz: number; shRz: number; elL: number; elR: number;
  torsoX: number; headX: number; rootY: number; bodyX: number;
}

const BASE: Joints = {
  hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, shL: 0, shR: 0, shLz: 0.07, shRz: -0.07, elL: -0.12, elR: -0.12,
  torsoX: 0, headX: 0, rootY: 0, bodyX: 0,
};

const POSES: Record<Pose, Partial<Joints>> = {
  stand: {},
  pockets: { shL: 0.15, shR: 0.15, elL: -0.7, elR: -0.7, shLz: 0.25, shRz: -0.25 },
  crossed: { shL: -0.75, shR: -0.75, elL: -2.1, elR: -2.1, shLz: -0.35, shRz: 0.35 },
  bars: { shL: -1.15, shR: -1.0, elL: -0.7, elR: -0.8, shLz: 0.05, shRz: -0.05, torsoX: 0.05 },
  rail: { shL: -0.95, shR: -0.95, elL: -1.1, elR: -1.1, torsoX: 0.22, headX: 0.1 },
  lean: { shL: -0.3, shR: 0.1, elL: -0.5, elR: -1.7, torsoX: -0.08, hipL: -0.08, hipR: 0.1 },
  phone: { shR: -2.3, elR: -1.9, shL: 0.1, elL: -0.5, shRz: -0.25 },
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

const SPHERE = new THREE.SphereGeometry(1, 14, 10);
const SPHERE_HI = new THREE.SphereGeometry(1, 22, 16);
const BOX = new THREE.BoxGeometry(1, 1, 1);
const CYL = new THREE.CylinderGeometry(1, 1, 1, 12, 1, false);
const TORUS = new THREE.TorusGeometry(1, 0.22, 6, 14);
const HAIRCAP = new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, 1.62);

type Part = [THREE.BufferGeometry, THREE.Matrix4];
function merge(parts: Part[]) {
  const geos = parts.map(([g, m]) => {
    const c = g.index ? g.toNonIndexed() : g.clone();
    c.applyMatrix4(m);
    return c;
  });
  const out = mergeGeometries(geos, false)!;
  geos.forEach((g) => g.dispose());
  return out;
}

/** tapered limb hanging down from its pivot */
function limb(len: number, r0: number, r1: number, capTop = true, capBottom = true): Part[] {
  const parts: Part[] = [];
  const cyl = new THREE.CylinderGeometry(r0, r1, len, 10, 1, true);
  parts.push([cyl, M(0, -len / 2, 0)]);
  if (capTop) parts.push([SPHERE, M(0, 0, 0, r0, r0, r0)]);
  if (capBottom) parts.push([SPHERE, M(0, -len, 0, r1, r1, r1)]);
  return parts;
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();
function stdMat(color: number, rough = 0.7, metal = 0): THREE.MeshStandardMaterial {
  const k = `${color}-${rough}-${metal}`;
  let m = matCache.get(k);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
    matCache.set(k, m);
  }
  return m;
}

const HIP_Y = 0.94;
const THIGH = 0.44;
const SHIN = 0.43;
const UARM = 0.3;
const FARM = 0.27;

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
  lowerLip: THREE.Mesh | null = null;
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
  private tmpV = new THREE.Vector3();

  constructor(assets: Assets, o: PersonOpts) {
    this.kind = o.kind;
    const high = o.detail === "high";
    const skinCol = o.skin ?? 0xe0ac86;
    const skin = stdMat(skinCol, 0.55);
    const hairCol = stdMat(o.hair ?? 0x1c1511, 0.8);
    const dark = stdMat(0x120c0a, 0.6);

    const guard = o.kind === "guard";
    let shirtM: THREE.Material = guard ? assets.m.uniformGuard : assets.m.uniformInmate;
    let pantsM: THREE.Material = guard ? assets.m.pantsGuard : assets.m.uniformInmate;
    if (!guard) {
      if (o.top === "white") shirtM = stdMat(0xdad9d2, 0.9);
      if (o.top === "grey") shirtM = stdMat(0x777b82, 0.9);
      if (o.pants === "grey") pantsM = stdMat(0x5b5f68, 0.9);
      if (o.pants === "jeans") pantsM = stdMat(0x2f4468, 0.85);
    }
    const shoeM = guard ? stdMat(0x0f0f10, 0.5) : stdMat(0xd9d8d0, 0.85);
    const sph = high ? SPHERE_HI : SPHERE;

    const build = o.build ?? 1;
    const H = o.height ?? 1;

    this.root.add(this.body);
    this.body.add(this.torso);
    this.torso.position.set(0, HIP_Y, 0);
    this.body.position.set(0, 0, 0);

    const cast = false;
    const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, pos?: [number, number, number]) => {
      const m = new THREE.Mesh(geo, mat);
      if (pos) m.position.set(...pos);
      m.castShadow = cast;
      parent.add(m);
      return m;
    };

    // ---- torso (shirt) + pelvis (pants)
    const torsoParts: Part[] = [
      [sph, M(0, 0.08, 0, 0.152 * build, 0.14, 0.104)],
      [sph, M(0, 0.22, 0, 0.17 * build, 0.17, 0.114)],
      [sph, M(0, 0.37, 0, 0.19 * build, 0.16, 0.12)],
      [sph, M(0.205 * build, 0.435, 0, 0.066, 0.066, 0.066)],
      [sph, M(-0.205 * build, 0.435, 0, 0.066, 0.066, 0.066)],
      [CYL, M(0, 0.47, 0, 0.1, 0.05, 0.085)],
    ];
    addMesh(merge(torsoParts), shirtM, this.torso);
    const pelvis: Part[] = [
      [sph, M(0, -0.03, 0, 0.165 * build, 0.125, 0.118)],
      [sph, M(-0.088 * build, -0.1, 0, 0.09, 0.1, 0.095)],
      [sph, M(0.088 * build, -0.1, 0, 0.09, 0.1, 0.095)],
    ];
    addMesh(merge(pelvis), pantsM, this.torso);

    // ---- belt & gear (guard) or collar (inmate)
    if (guard) {
      const gear: Part[] = [
        [CYL, M(0, 0.035, 0, 0.162 * build, 0.026, 0.112)],
        [BOX, M(0.17 * build, 0.0, 0.03, 0.05, 0.1, 0.07)],
        [BOX, M(-0.165 * build, 0.0, 0.05, 0.045, 0.12, 0.06)],
        [BOX, M(0.08, 0.0, 0.095, 0.06, 0.09, 0.04)],
        [BOX, M(-0.1, 0.395, 0.095, 0.045, 0.08, 0.03)],
        [BOX, M(0.2 * build, -0.07, 0.0, 0.03, 0.26, 0.04)],
      ];
      addMesh(merge(gear), stdMat(0x0b0b0c, 0.55), this.torso);
      const metal: Part[] = [
        [BOX, M(0.1, 0.36, 0.118, 0.032, 0.04, 0.006)],
        [TORUS, M(-0.17 * build, -0.06, 0.1, 0.03, 0.03, 0.03)],
        [BOX, M(-0.17 * build, -0.1, 0.1, 0.012, 0.03, 0.008)],
        [BOX, M(0.0, 0.035, 0.113, 0.022, 0.018, 0.006)],
      ];
      addMesh(merge(metal), stdMat(0xc8a64a, 0.3, 0.9), this.torso);
      // tie-less collar patch
      addMesh(merge([[BOX, M(0, 0.45, 0.07, 0.07, 0.02, 0.03)]]), stdMat(0xe9e9ef, 0.8), this.torso);
    } else {
      // white collar of undershirt
      addMesh(merge([[CYL, M(0, 0.48, 0.0, 0.065, 0.03, 0.06)]]), stdMat(0xe8e6de, 0.9), this.torso);
    }

    // ---- head
    this.headP.position.set(0, 0.55, 0);
    this.torso.add(this.headP);
    const headParts: Part[] = [
      [sph, M(0, 0.1, 0, 0.092, 0.115, 0.1)],
      [sph, M(0, 0.045, 0.012, 0.074, 0.07, 0.082)],
      [sph, M(0, 0.083, 0.098, 0.014, 0.027, 0.022, 0.25)],
      [sph, M(0.091, 0.095, -0.005, 0.012, 0.03, 0.02)],
      [sph, M(-0.091, 0.095, -0.005, 0.012, 0.03, 0.02)],
      [CYL, M(0, -0.03, 0, 0.047, 0.07, 0.047)],
    ];
    addMesh(merge(headParts), skin, this.headP);
    const face: Part[] = [
      [BOX, M(0.036, 0.133, 0.092, 0.034, 0.007, 0.01, 0, 0, 0.08)],
      [BOX, M(-0.036, 0.133, 0.092, 0.034, 0.007, 0.01, 0, 0, -0.08)],
    ];
    if (!high) {
      face.push([SPHERE, M(0.036, 0.108, 0.089, 0.0095, 0.0095, 0.006)]);
      face.push([SPHERE, M(-0.036, 0.108, 0.089, 0.0095, 0.0095, 0.006)]);
      face.push([BOX, M(0, 0.047, 0.089, 0.04, 0.004, 0.004)]);
    }
    addMesh(merge(face), dark, this.headP);
    if (high) {
      // detailed eyes + animated mouth for close-up characters
      const white = stdMat(0xf2f0ea, 0.3);
      const iris = stdMat(0x3a2a1c, 0.25);
      for (const sx of [-1, 1]) {
        addMesh(SPHERE_HI, white, this.headP, [sx * 0.036, 0.108, 0.087]).scale.set(0.0135, 0.0092, 0.0075);
        addMesh(SPHERE, iris, this.headP, [sx * 0.036, 0.108, 0.0935]).scale.set(0.0062, 0.0062, 0.003);
      }
      this.mouth = addMesh(BOX, stdMat(0x3a1210, 0.6), this.headP, [0, 0.047, 0.09]);
      this.mouth.scale.set(0.038, 0.004, 0.004);
      // eyelids, lips, stubble, eye sockets
      const lidMat = stdMat(skinCol, 0.55);
      for (const sx of [-1, 1]) {
        const lid = addMesh(SPHERE, lidMat, this.headP, [sx * 0.036, 0.1165, 0.0885]);
        lid.scale.set(0.0152, 0.0075, 0.0095);
        lid.rotation.x = -0.25;
        const sock = addMesh(SPHERE, stdMat(new THREE.Color(skinCol).multiplyScalar(0.72).getHex(), 0.7), this.headP, [sx * 0.036, 0.102, 0.0855]);
        sock.scale.set(0.019, 0.013, 0.008);
      }
      const lipMat = stdMat(new THREE.Color(skinCol).lerp(new THREE.Color(0x8a3d3a), 0.45).getHex(), 0.4);
      addMesh(SPHERE, lipMat, this.headP, [0, 0.0535, 0.0905]).scale.set(0.02, 0.005, 0.007);
      this.lowerLip = addMesh(SPHERE, lipMat, this.headP, [0, 0.0405, 0.0905]);
      this.lowerLip.scale.set(0.017, 0.0048, 0.0065);

    }
    // hair
    const style = o.hairStyle ?? "short";
    if (style !== "bald") {
      const hp: Part[] = [];
      const k = style === "buzz" ? 1.012 : style === "long" ? 1.07 : 1.045;
      hp.push([HAIRCAP, M(0, 0.103, -0.004, 0.092 * k, 0.117 * k, 0.101 * k, -0.45)]);
      if (style !== "buzz") hp.push([sph, M(0, 0.07, -0.03, 0.088, 0.085, 0.082)]);
      if (style === "long") hp.push([sph, M(0, 0.0, -0.05, 0.09, 0.14, 0.06)]);
      addMesh(merge(hp), hairCol, this.headP);
    }
    if (o.beard) {
      const bg = new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 1.15, 1.7);
      addMesh(merge([[bg, M(0, 0.05, 0.01, 0.079, 0.074, 0.088)]]), hairCol, this.headP);
    }

    // ---- arms
    const shoulderY = 0.44;
    const mkArm = (arm: THREE.Group, elbow: THREE.Group, side: number) => {
      arm.position.set(side * 0.215 * build, shoulderY, 0);
      this.torso.add(arm);
      addMesh(merge(limb(UARM, 0.055, 0.047)), shirtM, arm);
      elbow.position.set(0, -UARM, 0);
      arm.add(elbow);
      const fa = limb(FARM, 0.042, 0.032, false, true);
      fa.push([sph, M(0, -FARM - 0.05, 0.005, 0.034, 0.06, 0.022)]);
      addMesh(merge(fa), skin, elbow);
    };
    mkArm(this.armL, this.elbowL, 1);
    mkArm(this.armR, this.elbowR, -1);

    // ---- legs
    const mkLeg = (leg: THREE.Group, knee: THREE.Group, side: number) => {
      leg.position.set(side * 0.095 * build, 0, 0);
      leg.position.y = -0.0;
      this.torso.add(leg);
      leg.position.set(side * 0.095 * build, -0.06, 0);
      addMesh(merge(limb(THIGH, 0.088, 0.062, false, true)), pantsM, leg);
      knee.position.set(0, -THIGH, 0);
      leg.add(knee);
      addMesh(merge(limb(SHIN, 0.058, 0.04, false, true)), pantsM, knee);
      const shoe: Part[] = [
        [sph, M(0, -SHIN - 0.035, 0.05, 0.048, 0.04, 0.115)],
        [sph, M(0, -SHIN - 0.03, -0.01, 0.045, 0.045, 0.06)],
      ];
      addMesh(merge(shoe), shoeM, knee);
    };
    mkLeg(this.legL, this.kneeL, 1);
    mkLeg(this.legR, this.kneeR, -1);
    // torso pivot at hip height; legs hang from just below (pelvis offset) => shift so feet reach the floor
    // legs total: 0.06 + THIGH + SHIN + foot(0.075) = 1.005 vs hip 0.94 -> tiny scale fix
    this.torso.position.y = HIP_Y + 0.065;

    this.root.scale.set(H * (build > 1.05 ? 1.0 : 1), H, H);

    // blob shadow
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), assets.m.blob);
    this.blob.rotation.x = -Math.PI / 2;
    this.blob.position.y = 0.012;
    this.blob.scale.setScalar(0.95);
    this.blob.renderOrder = 1;
    this.root.add(this.blob);
    this.blob.matrixAutoUpdate = true;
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
    this.torso.rotation.y = s * 0.07 * wA;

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
    this.armL.rotation.z = j.shLz;
    this.armR.rotation.z = j.shRz;
    this.elbowL.rotation.x = j.elL - wA * 0.25 - Math.max(0, -s) * 0.3 * wA;
    this.elbowR.rotation.x = j.elR - wA * 0.25 - Math.max(0, s) * 0.3 * wA;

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
        this.mouth.scale.y = 0.004 + open * 0.022;
        if (this.lowerLip) this.lowerLip.position.y = 0.0405 - open * 0.014;
      }
    } else if (this.mouth) {
      this.mouth.scale.y += (0.004 - this.mouth.scale.y) * Math.min(1, dt * 12);
    }
    this.headP.rotation.y += (yaw - this.headP.rotation.y) * Math.min(1, dt * 6);
    this.headP.rotation.x += (pitch + j.headX + talkNod - this.headP.rotation.x) * Math.min(1, dt * 6);

    this.tmpV.set(0, 0, 0);
  }
}
