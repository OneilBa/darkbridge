import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Assets } from "./assets";

/**
 * First-person arms for the wall job.
 *
 * Built from capsules/ellipsoids (never boxes — boxes read as blocky), with the
 * elbow as the pivot at the bottom of the frame. Hands alternate: one drives
 * into the wall while the other drags down, so there is a strike every half
 * cycle and the debris pour keeps a rhythm.
 *
 * The palm faces -Z (into the wall) so we see the back of the hands, which is
 * what you would actually see while clawing at a wall.
 */

const armMat = new WeakMap<Assets, THREE.MeshStandardMaterial>();

function handGeometry(seed: number): THREE.BufferGeometry {
  const rnd = mulberry(seed);
  const parts: THREE.BufferGeometry[] = [];
  const push = (
    g: THREE.BufferGeometry,
    x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0,
    sx = 1, sy = 1, sz = 1,
  ) => {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
      new THREE.Vector3(sx, sy, sz),
    );
    g.applyMatrix4(m);
    parts.push(g);
  };
  const cap = (r: number, len: number, seg = 10) => new THREE.CapsuleGeometry(r, len, 3, seg);
  const ball = (r: number, seg = 12) => new THREE.SphereGeometry(r, seg, Math.floor(seg * 0.7));

  /* ------------------------------ forearm ------------------------------ */
  // elbow (origin) -> wrist (y = 0.31); slightly flattened front-to-back
  push(cap(0.049, 0.24, 12), 0, 0.15, 0, 0, 0, 0, 1.06, 1, 0.86);
  push(ball(0.052), 0, 0.29, 0, 0, 0, 0, 1.0, 0.85, 0.9); // wrist
  push(ball(0.055), 0, 0.025, 0.004, 0, 0, 0, 1.15, 0.9, 0.95); // elbow knob
  // a hint of tendon down the back of the hand
  push(cap(0.008, 0.2, 8), 0, 0.2, 0.033, 0, 0, 0, 1, 1, 0.6);

  /* ------------------------------- palm -------------------------------- */
  const WY = 0.345;
  push(ball(0.05), 0, WY + 0.005, -0.002, 0, 0, 0, 0.98, 1.05, 0.62); // palm mass
  push(ball(0.036), 0, WY + 0.05, -0.006, 0, 0, 0, 1.16, 0.92, 0.62); // knuckle bed
  // thenar (thumb muscle) on the inner side
  push(ball(0.026), -0.036, WY + 0.02, -0.012, 0, 0, 0.5, 0.9, 1.4, 0.75);

  /* ------------------------------ fingers ------------------------------ */
  const fingers = [
    { x: -0.026, len: [0.031, 0.024, 0.017], r: 0.0105, splay: -0.09, curl: 0.02 },
    { x: -0.007, len: [0.034, 0.027, 0.019], r: 0.011, splay: -0.03, curl: 0.0 },
    { x: 0.012, len: [0.032, 0.026, 0.018], r: 0.0105, splay: 0.03, curl: 0.02 },
    { x: 0.031, len: [0.026, 0.02, 0.015], r: 0.0095, splay: 0.09, curl: 0.05 },
  ];
  for (const f of fingers) {
    // knuckle
    push(ball(f.r * 1.35, 10), f.x, WY + 0.088, -0.004, 0, 0, 0, 1.1, 1, 0.95);
    let px = f.x;
    let py = WY + 0.095;
    let pz = -0.004;
    let ang = 0.5 + f.curl;
    for (let s = 0; s < 3; s++) {
      ang += s === 0 ? 0 : 0.62 + s * 0.12;
      const len = f.len[s];
      const dir = new THREE.Vector3(Math.sin(f.splay), Math.cos(ang), -Math.sin(ang)).normalize();
      const cx = px + dir.x * len * 0.5;
      const cy = py + dir.y * len * 0.5;
      const cz = pz + dir.z * len * 0.5;
      push(
        cap(f.r * (1 - s * 0.11), len * 0.92, 8),
        cx, cy, cz,
        Math.atan2(-dir.z, dir.y), 0, Math.atan2(dir.x, dir.y),
        1, 1, 0.92,
      );
      px += dir.x * len;
      py += dir.y * len;
      pz += dir.z * len;
    }
    // nail plate on the last segment
    push(ball(f.r * 0.7, 8), px - 0.001, py + 0.002, pz - f.r * 0.55, 0, 0, 0, 1.1, 1, 0.4);
  }

  /* ------------------------------- thumb ------------------------------- */
  {
    const base = new THREE.Vector3(-0.045, WY + 0.008, -0.014);
    push(ball(0.016, 10), base.x, base.y, base.z, 0, 0, 0.3, 1.1, 1.2, 0.9);
    const segs = [
      { len: 0.03, ang: 0.95, out: -0.72 },
      { len: 0.024, ang: 1.35, out: -0.5 },
    ];
    let p = base.clone();
    for (const s of segs) {
      const dir = new THREE.Vector3(Math.sin(s.out), Math.cos(s.ang) * 0.75 + 0.35, -Math.sin(s.ang) * 0.9).normalize();
      const c = p.clone().addScaledVector(dir, s.len * 0.5);
      push(
        cap(0.0125, s.len * 0.9, 8),
        c.x, c.y, c.z,
        Math.atan2(-dir.z, dir.y), 0, Math.atan2(dir.x, dir.y),
        1, 1, 0.94,
      );
      p = p.clone().addScaledVector(dir, s.len);
    }
  }

  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error("hand merge failed");
  merged.computeVertexNormals();
  // knock the fingers around a hair so the two hands are not identical
  const pos = merged.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, pos.getX(i) + (rnd() - 0.5) * 0.0012);
    pos.setY(i, pos.getY(i) + (rnd() - 0.5) * 0.0012);
  }
  pos.needsUpdate = true;
  parts.forEach((g) => g.dispose());
  return merged;
}

