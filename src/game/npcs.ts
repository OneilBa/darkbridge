import * as THREE from "three";
import type { Assets } from "./assets";
import { Person, PersonOpts, Pose, Waypoint } from "./person";

const SKINS = [0xf1c9a5, 0xe0ac86, 0xc68642, 0x8d5524, 0x5c3a21, 0xd9a47c];
const HAIRS = [0x111111, 0x2b1d14, 0x4a3222, 0x8a7a5a, 0x777777, 0x1a1a1a];

export interface Crowd {
  all: Person[];
  watchers: Person[]; // people who glance at the player when close
}

export function populate(scene: THREE.Object3D, A: Assets, onStep: (p: Person, jingle: boolean) => void): Crowd {
  const all: Person[] = [];
  const watchers: Person[] = [];
  let n = 0;

  const make = (
    kind: "inmate" | "guard",
    x: number,
    z: number,
    heading: number,
    pose: Pose,
    extra: Partial<PersonOpts> & { y?: number; path?: Waypoint[]; speed?: number; watch?: boolean; loop?: boolean } = {}
  ) => {
    const i = n++;
    const o: PersonOpts = {
      kind,
      skin: SKINS[(i * 5 + 2) % SKINS.length],
      hair: HAIRS[(i * 3 + 1) % HAIRS.length],
      hairStyle: (["buzz", "short", "short", "bald", "buzz", "long"] as const)[(i * 7) % 6],
      beard: i % 3 === 0,
      height: 0.94 + ((i * 37) % 13) / 100,
      build: 0.95 + ((i * 11) % 9) / 50,
      top: (["orange", "orange", "orange", "white", "orange", "grey"] as const)[i % 6],
      pants: "orange",
      detail: "low",
      variant: (i * 7 + 1) % 3,
      ...extra,
    };
    if (kind === "guard") {
      o.hairStyle = "short";
      o.top = undefined;
    }
    const p = new Person(A, o);
    p.setPosition(x, extra.y ?? 0, z, heading);
    p.setPose(pose, true);
    if (pose === "sit" || pose === "sitCards" || pose === "sitWrite") p.root.position.y += extra.y ? 0 : 0;
    if (extra.speed) p.speed = extra.speed;
    if (extra.path) p.setPath(extra.path, extra.loop ?? true);
    p.onStep = onStep;
    scene.add(p.root);
    all.push(p);
    if (extra.watch) watchers.push(p);
    return p;
  };

  // table helper (world position of a seat relative to a table)
  const seat = (tx: number, tz: number, r: number, lx: number, lz: number): [number, number] => [
    tx + lx * Math.cos(r) + lz * Math.sin(r),
    tz - lx * Math.sin(r) + lz * Math.cos(r),
  ];

  // --- table 1: cards
  {
    const [ax, az] = seat(-6, 5.6, 0.1, -0.6, 0.64);
    const [bx, bz] = seat(-6, 5.6, 0.1, 0.6, -0.64);
    make("inmate", ax, az, Math.PI + 0.1, "sitCards");
    make("inmate", bx, bz, 0.1, "sitCards");
  }
  // --- table 2: writing + resting
  {
    const [ax, az] = seat(6.5, 6.3, -0.15, 0.6, 0.64);
    const [bx, bz] = seat(6.5, 6.3, -0.15, -0.6, -0.64);
    make("inmate", ax, az, Math.PI - 0.15, "sitWrite");
    make("inmate", bx, bz, -0.15, "sit", { top: "white" });
  }
  // --- table 3
  {
    const [ax, az] = seat(-13.5, 9.5, 0.4, 0.6, 0.64);
    make("inmate", ax, az, Math.PI + 0.4, "sit");
  }
  // --- chatting group
  make("inmate", 11.3, 8.2, 2.4, "crossed", { skin: SKINS[2] });
  make("inmate", 12.2, 7.5, -0.9, "pockets", { skin: SKINS[4], top: "orange" });

  // --- TV watchers
  make("inmate", -18.8, 6.6, -Math.PI / 2, "sit", { y: 0.02, watch: false });
  make("inmate", -18.8, 7.7, -Math.PI / 2, "sit", { y: 0.02 });
  make("inmate", -17.6, 8.4, -Math.PI / 2, "sit", { y: 0.02, top: "grey" });
  // --- phones
  make("inmate", 21.15, 4.25, Math.PI / 2, "phone");
  make("inmate", 21.2, 5.2, Math.PI / 2 + 0.2, "lean");

  // --- walking inmates
  make("inmate", -16, 4, 0, "stand", {
    speed: 1.0,
    path: [
      { x: -16, z: 4, wait: 1.5 },
      { x: 14, z: 4 },
      { x: 14.5, z: 11, wait: 2.5 },
      { x: -16, z: 11.5 },
    ],
  });
  const w2 = make("inmate", -14, 1.0, Math.PI / 2, "stand", {
    speed: 1.1,
    watch: true,
    path: [
      { x: 13, z: 0.95, wait: 5 },
      { x: -13, z: 0.95, wait: 8 },
    ],
  });
  w2.root.position.x = -9;
  const w3 = make("inmate", 8, 14.3, -Math.PI / 2, "stand", {
    speed: 1.05,
    path: [
      { x: -15, z: 14.2, wait: 4 },
      { x: 15, z: 14.3, wait: 4 },
    ],
  });
  w3.root.position.x = 2;

  // --- guards
  const g1 = make("guard", 14, 12, Math.PI, "stand", {
    detail: "low",
    speed: 1.1,
    watch: true,
    skin: SKINS[1],
    path: [
      { x: 14, z: 12, wait: 1 },
      { x: -6, z: 12, wait: 3 },
      { x: -6, z: 3.2, wait: 1.5 },
      { x: 4, z: 1.0, wait: 6 },
      { x: 14, z: 3.2, wait: 1 },
    ],
  });
  g1.root.position.set(6, 0, 12);
  const g2 = make("guard", -18, 0.8, Math.PI / 2, "stand", {
    y: 3.0,
    speed: 1.0,
    skin: SKINS[0],
    path: [
      { x: -18, z: 0.8, wait: 2 },
      { x: 17, z: 0.8, wait: 3 },
    ],
  });
  g2.root.position.x = -3;
  // desk guard
  make("guard", -10.5, 13.0, Math.PI, "sitWrite", { skin: SKINS[3], y: 0.0 });

  // --- upper tier (near block) leaning on rail
  make("inmate", -8.2, 1.15, 0, "rail", { y: 3.0 });
  make("inmate", -7.4, 1.2, 0.2, "rail", { y: 3.0, top: "white" });
  make("inmate", 6.4, 1.1, 0.1, "rail", { y: 3.0 });
  // upper cell standing at bars (near block, inside cells)
  make("inmate", -11.6, -0.45, 0, "bars", { y: 3.0 });
  make("inmate", 12.2, -0.45, 0, "bars", { y: 3.0 });
  // --- far block upper tier
  make("inmate", 5.2, 13.8, Math.PI, "rail", { y: 3.0 });
  make("inmate", 9.4, 13.7, Math.PI + 0.2, "rail", { y: 3.0 });
  make("inmate", -3.6, 15.45, Math.PI, "bars", { y: 3.0 });
  make("inmate", 11.0, 15.45, Math.PI, "bars", { y: 3.0 });
  // far block ground cells at bars
  const farBars = [-15.2, -7.6, 0.6, 8.6, 12.5, -3.4];
  farBars.forEach((x, i) => {
    make("inmate", x, 15.45, Math.PI, i % 3 === 2 ? "pockets" : "bars", { watch: i === 2 });
  });
  // pacing
  make("inmate", 4.4, 16.8, 0, "stand", {
    speed: 0.8,
    path: [
      { x: 3.6, z: 16.9, wait: 0.3 },
      { x: 5.2, z: 16.9, wait: 0.3 },
    ],
  });

  return { all, watchers };
}

