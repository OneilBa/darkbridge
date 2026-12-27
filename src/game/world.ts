import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Assets, labelTexture } from "./assets";
import { AABB, Interactable, wbox, wplane, holePlane, box, cyl, sphere, at, Batch } from "./util";

export const PERIOD = 3.8;
export const HALL_Z = 15;

export interface Hooks {
  notice: (msg: string) => void;
  water: (on: boolean) => void;
  flush: () => void;
  click: () => void;
  rattle: () => void;
  toggleLight: () => void;
  cellDoor: () => void;
}

export interface World {
  group: THREE.Group;
  colliders: AABB[];
  interactables: Interactable[];
  cellLight: THREE.SpotLight;
  hallShadowLights: THREE.SpotLight[];
  doorPivot: THREE.Group;
  lockPos: THREE.Vector3;
  doorPos: THREE.Vector3;
  setDoor: (a: number) => void;
  setCellLight: (level: number) => void;
  update: (dt: number, t: number) => void;
  cellLightLevel: number;
  cellLightOn: boolean;
  pointLights: THREE.PointLight[];
  /** bathroom door: 0 = shut, 1 = swung open into the bathroom */
  bathDoorOpen: number;
  bathDoorPivot: THREE.Group;
  setBathDoor: (open: number) => void;
  /** face of the bathroom back wall the player digs through */
  digWall: { center: THREE.Vector3; normal: THREE.Vector3; width: number; height: number };
  /** cold dinner tray waiting on a mess-hall table */
  trayPos: THREE.Vector3;
}

interface Ctx {
  colliders: AABB[];
  interactables: Interactable[];
  hooks: Hooks;
}

const labelCache = new Map<string, THREE.MeshBasicMaterial>();
function signMat(text: string) {
  let m = labelCache.get(text);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ map: labelTexture([text], 160, 60, { bg: "#d8d6cc", fg: "#161616", border: "#333" }), color: 0xbbbbbb });
    labelCache.set(text, m);
  }
  return m;
}

function mergeBoxes(parts: [number, number, number, number, number, number][]) {
  const geos = parts.map(([w, h, d, x, y, z]) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    return g;
  });
  return mergeGeometries(geos)!;
}

function aoStrip(parent: THREE.Object3D, A: Assets, x: number, y: number, z: number, len: number, width: number, theta: number, ceiling = false, strength = 1) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(len, width), strength === 1 ? A.m.ao : A.m.ao);
  m.rotation.order = "YXZ";
  m.rotation.y = theta;
  m.rotation.x = ceiling ? Math.PI / 2 : -Math.PI / 2;
  m.position.set(x, y, z);
  m.renderOrder = 2;
  parent.add(m);
  return m;
}

/* ================================================================== */
/*  Cell block                                                         */
/* ================================================================== */

function buildBlock(A: Assets, near: boolean, _ctx: Ctx, label: string) {
  const g = new THREE.Group();
  const m = A.m;
  const barB = new Batch(new THREE.CylinderGeometry(0.0115, 0.0115, 1, 6), m.bars);
  const railB = new Batch(new THREE.BoxGeometry(1, 1, 1), m.bars);
  const frameB = new Batch(new THREE.BoxGeometry(1, 1, 1), m.frame);
  const lampB = new Batch(new THREE.BoxGeometry(1, 1, 1), m.lamp);
  const lockB = new Batch(new THREE.BoxGeometry(1, 1, 1), m.steel);

  // ground floor of cells
  const fl = wplane(42.2, 4.6, m.floorCell, 2.4);
  fl.rotation.x = -Math.PI / 2;
  at(g, fl, 0, 0.002, -2.3);

  // structural slabs (floor of tier 2 / catwalk, roof)
  const slabMats = [m.wallHall, m.wallHall, m.floorCell, m.ceiling, m.wallHall, m.wallHall];
  at(g, wbox(42.4, 0.3, 6.4, slabMats, 2.4), 0, 2.85, -1.6);
  at(g, wbox(42.4, 0.3, 4.8, slabMats, 2.4), 0, 5.85, -2.4);
  // fascia above block
  at(g, wbox(44.8, 3.4, 0.2, [m.wallHall, m.wallHall, m.wallHall, m.wallHall, m.wallHall, m.wallHall], 2.4), 0, 7.7, -0.1);
  // end fillers
  for (const sx of [-1, 1]) at(g, wbox(1.2, 9.4, 5.0, m.wallHall, 2.4), sx * 21.5, 4.7, -2.4);
  // perimeter wall behind block
  at(g, wbox(44.8, 9.4, 0.2, m.wallHall, 2.4), 0, 4.7, -4.9);

  for (let tier = 0; tier < 2; tier++) {
    const y0 = tier * 3;
    // dividers
    for (let k = -5; k <= 6; k++) {
      const x = (k - 0.5) * PERIOD;
      at(g, wbox(0.2, 1.2, 4.6, m.wallLow, 2.4, [k * 0.37, 0]), x, y0 + 0.6, -2.3);
      at(g, wbox(0.2, 1.5, 4.6, m.wallUp, 2.4, [k * 0.37, 0.5]), x, y0 + 1.95, -2.3);
    }
    // back wall (with window hole for player's cell)
    const bz = -4.7;
    at(g, wbox(42.4, 1.2, 0.2, m.wallLow, 2.4), 0, y0 + 0.6, bz);
    if (near && tier === 0) {
      // hole x -0.7..0.0, y 1.9..2.4
      const hx0 = -0.72;
      const hx1 = 0.02;
      const L = -21.2;
      const R = 21.2;
      at(g, wbox(hx0 - L, 1.5, 0.2, m.wallUp, 2.4), (L + hx0) / 2, 1.95, bz);
      at(g, wbox(R - hx1, 1.5, 0.2, m.wallUp, 2.4), (R + hx1) / 2, 1.95, bz);
      at(g, wbox(hx1 - hx0, 0.7, 0.2, m.wallUp, 2.4), (hx0 + hx1) / 2, 1.55, bz);
      at(g, wbox(hx1 - hx0, 0.3, 0.2, m.wallUp, 2.4), (hx0 + hx1) / 2, 2.55, bz);
    } else {
      at(g, wbox(42.4, 1.5, 0.2, m.wallUp, 2.4), 0, y0 + 1.95, bz);
    }

    for (let k = -5; k <= 5; k++) {
      const cx = k * PERIOD;
      const isPlayer = near && tier === 0 && k === 0;
      // bars
      for (let i = 0; i < 30; i++) {
        const x = cx - 1.74 + i * 0.12;
        if (isPlayer && x > 0.04 && x < 1.01) barB.add(x, y0 + 2.4, 0, 1, 0.6, 1);
        else barB.add(x, y0 + 1.35, 0, 1, 2.7, 1);
      }
      const rails = [0.1, 0.9, 1.65];
      for (const ry of rails) {
        if (isPlayer) {
          railB.add(cx - 0.875, y0 + ry, 0, 1.85, 0.045, 0.05);
          railB.add(cx + 1.4, y0 + ry, 0, 0.8, 0.045, 0.05);
        } else railB.add(cx, y0 + ry, 0, 3.6, 0.045, 0.05);
      }
      railB.add(cx, y0 + 2.1, 0, 3.6, 0.05, 0.06);
      railB.add(cx, y0 + 2.66, 0, 3.6, 0.07, 0.07);
      railB.add(cx, y0 + 0.02, 0.0, 3.6, 0.06, 0.12);
      // sign
      const num = `${label}-${tier + 1}${String(k + 6).padStart(2, "0")}`;
      const sg = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.16), signMat(num));
      at(g, sg, cx + 0.52, y0 + 2.4, 0.05);
      if (!isPlayer) {
        frameB.add(cx + 0.025, y0 + 1.05, 0, 0.05, 2.1, 0.08);
        frameB.add(cx + 1.025, y0 + 1.05, 0, 0.05, 2.1, 0.08);
        lockB.add(cx + 0.09, y0 + 1.0, 0.05, 0.05, 0.16, 0.06);
        lockB.add(cx + 0.52, y0 + 0.97, 0.03, 0.3, 0.1, 0.03);
        simpleCell(g, A, cx, y0, k + tier * 13 + (near ? 0 : 40), lampB);
      } else {
        frameB.add(cx + 0.025, y0 + 1.05, 0, 0.05, 2.1, 0.09);
        frameB.add(cx + 1.025, y0 + 1.05, 0, 0.05, 2.1, 0.09);
      }
    }
  }

  // catwalk railing + columns
  const topY = 3.0;
  railB.add(0, topY + 1.05, 1.55, 42.4, 0.05, 0.05);
  railB.add(0, topY + 0.55, 1.55, 42.4, 0.035, 0.035);
  railB.add(0, topY + 0.06, 1.55, 42.4, 0.12, 0.03);
  for (let x = -21; x <= 21.01; x += 1.9) railB.add(x, topY + 0.525, 1.55, 0.05, 1.05, 0.05);
  for (let x = -21; x <= 21; x += 0.19) barB.add(x, topY + 0.55, 1.55, 0.9, 1.0, 0.9);
  for (let k = -5; k <= 6; k++) {
    const x = (k - 0.5) * PERIOD;
    const c = box(0.18, 2.7, 0.18, m.frame);
    at(g, c, x, 1.35, 1.5);
  }

  barB.build(g, true);
  railB.build(g, true);
  frameB.build(g, false);
  lampB.build(g, false);
  lockB.build(g, false);

  // block banner
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 1.3),
    new THREE.MeshBasicMaterial({
      map: labelTexture(near ? ["CELL BLOCK C"] : ["CELL BLOCK D"], 900, 130, { bg: "#c9c6b8", fg: "#14213a", border: "#14213a" }),
      color: 0xc0c0c0,
    })
  );
  at(g, banner, near ? -9 : 9, 7.6, 0.02);
  const banner2 = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 0.9),
    new THREE.MeshBasicMaterial({
      map: labelTexture(["BLACKRIDGE CORRECTIONAL FACILITY"], 1400, 100, { bg: "#14213a", fg: "#e8e4d4" }),
      color: 0xb0b0b0,
    })
  );
  at(g, banner2, near ? 9 : -9, 7.6, 0.02);

  return g;
}