interface Arm {
  root: THREE.Group;
  hand: THREE.Mesh;
  base: THREE.Vector3;
  roll: number;
  offset: number;
}

export class FirstPersonHands {
  readonly group = new THREE.Group();
  private arms: Arm[] = [];
  private mat: THREE.MeshStandardMaterial;
  private level = 0; // 0..1 ease in/out of view
  private cycle = 0;
  private grind = 0;
  private reachScale = 1;
  onHit?: (power: number) => void;
  onGrind?: () => void;

  constructor(A: Assets) {
    let mat = armMat.get(A);
    if (!mat) {
      const skin = new THREE.MeshStandardMaterial({
        color: 0xd9a582,
        roughness: 0.66,
        metalness: 0,
        map: A.tex.skin,
        bumpMap: A.tex.skinBump,
        bumpScale: 0.01,
        side: THREE.DoubleSide,
      });
      armMat.set(A, skin);
      mat = skin;
    }
    this.mat = mat;

    const geoR = handGeometry(0x51a2);
    const geoL = handGeometry(0x77c1);
    for (const side of [1, -1]) {
      const root = new THREE.Group();
      const hand = new THREE.Mesh(side > 0 ? geoR : geoL, this.mat);
      hand.castShadow = false;
      hand.receiveShadow = true;
      hand.frustumCulled = false;
      // mirror the left hand about x so both thumbs point inward
      hand.scale.x = side;
      root.add(hand);
      root.visible = false;
      this.group.add(root);
      this.arms.push({
        root,
        hand,
        base: new THREE.Vector3(0.205 * side, -0.35, -0.05),
        roll: 0.16 * side,
        offset: side > 0 ? 0 : 0.5,
      });
    }
    this.group.renderOrder = 10;
    // a touch under 1:1 keeps the fists from swallowing the screen at 0.8 m
    this.group.scale.setScalar(0.86);
  }

  setVisible(v: boolean) {
    this.group.visible = v;
  }

  /** 0..1 — pull the swing in when the player is standing right on the wall */
  setReach(k: number) {
    this.reachScale = Math.max(0.35, Math.min(1, k));
  }

  /** chalky wall dust gradually coats the skin */
  setGrime(p: number) {
    const c = new THREE.Color(0xd9a582).lerp(new THREE.Color(0xb9b2a4), Math.min(1, p * 1.1));
    this.mat.color.copy(c);
    this.mat.roughness = 0.66 + p * 0.24;
  }

  /**
   * @param dt seconds
   * @param digging 0..1 how committed the player is right now
   */
  update(dt: number, digging: number) {
    const want = digging > 0.1 ? 1 : 0;
    this.level += (want - this.level) * Math.min(1, dt * (want ? 7 : 5));
    const vis = this.level > 0.02;
    for (const a of this.arms) {
      a.root.visible = vis;
      if (!vis) continue;
      const ph = (this.cycle + a.offset) % 1;

      // --- swing curve -------------------------------------------------
      // 0.00-0.34 wind up, 0.34-0.52 drive in, 0.52-0.74 drag down, rest: recover
      let reach = 0;
      let drag = 0;
      let lift = 0;
      if (ph < 0.34) {
        const k = ph / 0.34;
        lift = Math.sin(k * Math.PI) * 0.5;
        reach = -0.18 * Math.sin(k * Math.PI);
      } else if (ph < 0.52) {
        const k = (ph - 0.34) / 0.18;
        reach = -0.18 + 1.18 * (k * k);
        lift = 0.5 * (1 - k);
      } else if (ph < 0.74) {
        const k = (ph - 0.52) / 0.22;
        reach = 1 + 0.12 * Math.sin(k * Math.PI);
        drag = k * k;
      } else {
        const k = (ph - 0.74) / 0.26;
        const e = 1 - k;
        reach = e * e;
        drag = e * e;
      }

      const b = a.base;
      const rs = this.reachScale;
      a.root.position.set(
        b.x - 0.02 * drag,
        b.y + this.level * 0.055 + lift * 0.05 - drag * 0.115,
        b.z - reach * 0.42 * rs + drag * 0.02 * rs,
      );
      a.root.rotation.set(
        -1.02 + reach * 0.1 + drag * 0.26,
        -0.3 * Math.sign(b.x) * (1 - drag * 0.3),
        a.roll - drag * 0.12,
      );
      // wrist snap on contact
      const hit = Math.max(0, 1 - Math.abs(ph - 0.52) / 0.06);
      a.hand.rotation.x = -0.34 + drag * 0.34 - hit * 0.22;
      a.hand.position.z = -0.005 + drag * 0.012;
    }

    /* ------------------------- strike / grit audio ------------------------ */
    const step = (dt / 0.62) * Math.min(1, this.level + 0.22);
    const prev = this.cycle;
    this.cycle = (this.cycle + step) % 1;
    if (digging > 0.1) {
      for (const off of [0, 0.5]) {
        const p0 = (prev + off) % 1;
        const p1 = (this.cycle + off) % 1;
        // phase 0.52 is the moment the fingers bite into the wall
        const crossed = p1 >= p0 ? p0 < 0.52 && p1 >= 0.52 : p0 < 0.52 || p1 >= 0.52;
        if (crossed) this.onHit?.(1);
      }
      this.grind -= dt;
      if (this.grind < 0) {
        this.grind = 0.16 + Math.random() * 0.12;
        this.onGrind?.();
      }
    }
  }
}

function mulberry(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