/** the guard who walks in during the intro */
export function makeIntroGuard(scene: THREE.Object3D, A: Assets, onStep: (p: Person, jingle: boolean) => void) {
  const g = new Person(A, { kind: "guard", skin: 0xd8a47c, hair: 0x1b1612, hairStyle: "short", beard: false, height: 1.03, build: 1.08, detail: "high" });
  g.setPosition(-11, 0, 1.15, Math.PI / 2);
  g.setPose("stand", true);
  g.onStep = onStep;
  g.root.visible = false;
  scene.add(g.root);
  return g;
}

/** a spare guard for the duties (dinner warning, patrol, the ones who charge) */
export function makeGuard(
  scene: THREE.Object3D,
  A: Assets,
  onStep: (p: Person, jingle: boolean) => void,
  o: { skin?: number; height?: number; build?: number; detail?: "high" | "low" } = {},
) {
  const g = new Person(A, {
    kind: "guard",
    skin: o.skin ?? 0xd8a47c,
    hair: 0x1b1612,
    hairStyle: "short",
    beard: false,
    height: o.height ?? 1.02,
    build: o.build ?? 1.06,
    detail: o.detail ?? "high",
  });
  g.setPose("stand", true);
  g.onStep = onStep;
  g.root.visible = false;
  scene.add(g.root);
  return g;
}