/* ---- simple (non-player) cell content ---- */
let bunkFrameGeo: THREE.BufferGeometry | null = null;
let bunkMatGeo: THREE.BufferGeometry | null = null;
let bunkTopGeo: THREE.BufferGeometry | null = null;
let fixtureGeo: THREE.BufferGeometry | null = null;

function simpleCell(g: THREE.Group, A: Assets, cx: number, y0: number, seed: number, lampB: Batch) {
  if (!bunkFrameGeo) {
    bunkFrameGeo = mergeBoxes([
      [0.86, 0.04, 2.05, 0, 0.38, 0],
      [0.86, 0.04, 2.05, 0, 1.38, 0],
      [0.05, 1.95, 0.05, -0.41, 0.975, -1.0],
      [0.05, 1.95, 0.05, 0.41, 0.975, -1.0],
      [0.05, 1.95, 0.05, -0.41, 0.975, 1.0],
      [0.05, 1.95, 0.05, 0.41, 0.975, 1.0],
    ]);
    bunkMatGeo = mergeBoxes([
      [0.82, 0.12, 1.92, 0, 0.46, 0],
      [0.82, 0.12, 1.92, 0, 1.46, 0],
    ]);
    bunkTopGeo = mergeBoxes([
      [0.8, 0.03, 1.1, 0, 0.535, 0.35],
      [0.8, 0.03, 1.1, 0, 1.535, 0.35],
    ]);
    fixtureGeo = mergeBoxes([
      [0.5, 0.42, 0.3, 0, 0.21, 0],
      [0.34, 0.08, 0.26, 0, 0.46, 0.04],
      [0.42, 0.1, 0.3, 0, 0.98, 0],
    ]);
  }
  let s = seed * 7919 + 13;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const side = rnd() < 0.5 ? -1 : 1;
  const bx = cx + side * 1.35;
  const topMats = [A.m.blanket, A.m.blanketGrey, A.m.sheet];
  const frame = new THREE.Mesh(bunkFrameGeo!, A.m.frame);
  const mat = new THREE.Mesh(bunkMatGeo!, A.m.mattress);
  const top = new THREE.Mesh(bunkTopGeo!, topMats[Math.floor(rnd() * 3)]);
  for (const o of [frame, mat, top]) {
    o.position.set(bx, y0, -3.5);
    o.scale.x = side;
    g.add(o);
  }
  frame.castShadow = false;
  const fx = new THREE.Mesh(fixtureGeo!, A.m.steelBright);
  fx.position.set(cx - side * 1.3, y0, -4.4);
  g.add(fx);
  lampB.add(cx, y0 + 2.66, -2.3, 0.55, 0.03, 0.16);
}

/* ================================================================== */
/*  Player cell                                                        */
/* ================================================================== */

function chair(A: Assets) {
  const c = new THREE.Group();
  at(c, box(0.42, 0.04, 0.42, A.m.plastic), 0, 0.45, 0);
  at(c, box(0.42, 0.3, 0.03, A.m.plastic), 0, 0.68, -0.2).rotation.x = -0.08;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) at(c, box(0.03, 0.43, 0.03, A.m.steel), sx * 0.18, 0.215, sz * 0.18);
  at(c, box(0.36, 0.02, 0.03, A.m.steel), 0, 0.32, 0.18);
  at(c, box(0.36, 0.02, 0.03, A.m.steel), 0, 0.32, -0.18);
  return c;
}

function playerCell(g: THREE.Group, A: Assets, ctx: Ctx, world: Partial<World>) {
  const m = A.m;
  const C = ctx.colliders;
  const I = ctx.interactables;
  const rect = (minX: number, maxX: number, minZ: number, maxZ: number) => C.push({ minX, maxX, minZ, maxZ });

  /* ---------------- bunk bed (left wall) ---------------- */
  const bunk = new THREE.Group();
  g.add(bunk);
  bunk.position.set(-1.35, 0, -3.5);
  at(bunk, new THREE.Mesh(mergeBoxes([
    [0.86, 0.04, 2.05, 0, 0.38, 0],
    [0.86, 0.04, 2.05, 0, 1.38, 0],
    [0.05, 1.95, 0.05, -0.41, 0.975, -1.0],
    [0.05, 1.95, 0.05, 0.41, 0.975, -1.0],
    [0.05, 1.95, 0.05, -0.41, 0.975, 1.0],
    [0.05, 1.95, 0.05, 0.41, 0.975, 1.0],
    [0.04, 0.1, 2.05, 0.42, 0.34, 0],
    [0.04, 0.1, 2.05, -0.42, 0.34, 0],
    [0.04, 0.1, 2.05, 0.42, 1.34, 0],
    [0.04, 0.1, 2.05, -0.42, 1.34, 0],
    [0.86, 0.1, 0.04, 0, 1.34, -1.02],
    [0.86, 0.1, 0.04, 0, 0.34, -1.02],
    [0.86, 0.1, 0.04, 0, 1.34, 1.02],
    [0.86, 0.1, 0.04, 0, 0.34, 1.02],
    [0.86, 0.06, 0.04, 0, 1.9, 1.0],
    [0.86, 0.06, 0.04, 0, 1.9, -1.0],
  ]), m.frame), 0, 0, 0).castShadow = true;
  // ladder at foot
  for (const sx of [-0.2, 0.2]) at(bunk, box(0.03, 1.45, 0.03, m.frame), sx, 0.72, 1.12);
  for (let i = 0; i < 5; i++) at(bunk, box(0.4, 0.03, 0.03, m.frame), 0, 0.28 + i * 0.27, 1.12);
  // mattresses
  const mLow = at(bunk, box(0.82, 0.12, 1.92, m.mattress), 0, 0.46, 0);
  mLow.receiveShadow = true;
  const mUp = at(bunk, box(0.82, 0.12, 1.92, m.mattress), 0, 1.46, 0);
  mUp.receiveShadow = true;
  // lower bunk bedding
  at(bunk, box(0.8, 0.02, 1.9, m.sheet), 0, 0.525, 0);
  at(bunk, box(0.78, 0.045, 0.7, m.blanketGrey), 0, 0.56, 0.5);
  at(bunk, sphere(0.25, 0.055, 0.17, m.pillow, 18), 0, 0.59, -0.75);
  // upper bunk: sheet, pillow, blanket + body lump
  at(bunk, box(0.81, 0.02, 1.9, m.sheet), 0, 1.525, 0);
  at(bunk, sphere(0.25, 0.058, 0.18, m.pillow, 18), 0, 1.57, -0.72);
  const lump = at(bunk, sphere(0.2, 0.085, 0.62, m.blanketSolid, 24), 0, 1.56, 0.1);
  lump.scale.set(0.3, 0.085, 0.62);
  at(bunk, sphere(0.2, 0.06, 0.4, m.blanketSolid, 20), 0, 1.55, 0.62);
  // folded uniform + towel on lower bunk
  at(bunk, box(0.34, 0.07, 0.28, m.orange), -0.1, 0.62, 0.2);
  at(bunk, box(0.3, 0.04, 0.22, m.plasticWhite), 0.15, 0.6, 0.6);
  rect(-1.8, -0.88, -4.6, -2.42);

  /* ---------------- walls decor ---------------- */
  // tally marks and photo on back wall
  const tally = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.31), new THREE.MeshBasicMaterial({ map: A.tex.tally, transparent: true, opacity: 0.8, depthWrite: false, color: 0x999999 }));
  at(g, tally, -0.35, 1.15, -4.595);
  const photo = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.154), new THREE.MeshStandardMaterial({ map: A.tex.photo, roughness: 0.7 }));
  at(g, photo, -0.32, 1.58, -4.595).rotation.z = 0.05;
  for (const dx of [-0.09, 0.09]) at(g, box(0.05, 0.015, 0.003, m.paper, false), -0.32 + dx, 1.67, -4.592);

  // window recess (sky behind bars)
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.5), m.sky);
  at(g, sky, -0.35, 2.15, -4.79);
  for (let i = 0; i < 4; i++) at(g, cyl(0.011, 0.011, 0.5, m.bars, 6), -0.66 + i * 0.2, 2.15, -4.62);
  at(g, box(0.8, 0.04, 0.24, m.wallUp), -0.35, 1.89, -4.68);

  // posters (right wall)
  const posterMat = (i: number) => new THREE.MeshStandardMaterial({ map: A.tex.posters[i], roughness: 0.75 });
  const posters: [number, number, number, number, number][] = [
    [0, -2.62, 2.02, 0.03, 0.5],
    [1, -1.98, 1.96, -0.02, 0.5],
    [2, -1.34, 2.04, 0.02, 0.5],
  ];
  for (const [i, z, y, rz, w] of posters) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 1.45), posterMat(i));
    p.rotation.y = -Math.PI / 2;
    p.rotation.z = rz;
    p.receiveShadow = true;
    at(g, p, 1.795, y, z);
    for (const dx of [-1, 1]) {
      const tape = box(0.003, 0.05, 0.09, m.paper, false);
      tape.rotation.x = dx * 0.5;
      at(g, tape, 1.797, y + w * 0.72, z + dx * w * 0.5);
    }
  }
  const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.667), posterMat(3));
  pl.rotation.y = Math.PI / 2;
  at(g, pl, -1.795, 2.12, -3.5);
  const pl2 = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.667), posterMat(4));
  pl2.rotation.y = Math.PI / 2;
  pl2.rotation.z = -0.03;
  at(g, pl2, -1.795, 2.12, -4.15);

  /* ---------------- desk + chairs (right wall) ---------------- */
  const desk = new THREE.Group();
  g.add(desk);
  desk.position.set(1.48, 0, -2.0);
  at(desk, wbox(0.62, 0.045, 1.5, m.wood, 0.8), 0, 0.76, 0);
  for (const sz of [-1, 1]) for (const sx of [-1, 1]) at(desk, box(0.045, 0.74, 0.045, m.steel), sx * 0.27, 0.37, sz * 0.7);
  at(desk, box(0.55, 0.04, 0.04, m.steel), 0, 0.2, 0.7);
  at(desk, box(0.55, 0.04, 0.04, m.steel), 0, 0.2, -0.7);
  at(desk, wbox(0.5, 0.42, 0.5, m.wood, 0.8), 0.04, 0.5, -0.46);
  at(desk, box(0.02, 0.025, 0.14, m.steelBright, false), -0.22, 0.56, -0.46);
  // wall shelf
  at(g, wbox(0.24, 0.035, 1.2, m.wood, 0.8), 1.68, 1.28, -2.05);
  for (const z of [-2.5, -1.6]) at(g, box(0.02, 0.2, 0.04, m.steel, false), 1.77, 1.18, z);
  const bookCols = [0x8c2f2f, 0x2f4f7c, 0x3d6b3d, 0xb08d2f, 0x5a3a6b];
  bookCols.forEach((c, i) => {
    const b = box(0.15, 0.2 - (i % 2) * 0.03, 0.035, new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }), false);
    at(g, b, 1.68, 1.4 - (i % 2) * 0.015, -2.5 + i * 0.04).rotation.y = 0.04;
  });
  at(g, cyl(0.03, 0.026, 0.1, m.plasticWhite, 12, false), 1.66, 1.35, -1.75);
  at(g, cyl(0.025, 0.025, 0.14, new THREE.MeshStandardMaterial({ color: 0x2b7a9b, roughness: 0.4 }), 12, false), 1.7, 1.37, -1.6);
  at(g, box(0.14, 0.18, 0.07, new THREE.MeshStandardMaterial({ color: 0xc8372d, roughness: 0.5 }), false), 1.7, 1.39, -1.45);
  // desk items
  const notebook = at(g, box(0.2, 0.012, 0.28, m.paper, false), 1.42, 0.789, -2.35);
  notebook.rotation.y = 0.35;
  at(g, box(0.15, 0.003, 0.24, new THREE.MeshStandardMaterial({ color: 0xf4f1e6, roughness: 0.9 }), false), 1.42, 0.797, -2.35).rotation.y = 0.35;
  at(g, cyl(0.004, 0.004, 0.15, new THREE.MeshStandardMaterial({ color: 0x1b3a8a, roughness: 0.4 }), 8, false), 1.38, 0.8, -2.2).rotation.set(Math.PI / 2, 0, 0.6);
  at(g, cyl(0.04, 0.034, 0.095, m.plasticWhite, 16), 1.55, 0.83, -1.55);
  at(g, cyl(0.036, 0.036, 0.004, new THREE.MeshStandardMaterial({ color: 0x2a140a, roughness: 0.15 }), 16, false), 1.55, 0.875, -1.55);
  const bookDesk = at(g, box(0.14, 0.03, 0.21, new THREE.MeshStandardMaterial({ color: 0x1f4e5f, roughness: 0.7 }), false), 1.4, 0.8, -1.8);
  bookDesk.rotation.y = -0.2;
  at(g, box(0.062, 0.022, 0.09, m.plasticWhite, false), 1.3, 0.795, -1.45).rotation.y = 0.5;
  // radio
  at(g, box(0.07, 0.11, 0.2, m.black), 1.68, 0.84, -2.66);
  at(g, box(0.005, 0.08, 0.14, m.steelBright, false), 1.644, 0.84, -2.66);
  // tray w/ leftovers
  at(g, box(0.26, 0.015, 0.34, m.plastic, false), 1.62, 0.79, -1.22).rotation.y = 0.1;
  // chairs
  const c1 = chair(A);
  at(g, c1, 0.98, 0, -2.45, Math.PI / 2 - 0.15);
  const c2 = chair(A);
  at(g, c2, 0.62, 0, -1.55, Math.PI / 2 + 0.7);
  rect(1.15, 1.8, -2.78, -1.22);
  rect(0.78, 1.18, -2.68, -2.22);
  rect(0.4, 0.84, -1.78, -1.32);

  /* ---------------- bathroom (back right) ---------------- */
  const tileT = 1.2;
  const bm = [m.tile, m.wallUp, m.wallUp, m.wallUp, m.wallUp, m.wallUp];
  at(g, wbox(0.1, 2.7, 0.75, bm, [tileT, 2.4, 2.4, 2.4, 2.4, 2.4]), 0.2, 1.35, -4.225);
  at(g, wbox(0.1, 0.65, 0.8, bm, [tileT, 2.4, 2.4, 2.4, 2.4, 2.4]), 0.2, 2.375, -3.45);
  at(g, wbox(1.65, 2.7, 0.1, [m.wallUp, m.wallUp, m.wallUp, m.wallUp, m.wallUp, m.tile], [2.4, 2.4, 2.4, 2.4, 2.4, tileT]), 0.975, 1.35, -3.0);
  // door frame
  at(g, box(0.07, 2.05, 0.05, m.frame), 0.2, 1.025, -3.87);
  at(g, box(0.07, 2.05, 0.05, m.frame), 0.2, 1.025, -3.03);
  at(g, box(0.07, 0.05, 0.9, m.frame), 0.2, 2.05, -3.45);
  rect(0.12, 0.28, -4.6, -3.85);
  rect(0.12, 1.8, -3.05, -2.95);
  /* ---------------- bathroom door (hangs on the far post) ---------------- */
  const bdPivot = new THREE.Group();
  bdPivot.position.set(0.2, 0, -3.05);
  g.add(bdPivot);
  const bdPanel = at(bdPivot, box(0.045, 1.99, 0.78, m.frame), 0, 0.995, -0.395);
  bdPanel.castShadow = true;
  at(bdPivot, box(0.05, 0.26, 0.72, m.steel), 0, 0.24, -0.395); // kick plate
  at(bdPivot, box(0.052, 0.02, 0.42, m.steelBright, false), 0, 1.5, -0.52); // push bar
  at(bdPivot, box(0.052, 0.02, 0.42, m.steelBright, false), 0, 0.72, -0.52);
  at(bdPivot, cyl(0.017, 0.017, 0.1, m.steelBright, 10, false), -0.05, 1.02, -0.71).rotation.z = Math.PI / 2;
  at(bdPivot, box(0.03, 0.16, 0.05, m.steelBright, false), -0.035, 1.06, -0.71);
  // latch + hasp on the cell side, so "closing the door" has something to read
  at(bdPivot, box(0.025, 0.09, 0.05, m.steel), -0.035, 1.34, -0.74);
  at(bdPivot, box(0.02, 0.06, 0.16, m.steel), -0.032, 1.0, -0.16);
  for (const y of [0.06, 1.93]) at(bdPivot, cyl(0.022, 0.022, 0.04, m.steel, 10, false), 0, y, -0.03);
  const bdCol: AABB = { minX: 0.13, maxX: 0.27, minZ: -3.87, maxZ: -3.03 };
  ctx.colliders.push(bdCol);
  world.bathDoorPivot = bdPivot;
  (world as unknown as { bdCol: AABB }).bdCol = bdCol;
  // the wall he breaks through: tiled face between the shower and the toilet
  world.digWall = {
    center: new THREE.Vector3(0.95, 1.31, -4.575),
    normal: new THREE.Vector3(0, 0, 1),
    width: 0.6,
    height: 0.92,
  };
  // tiled walls (back + right) and floor
  // the tiled face, already punched where the break-through will be
  const tb = holePlane(1.55, 2.7, { x: -0.075, y: -0.04, w: 0.56, h: 0.88 }, m.tile, tileT);
  at(g, tb, 1.025, 1.35, -4.594);
  const tr = wplane(1.55, 2.7, m.tile, tileT);
  tr.rotation.y = -Math.PI / 2;
  at(g, tr, 1.794, 1.35, -3.825);
  const tf = wplane(1.55, 1.55, m.tile, tileT);
  tf.rotation.x = -Math.PI / 2;
  at(g, tf, 1.025, 0.004, -3.825);
  at(g, cyl(0.05, 0.05, 0.004, m.black, 16, false), 1.0, 0.007, -3.7);
  // toilet
  const tg = new THREE.Group();
  g.add(tg);
  tg.position.set(1.35, 0, -4.6);
  at(tg, box(0.22, 0.36, 0.3, m.porcelain), 0, 0.18, 0.2);
  at(tg, sphere(0.19, 0.11, 0.27, m.porcelain, 24), 0, 0.4, 0.2);
  at(tg, box(0.4, 0.4, 0.16, m.porcelain), 0, 0.62, 0.1);
  at(tg, box(0.41, 0.025, 0.17, m.porcelain), 0, 0.83, 0.1);
  const seat = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.03, 8, 28), m.plasticWhite);
  seat.rotation.x = Math.PI / 2;
  seat.scale.set(0.95, 1.25, 1);
  at(tg, seat, 0, 0.5, 0.22);
  const water = new THREE.Mesh(new THREE.CircleGeometry(0.12, 18), new THREE.MeshStandardMaterial({ color: 0x78919a, roughness: 0.05, metalness: 0.2 }));
  water.rotation.x = -Math.PI / 2;
  water.scale.set(0.9, 1.15, 1);
  at(tg, water, 0, 0.455, 0.22);
  at(tg, cyl(0.02, 0.02, 0.02, m.steelBright, 12), 0, 0.845, 0.1);
  rect(1.12, 1.62, -4.6, -4.1);
  I.push({ pos: new THREE.Vector3(1.35, 0.6, -4.25), radius: 1.3, label: "Flush the toilet", action: () => ctx.hooks.flush() });
  // toilet paper
  at(g, cyl(0.055, 0.055, 0.11, m.paper, 14), 1.76, 0.75, -4.1).rotation.x = Math.PI / 2;
  // sink (right wall) + mirror
  const sg = new THREE.Group();
  g.add(sg);
  sg.position.set(1.8, 0, -3.55);
  at(sg, box(0.12, 0.8, 0.08, m.porcelain), -0.08, 0.4, 0);
  at(sg, sphere(0.19, 0.075, 0.26, m.porcelain, 24), -0.2, 0.93, 0);
  at(sg, box(0.05, 0.16, 0.5, m.porcelain), -0.03, 1.0, 0);
  at(sg, cyl(0.014, 0.014, 0.1, m.steelBright, 10), -0.1, 1.07, 0);
  const spout = at(sg, cyl(0.011, 0.011, 0.13, m.steelBright, 10), -0.15, 1.12, 0);
  spout.rotation.z = Math.PI / 2;
  at(sg, cyl(0.02, 0.02, 0.03, m.steelBright, 10), -0.08, 1.1, 0.07);
  at(sg, cyl(0.02, 0.02, 0.03, m.steelBright, 10), -0.08, 1.1, -0.07);
  const mirror = at(sg, box(0.015, 0.55, 0.42, m.mirror, false), -0.012, 1.55, 0);
  mirror.castShadow = false;
  at(sg, box(0.02, 0.58, 0.45, m.frame, false), -0.005, 1.55, 0);
  at(sg, box(0.12, 0.02, 0.4, m.steelBright), -0.06, 1.2, 0);
  at(sg, cyl(0.03, 0.025, 0.09, new THREE.MeshStandardMaterial({ color: 0xcfe6ee, roughness: 0.1, transparent: true, opacity: 0.6 }), 12, false), -0.06, 1.255, 0.12);
  at(sg, cyl(0.007, 0.007, 0.16, new THREE.MeshStandardMaterial({ color: 0x3377cc, roughness: 0.5 }), 8, false), -0.06, 1.3, 0.12).rotation.z = 0.2;
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.0075, 0.17, 8), m.water);
  stream.position.set(-0.215, 1.03, 0);
  stream.visible = false;
  sg.add(stream);
  rect(1.42, 1.8, -3.85, -3.2);
  let waterOn = false;
  I.push({
    pos: new THREE.Vector3(1.55, 1.0, -3.55),
    radius: 1.2,
    label: "Use the sink",
    action: () => {
      waterOn = !waterOn;
      stream.visible = waterOn;
      ctx.hooks.water(waterOn);
    },
  });
  I.push({ pos: new THREE.Vector3(1.7, 1.55, -3.55), radius: 1.4, label: "Look in the mirror", action: () => ctx.hooks.notice("Tired eyes. Unshaven. One year to go.") , minDot: 0.6});
  // shower
  at(g, cyl(0.016, 0.016, 2.2, m.steelBright, 10), 0.36, 1.1, -4.56);
  at(g, cyl(0.016, 0.016, 0.14, m.steelBright, 10), 0.36, 2.2, -4.5).rotation.x = Math.PI / 2;
  const sh = at(g, cyl(0.07, 0.06, 0.02, m.steelBright, 18), 0.36, 2.17, -4.42);
  sh.rotation.x = 0.5;
  at(g, cyl(0.02, 0.02, 0.06, m.steelBright, 10), 0.36, 1.2, -4.53).rotation.z = Math.PI / 2;
  at(g, box(0.78, 0.045, 0.025, m.tile), 0.64, 0.022, -3.92);
  at(g, cyl(0.01, 0.01, 0.78, m.steelBright, 8, false), 0.64, 2.2, -3.92).rotation.z = Math.PI / 2;
  const curtain = at(g, box(0.5, 1.95, 0.012, m.curtain, false), 0.5, 1.2, -3.92);
  curtain.scale.x = 0.9;
  for (let i = 0; i < 6; i++) at(g, box(0.012, 1.95, 0.03, m.curtain, false), 0.27 + i * 0.09, 1.2, -3.915 + (i % 2) * 0.01);
  at(g, box(0.3, 0.025, 0.12, m.steelBright), 0.5, 0.95, -4.55);
  at(g, cyl(0.025, 0.025, 0.1, new THREE.MeshStandardMaterial({ color: 0xd1612c, roughness: 0.4 }), 10, false), 0.42, 1.0, -4.55);
  at(g, box(0.06, 0.03, 0.09, m.plasticWhite, false), 0.6, 0.98, -4.55);
  // bucket
  at(g, cyl(0.15, 0.12, 0.28, new THREE.MeshStandardMaterial({ color: 0x2e6fa5, roughness: 0.45 }), 16), 0.95, 0.14, -3.5);
  // bath lamp
  at(g, box(0.4, 0.04, 0.12, m.lamp, false), 1.0, 2.66, -3.8);
  at(g, box(0.18, 0.012, 0.18, m.black, false), 1.5, 2.69, -4.3);

  /* ---------------- ceiling features ---------------- */
  at(g, box(0.6, 0.05, 0.22, m.black, false), 0, 2.67, -2.1);
  at(g, box(0.52, 0.03, 0.15, m.lamp, false), 0, 2.64, -2.1);
  at(g, box(0.64, 0.02, 0.26, m.steel, false), 0, 2.69, -2.1);
  // conduit
  at(g, cyl(0.03, 0.03, 4.4, m.steel, 10, false), -0.75, 2.6, -2.4).rotation.x = Math.PI / 2;
  // vent
  at(g, box(0.4, 0.015, 0.25, m.black, false), 0.0, 2.69, -4.0);
  // sprinkler
  at(g, cyl(0.012, 0.012, 0.05, m.steelBright, 8, false), -0.1, 2.67, -0.9);

  /* ---------------- AO strips (soft contact shadows) ---------------- */
  aoStrip(g, A, 0, 0.006, -4.3, 3.6, 0.6, 0);
  aoStrip(g, A, 1.5, 0.006, -1.0, 2.2, 0.5, -Math.PI / 2);
  aoStrip(g, A, -0.6, 0.007, -1.5, 0.5, 2.6, 0);
  aoStrip(g, A, 0.55, 0.006, -2.1, 0.42, 1.4, -Math.PI / 2);
  aoStrip(g, A, 0, 2.693, -4.35, 3.6, 0.5, 0, true);
  aoStrip(g, A, 1.55, 2.693, -1.6, 3.2, 0.5, -Math.PI / 2, true);
  aoStrip(g, A, -1.55, 2.693, -1.6, 3.2, 0.5, Math.PI / 2, true);
  // under bunk shadow
  const under = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 2.1), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
  under.rotation.x = -Math.PI / 2;
  at(g, under, -1.35, 0.008, -3.5);

  /* ---------------- door ---------------- */
  const pivot = new THREE.Group();
  pivot.position.set(1.0, 0, 0);
  g.add(pivot);
  at(pivot, box(0.05, 2.1, 0.06, m.bars), -0.025, 1.05, 0);
  at(pivot, box(0.05, 2.1, 0.06, m.bars), -0.925, 1.05, 0);
  for (const y of [0.06, 0.9, 1.5, 2.08]) at(pivot, box(0.92, 0.05, 0.05, m.bars), -0.475, y, 0);
  for (let i = 0; i < 8; i++) at(pivot, cyl(0.012, 0.012, 2.06, m.bars, 8), -0.1 - i * 0.105, 1.05, 0);
  at(pivot, box(0.09, 0.2, 0.08, m.steel), -0.91, 1.0, 0.03);
  at(pivot, box(0.34, 0.1, 0.03, m.steel), -0.47, 0.96, 0.02);
  world.doorPivot = pivot;
  world.lockPos = new THREE.Vector3(0.08, 1.0, 0.12);
  world.doorPos = new THREE.Vector3(0.5, 1.2, 0.0);
  I.push({ pos: new THREE.Vector3(0.5, 1.2, -0.1), radius: 1.5, label: "Try the cell door", action: () => ctx.hooks.cellDoor() });
  // light switch
  at(g, box(0.012, 0.12, 0.07, m.plasticWhite, false), 1.795, 1.3, -0.6);
  at(g, box(0.02, 0.04, 0.025, m.black, false), 1.79, 1.3, -0.6);
  I.push({ pos: new THREE.Vector3(1.75, 1.3, -0.6), radius: 1.3, label: "Light switch", action: () => { ctx.hooks.click(); ctx.hooks.toggleLight(); }, minDot: 0.5 });

  // misc interactables
  I.push({ pos: new THREE.Vector3(1.4, 0.82, -2.35), radius: 1.3, label: "Read the notebook", action: () => ctx.hooks.notice("“Day 1. 364 to go.” — the first line is already written in your handwriting."), minDot: 0.7 });
  I.push({ pos: new THREE.Vector3(-0.35, 1.2, -4.5), radius: 1.5, label: "Examine the wall", action: () => ctx.hooks.notice("Tally marks scratched into the paint. Someone counted their days here before you."), minDot: 0.75 });
  I.push({ pos: new THREE.Vector3(-0.32, 1.58, -4.5), radius: 1.5, label: "Look at the photo", action: () => ctx.hooks.notice("A taped family photo. It isn't yours. It was left behind."), minDot: 0.85 });
  I.push({ pos: new THREE.Vector3(-1.0, 0.7, -3.0), radius: 1.1, label: "Your bunk", action: () => ctx.hooks.notice("Thin mattress, scratchy blanket. Home, for now."), minDot: 0.6 });

  // outer cell bounds
  rect(-1.9, -1.8, -4.7, 0);
  rect(1.8, 1.9, -4.7, 0);
  rect(-1.9, 1.9, -4.7, -4.6);
  // front wall, split around the gate so the doorway can open
  rect(-1.9, -1.0, -0.06, 0.2);
  rect(1.0, 1.9, -0.06, 0.2);
  const gateCol: AABB = { minX: -1.0, maxX: 1.0, minZ: -0.06, maxZ: 0.2 };
  ctx.colliders.push(gateCol);
  (world as unknown as { gateCol: AABB }).gateCol = gateCol;
}

/* ================================================================== */
/*  Hall                                                               */
/* ================================================================== */

function table(A: Assets) {
  const t = new THREE.Group();
  at(t, wbox(1.9, 0.06, 0.8, A.m.steel, 1), 0, 0.76, 0);
  at(t, box(0.16, 0.72, 0.5, A.m.frame), 0, 0.36, 0);
  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) {
      at(t, box(0.05, 0.05, 0.62, A.m.frame), sx * 0.6, 0.42, sz * 0.5 * 0 + 0);
      at(t, cyl(0.17, 0.17, 0.045, A.m.steel, 16), sx * 0.6, 0.44, sz * 0.64);
      at(t, box(0.04, 0.04, 0.5, A.m.frame, false), sx * 0.6, 0.42, sz * 0.32);
    }
  }
  return t;
}

function buildHall(g: THREE.Group, A: Assets, world: Partial<World>) {
  const m = A.m;
  // floor
  const floor = wplane(44.8, 15, m.floorHall, 2.4);
  floor.rotation.x = -Math.PI / 2;
  at(g, floor, 0, 0, 7.5);
  // end walls with big windows
  for (const sx of [-1, 1]) {
    const x = sx * 22.2;
    at(g, wbox(0.4, 4.6, 24.8, m.wallHall, 2.4), x, 2.3, 7.5);
    at(g, wbox(0.4, 1.4, 24.8, m.wallHall, 2.4), x, 8.7, 7.5);
    // pieces beside the window opening (window spans z 1.5..13.5, y 4.6..8.0)
    at(g, wbox(0.4, 3.4, 6.3, m.wallHall, 2.4), x, 6.3, -1.65);
    at(g, wbox(0.4, 3.4, 6.3, m.wallHall, 2.4), x, 6.3, 16.65);
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(12, 3.4), m.sky);
    sky.rotation.y = (-sx * Math.PI) / 2;
    at(g, sky, sx * 22.55, 6.3, 7.5);
    for (let i = 0; i <= 8; i++) at(g, box(0.1, 3.4, 0.09, m.frame, false), sx * 22.0, 6.3, 1.5 + i * 1.5);
    for (const y of [5.7, 6.9]) at(g, box(0.1, 0.07, 12, m.frame, false), sx * 22.0, y, 7.5);
    at(g, box(0.4, 0.1, 12.2, m.wallUp, false), sx * 21.9, 4.55, 7.5);
  }
  // dado on end walls
  for (const sx of [-1, 1]) at(g, wbox(0.05, 1.3, 24.4, m.wallHallLow, 2.4), sx * 21.97, 0.65, 7.5);
  // roof
  at(g, wbox(45, 0.4, 25.0, m.ceiling, 2.4), 0, 9.4, 7.5);
  // trusses
  const beam = new Batch(new THREE.BoxGeometry(1, 1, 1), m.frame);
  for (let x = -20; x <= 20; x += 4) beam.add(x, 8.7, 7.5, 0.28, 0.6, 24.6);
  beam.add(0, 8.35, 5.0, 44, 0.18, 0.26);
  beam.add(0, 8.35, 10.0, 44, 0.18, 0.26);
  beam.build(g, false);
  const pipes = new Batch(new THREE.CylinderGeometry(0.12, 0.12, 1, 12), m.steel);
  pipes.add(0, 8.0, 2.2, 1, 1, 1, 0, Math.PI / 2);
  pipes.add(0, 7.75, 12.8, 1, 1, 1, 0, Math.PI / 2);
  const pi = pipes.build(g, false);
  if (pi) pi.scale.y = 44;
  at(g, box(44, 0.55, 0.7, m.steel, false), 0, 8.1, 7.5);
  // light fixtures (emissive)
  const lamps = new Batch(new THREE.BoxGeometry(1, 1, 1), m.lamp);
  for (const z of [3.5, 7.5, 11.5]) for (let x = -18; x <= 18; x += 6) lamps.add(x, 8.0, z, 2.2, 0.08, 0.3);
  for (let x = -19; x <= 19; x += 3.8) lamps.add(x, 2.66, 0.9, 1.0, 0.04, 0.16);
  lamps.build(g, false);
  // yellow safety lines
  at(g, box(44, 0.008, 0.12, m.yellow, false), 0, 0.006, 1.72);
  at(g, box(44, 0.008, 0.12, m.yellow, false), 0, 0.006, 13.28);

  // tables
  const tablePos: [number, number, number][] = [
    [-6, 5.6, 0.1],
    [6.5, 6.3, -0.15],
    [-13.5, 9.5, 0.4],
    [12.5, 9.8, 0],
  ];
  for (const [x, z, r] of tablePos) at(g, table(A), x, 0, z, r);

  /* -------- cold dinner tray sitting on the near table -------- */
  const tray = new THREE.Group();
  tray.position.set(-6.05, 0.8, 5.55);
  tray.rotation.y = 0.1;
  g.add(tray);
  at(tray, box(0.4, 0.018, 0.29, new THREE.MeshStandardMaterial({ color: 0x6d7377, roughness: 0.32, metalness: 0.7 }), false), 0, 0.009, 0);
  for (const sx of [-1, 1]) at(tray, box(0.012, 0.008, 0.29, m.steelBright, false), sx * 0.194, 0.02, 0);
  // food: grey beans, a slab of something, a bread heel
  at(tray, cyl(0.075, 0.075, 0.012, m.plasticWhite, 18, false), -0.09, 0.024, 0.02);
  at(tray, sphere(0.066, 0.022, 0.066, new THREE.MeshStandardMaterial({ color: 0x6a5a3a, roughness: 0.85 }), 14, false), -0.09, 0.028, 0.02);
  at(tray, box(0.13, 0.03, 0.11, new THREE.MeshStandardMaterial({ color: 0x8a4a34, roughness: 0.7 }), false), 0.09, 0.03, -0.03);
  at(tray, box(0.085, 0.05, 0.07, new THREE.MeshStandardMaterial({ color: 0xc8a878, roughness: 0.9 }), false), 0.09, 0.04, 0.08);
  // plastic spork + cup of water
  at(tray, box(0.012, 0.006, 0.13, m.plasticWhite, false), -0.09, 0.03, 0.09);
  at(tray, cyl(0.03, 0.025, 0.085, m.plasticWhite, 14, false), 0.16, 0.045, 0.06);

  // TV corner (left end wall)
  const tv = box(0.1, 0.75, 1.3, m.black);
  at(g, tv, -21.7, 2.7, 7.5);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.67), m.tvScreen);
  scr.rotation.y = Math.PI / 2;
  at(g, scr, -21.645, 2.7, 7.5);
  at(g, box(0.12, 0.5, 0.06, m.steel), -21.78, 2.2, 7.5);
  for (const bx of [-18.8, -17.6]) {
    at(g, box(0.4, 0.04, 3.4, m.steel), bx, 0.45, 7.5);
    at(g, box(0.04, 0.43, 3.2, m.frame), bx, 0.22, 7.5);
  }
  // phone bank (right end wall)
  for (let i = 0; i < 3; i++) {
    at(g, box(0.18, 0.3, 0.26, m.black), 21.82, 1.45, 3.3 + i * 0.95);
    at(g, box(0.1, 0.05, 0.06, m.steelBright, false), 21.72, 1.38, 3.3 + i * 0.95);
    at(g, box(0.45, 0.04, 0.4, m.frame), 21.55, 1.0, 3.3 + i * 0.95);
  }
  // guard desk
  const dk = new THREE.Group();
  g.add(dk);
  dk.position.set(-10.5, 0, 12.2);
  at(dk, wbox(2.6, 0.06, 0.9, m.wood, 0.8), 0, 0.78, 0);
  at(dk, box(2.5, 0.7, 0.05, m.frame), 0, 0.4, -0.38);
  for (const sx of [-1.2, 1.2]) at(dk, box(0.06, 0.74, 0.8, m.frame), sx, 0.37, 0);
  for (let i = -1; i <= 1; i++) {
    const mon = new THREE.Group();
    at(mon, box(0.5, 0.32, 0.03, m.black), 0, 0.2, 0);
    at(mon, new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.28), new THREE.MeshBasicMaterial({ color: i === 0 ? 0x4c7d6b : 0x4a6d8f, toneMapped: false })), 0, 0.2, 0.017);
    at(mon, box(0.04, 0.18, 0.04, m.black), 0, 0.06, -0.02);
    at(dk, mon, i * 0.7, 0.81, 0.15, i * -0.18);
  }
  const gc = chair(A);
  at(g, gc, -10.5, 0, 13.0, Math.PI);

  // mop bucket + wet floor sign
  at(g, box(0.4, 0.4, 0.5, m.yellow), 3.2, 0.25, 4.2);
  at(g, cyl(0.012, 0.012, 1.2, m.steel, 6, false), 3.2, 0.9, 4.15).rotation.z = 0.12;
  for (const s of [-1, 1]) {
    const pnl = box(0.35, 0.6, 0.015, m.yellow, true);
    pnl.rotation.x = s * 0.28;
    at(g, pnl, 5.0, 0.3, 3.0 + s * 0.12);
  }
  // trash bins
  at(g, cyl(0.25, 0.22, 0.7, m.frame), -2.5, 0.35, 12.4);
  at(g, cyl(0.25, 0.22, 0.7, m.frame), 14.3, 0.35, 2.4);

  // stairs to the upper tier (near block, right end)
  const stairs = new THREE.Group();
  g.add(stairs);
  const N = 18;
  const rise = 3.0 / N;
  const run = 6.8 / N;
  for (let i = 0; i < N; i++) {
    at(stairs, box(run + 0.02, 0.05, 1.15, m.steel), 13.2 + i * run + run / 2, rise * (i + 1) - 0.025, 2.9);
  }
  const ang = Math.atan2(3.0, 6.8);
  for (const sz of [-1, 1]) {
    const s = box(Math.hypot(6.8, 3.0), 0.28, 0.06, m.frame);
    s.rotation.z = ang;
    at(stairs, s, 13.2 + 3.4, 1.4, 2.9 + sz * 0.6);
    const rail = box(Math.hypot(6.8, 3.0), 0.05, 0.05, m.steel);
    rail.rotation.z = ang;
    at(stairs, rail, 13.2 + 3.4, 2.4, 2.9 + sz * 0.6);
  }
  for (let i = 0; i <= 6; i++) for (const sz of [-1, 1]) at(stairs, box(0.04, 1.0, 0.04, m.steel, false), 13.3 + i * 1.12, 0.5 + (i * 1.12 * 3.0) / 6.8 + 0.0, 2.9 + sz * 0.6);
  at(stairs, wbox(1.8, 0.2, 1.9, m.floorCell, 2.4), 20.6, 2.9, 2.6);
  // dust motes
  const count = 600;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 40;
    pos[i * 3 + 1] = 0.4 + Math.random() * 7;
    pos[i * 3 + 2] = 1 + Math.random() * 13;
  }
  const dg = new THREE.BufferGeometry();
  dg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(
    dg,
    new THREE.PointsMaterial({ color: 0xfff1d6, size: 0.035, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true })
  );
  dust.frustumCulled = false;
  g.add(dust);
  (world as unknown as { dust: THREE.Points; tv: THREE.MeshBasicMaterial }).dust = dust;
  (world as unknown as { tv: THREE.MeshBasicMaterial }).tv = m.tvScreen;
}

/* ================================================================== */
/*  Public builder                                                     */
/* ================================================================== */

export function buildWorld(A: Assets, hooks: Hooks): World {
  const group = new THREE.Group();
  const ctx: Ctx = { colliders: [], interactables: [], hooks };
  const partial: Partial<World> & Record<string, unknown> = {};

  const near = buildBlock(A, true, ctx, "C");
  group.add(near);
  playerCell(near, A, ctx, partial);

  const far = buildBlock(A, false, { colliders: [], interactables: [], hooks }, "D");
  far.rotation.y = Math.PI;
  far.position.set(0, 0, HALL_Z);
  group.add(far);

  buildHall(group, A, partial);

  /* ----------------------------- lights ---------------------------- */
  const hemi = new THREE.HemisphereLight(0xbfd0e8, 0x5a5448, 0.32);
  group.add(hemi);

  const pointLights: THREE.PointLight[] = [];
  for (const [x, z] of [[-14, 7.5], [-4, 7.5], [6, 7.5], [15, 7.5]]) {
    const l = new THREE.PointLight(0xfff0dc, 70, 0, 2);
    l.position.set(x, 6.8, z);
    group.add(l);
    pointLights.push(l);
  }
  const walk = new THREE.PointLight(0xfff0dc, 10, 9, 2);
  walk.position.set(0.5, 2.45, 1.0);
  group.add(walk);
  pointLights.push(walk);

  // cell light
  const cellLight = new THREE.SpotLight(0xfff0d8, 22, 0, 1.25, 0.9, 2);
  cellLight.position.set(0, 2.6, -2.1);
  cellLight.target.position.set(0, 0, -2.1);
  cellLight.castShadow = true;
  cellLight.shadow.mapSize.set(1024, 1024);
  cellLight.shadow.bias = -0.0006;
  cellLight.shadow.normalBias = 0.03;
  cellLight.shadow.radius = 4;
  cellLight.shadow.camera.near = 0.1;
  cellLight.shadow.camera.far = 9;
  group.add(cellLight, cellLight.target);

  const bath = new THREE.PointLight(0xfff0e0, 3.2, 4.5, 2);
  bath.position.set(1.0, 2.5, -3.8);
  group.add(bath);
  pointLights.push(bath);

  const win = new THREE.SpotLight(0xb9d4ff, 26, 8, 0.8, 0.8, 2);
  win.position.set(-0.35, 2.15, -4.95);
  win.target.position.set(-0.7, 0.4, -2.2);
  group.add(win, win.target);

  // sun through hall windows
  const sunLights: THREE.SpotLight[] = [];
  const mkSun = (x: number, col: number, intensity: number) => {
    const s = new THREE.SpotLight(col, intensity, 0, 0.62, 0.35, 1.2);
    s.position.set(x, 7.2, 7.5);
    s.target.position.set(-x * 0.15, 0, 7.5);
    s.map = A.tex.gobo;
    s.castShadow = true;
    s.shadow.mapSize.set(2048, 2048);
    s.shadow.bias = -0.0004;
    s.shadow.normalBias = 0.05;
    s.shadow.camera.near = 2;
    s.shadow.camera.far = 60;
    s.shadow.focus = 1;
    group.add(s, s.target);
    sunLights.push(s);
  };
  mkSun(21.8, 0xfff0d4, 650);
  mkSun(-21.8, 0xdde8ff, 320);

  const world: World = {
    group,
    colliders: ctx.colliders,
    interactables: ctx.interactables,
    cellLight,
    hallShadowLights: sunLights,
    doorPivot: partial.doorPivot as THREE.Group,
    lockPos: partial.lockPos as THREE.Vector3,
    doorPos: partial.doorPos as THREE.Vector3,
    cellLightLevel: 0.12,
    cellLightOn: true,
    pointLights,
    bathDoorOpen: 0,
    bathDoorPivot: partial.bathDoorPivot as THREE.Group,
    digWall: partial.digWall as World["digWall"],
    trayPos: new THREE.Vector3(-6.05, 0.86, 5.55),
    setBathDoor(open: number) {
      const o = Math.max(0, Math.min(1, open));
      this.bathDoorOpen = o;
      const e = o * o * (3 - 2 * o);
      this.bathDoorPivot.rotation.y = -1.62 * e;
      // while it swings the doorway is passable; shut it seals the bathroom
      const c = (partial as unknown as { bdCol: AABB }).bdCol;
      if (o < 0.12) {
        c.minX = 0.13; c.maxX = 0.27; c.minZ = -3.87; c.maxZ = -3.03;
      } else if (o > 0.88) {
        c.minX = 9e3; c.maxX = 9e3 + 0.1; c.minZ = 9e3; c.maxZ = 9e3 + 0.1;
      }
    },
    setDoor(a: number) {
      this.doorPivot.rotation.y = a;
      const g = (partial as unknown as { gateCol: AABB }).gateCol;
      if (!g) return;
      if (Math.abs(a) > 0.3) {
        g.minX = 9e3; g.maxX = 9e3 + 0.1; g.minZ = 9e3; g.maxZ = 9e3 + 0.1;
      } else {
        g.minX = -1.0; g.maxX = 1.0; g.minZ = -0.06; g.maxZ = 0.2;
      }
    },
    setCellLight(level: number) {
      this.cellLightOn = level > 0.5;
      this.cellLightLevel = level;
    },
    update(dt: number, t: number) {
      const lamp = A.m.lamp;
      const lvl = this.cellLightLevel;
      cellLight.intensity = 22 * lvl;
      lamp.emissiveIntensity = 0.15 + 2.2 * lvl;
      void dt;
      // dust drift
      const d = (partial as unknown as { dust: THREE.Points }).dust;
      const arr = d.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < arr.count; i++) {
        arr.setY(i, arr.getY(i) + Math.sin(t * 0.3 + i) * 0.0015 - 0.0004);
        arr.setX(i, arr.getX(i) + Math.sin(t * 0.17 + i * 1.3) * 0.0012);
        if (arr.getY(i) < 0.3) arr.setY(i, 7.4);
      }
      arr.needsUpdate = true;
      // TV flicker
      const tvm = (partial as unknown as { tv: THREE.MeshBasicMaterial }).tv;
      const f = 0.55 + 0.25 * Math.sin(t * 7.3) * Math.sin(t * 2.1) + 0.1 * Math.sin(t * 23);
      tvm.color.setRGB(0.4 * f + 0.1, 0.55 * f + 0.1, 0.95 * f);
    },
  };
  return world;
}
