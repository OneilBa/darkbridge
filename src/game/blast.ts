import * as THREE from "three";
import type { Assets } from "./assets";
import { wbox } from "./util";

/* ------------------------------------------------------------------ */
/*  procedural particle textures                                      */
/* ------------------------------------------------------------------ */

function canvasTex(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void) {
  const cv = document.createElement("canvas");
  cv.width = size;
  cv.height = size;
  const c = cv.getContext("2d");
  if (!c) throw new Error("no 2d context");
  draw(c, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let softTex: THREE.Texture | null = null;
function soft() {
  if (!softTex) {
    softTex = canvasTex(64, (c, s) => {
      const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.35, "rgba(255,255,255,0.55)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
  }
  return softTex;
}

let skyTex: THREE.Texture | null = null;
/** warm at the bottom, cold at the top: daylight seen through the hole */
function skyGrad() {
  if (!skyTex) {
    skyTex = canvasTex(64, (c, s) => {
      const g = c.createLinearGradient(0, s, 0, 0);
      g.addColorStop(0, "rgba(255,247,231,1)");
      g.addColorStop(0.45, "rgba(246,249,255,1)");
      g.addColorStop(1, "rgba(214,230,255,1)");
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
  }
  return skyTex;
}

let puffTex: THREE.Texture | null = null;
function puff() {
  if (!puffTex) {
    puffTex = canvasTex(128, (c, s) => {
      c.clearRect(0, 0, s, s);
      for (let i = 0; i < 26; i++) {
        const r = s * (0.12 + Math.random() * 0.2);
        const x = s / 2 + (Math.random() - 0.5) * s * 0.5;
        const y = s / 2 + (Math.random() - 0.5) * s * 0.5;
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, "rgba(255,255,255,0.5)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        c.fillStyle = g;
        c.beginPath();
        c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
      }
      // knock the edges back out so it never shows a square
      const g = c.createRadialGradient(s / 2, s / 2, s * 0.15, s / 2, s / 2, s * 0.5);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,1)");
      c.globalCompositeOperation = "destination-out";
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
      c.globalCompositeOperation = "source-over";
    });
  }
  return puffTex;
}

/* ------------------------------------------------------------------ */

interface Piece {
  p: THREE.Vector3;
  v: THREE.Vector3;
  rot: THREE.Euler;
  spin: THREE.Vector3;
  s: THREE.Vector3;
  rest: boolean;
}

interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
  hole: boolean;
}

export interface BreachOpts {
  /** x of the wall's inner face (the dado face, which sits proud) */
  x: number;
  /** z on the wall where the charge goes off */
  z: number;
  width?: number;
  height?: number;
}

const GRAV = 9.4;

/**
 * The wall at the end of the mess hall, rigged to come down.
 *
 * Before the blast a plain slab sits a few centimetres proud of the real wall
 * (same materials, so it is invisible). Behind it waits a blinding plate of
 * daylight and a fractured ring of masonry. Detonate: the slab vanishes, the
 * daylight floods, the broken ring is left holding a jagged hole, and a few
 * dozen chunks of wall get thrown into the hall and settle on the floor.
 */
export class Breach {
  readonly group = new THREE.Group();
  /** centre of the hole, in world space */
  readonly hole = new THREE.Vector3();
  /** what the camera should be looking at */
  readonly aim = new THREE.Vector3();
  /** a spot just inside the hall, in front of the hole */
  readonly entry = new THREE.Vector3();
  /** 0..1 white-hot, for the post pass */
  flash = 0;

  private W: number;
  private H: number;
  private t = -1;
  private said = new Set<number>();

  private cover: THREE.Mesh[] = [];
  private rim!: THREE.InstancedMesh;
  private rimCells: Cell[] = [];
  private rock!: THREE.InstancedMesh;
  private pieces: Piece[] = [];

  private sunPlate!: THREE.Mesh;
  private halo!: THREE.Mesh;
  private pool!: THREE.Mesh;
  private beams: THREE.Mesh[] = [];
  private fire: THREE.Mesh[] = [];
  private sparks!: THREE.Points;
  private sparkV!: Float32Array;
  private sparkP!: Float32Array;
  private sparkLife!: Float32Array;
  private smoke: { s: THREE.Sprite; v: THREE.Vector3; life: number; max: number; size: number }[] = [];
  private dust: { s: THREE.Sprite; v: THREE.Vector3; life: number; max: number; size: number }[] = [];
  private shock: THREE.Mesh[] = [];
  private flashLight!: THREE.PointLight;
  private emberLight!: THREE.PointLight;
  private sun!: THREE.DirectionalLight;
  private dummy = new THREE.Object3D();

  /** called when the rim gives up a second time, so the room can hear it */
  onCollapse: (() => void) | null = null;

  constructor(private A: Assets, opts: BreachOpts) {
    const W = (this.W = opts.width ?? 6);
    const H = (this.H = opts.height ?? 3.9);
    const g = this.group;
    g.position.set(opts.x, 0, opts.z);
    // local +z points into the hall, local +x runs along the wall
    g.rotation.y = Math.PI / 2;
    g.updateMatrixWorld(true);

    this.hole.copy(this.toWorld(0, 1.72, 0.2));
    this.aim.copy(this.toWorld(0, 2.1, 0.4));
    this.entry.copy(this.toWorld(0, 0, 2.4));

    this.buildCover(W, H);
    this.buildHole(W, H);
    this.buildLight();
    this.buildFire();
    this.buildDebris();
    this.buildDust();
    this.updateInstances();
  }

  private toWorld(x: number, y: number, z: number) {
    return this.group.localToWorld(new THREE.Vector3(x, y, z));
  }

  /* ---------------------------- build ---------------------------- */

  private buildCover(W: number, H: number) {
    const m = this.A.m;
    const up = wbox(W, H - 1.3, 0.09, m.wallHall, 2.4, [2.25, 0.54]);
    up.position.set(0, 1.3 + (H - 1.3) / 2, 0.045);
    up.castShadow = false;
    const lo = wbox(W, 1.3, 0.09, m.wallHallLow, 2.4, [2.17, 0]);
    lo.position.set(0, 0.65, 0.045);
    lo.castShadow = false;
    this.cover.push(up, lo);
    this.group.add(up, lo);
  }

  /** distance field of the hole: < 1 is gone, > 1 is still wall */
  private holeD(x: number, y: number) {
    const dx = x / 2.05;
    const dy = (y - 1.74) / 1.76;
    const ang = Math.atan2(dy, dx);
    const wob = 1 + 0.1 * Math.sin(3 * ang + 1.1) + 0.07 * Math.sin(5 * ang + 2.3) + 0.04 * Math.sin(7 * ang - 0.6);
    return Math.hypot(dx, dy) / wob;
  }

  private buildHole(W: number, H: number) {
    const nx = 11;
    const ny = 8;
    const cw = W / nx;
    const ch = H / ny;
    const cells: Cell[] = [];
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) {
        const x = -W / 2 + cw * (c + 0.5);
        const y = ch * (r + 0.5);
        cells.push({ x, y, w: cw, h: ch, hole: this.holeD(x, y) < 0.94 });
      }
    }
    this.rimCells = cells.filter((c) => !c.hole);

    /* the broken ring left around the hole */
    const shout = Math.max(1, this.rimCells.length);
    const geo = wbox(0.62, 0.55, 0.11, this.A.m.wallHall, 2.4).geometry;
    const rim = new THREE.InstancedMesh(geo, this.A.m.wallHall, shout);
    rim.castShadow = false;
    rim.receiveShadow = true;
    rim.frustumCulled = false;
    rim.visible = false;
    const dado = new THREE.Color(0.41, 0.55, 0.66);
    const plain = new THREE.Color(1, 1, 1);
    this.rimCells.forEach((c, i) => {
      rim.setColorAt(i, c.y < 1.3 ? dado : plain);
      const jx = (Math.random() - 0.5) * 0.05;
      const jy = (Math.random() - 0.5) * 0.05;
      this.dummy.position.set(c.x + jx, c.y + jy, 0.045);
      this.dummy.rotation.set((Math.random() - 0.5) * 0.14, (Math.random() - 0.5) * 0.1, (Math.random() - 0.5) * 0.14);
      this.dummy.scale.set((c.w / 0.62) * 1.08, (c.h / 0.55) * 1.1, 1);
      this.dummy.updateMatrix();
      rim.setMatrixAt(i, this.dummy.matrix);
    });
    rim.instanceMatrix.needsUpdate = true;
    if (rim.instanceColor) rim.instanceColor.needsUpdate = true;
    this.rim = rim;
    this.group.add(rim);

    /* the chunks that actually fly (a few spares for the second collapse) */
    const fly = cells.filter((c) => c.hole);
    const rockGeo = wbox(0.46, 0.4, 0.13, this.A.m.wallHall, 2.4).geometry;
    const cap = fly.length + 12;
    const rock = new THREE.InstancedMesh(rockGeo, this.A.m.wallHall, cap);
    rock.castShadow = false;
    rock.receiveShadow = true;
    rock.frustumCulled = false;
    rock.visible = false;
    rock.count = fly.length;
    this.rock = rock;
    for (const c of fly) {
      const hx = c.x;
      const hy = c.y - 1.74;
      const r = Math.hypot(hx / 2, hy / 1.7) || 1;
      const out = 0.9 + Math.random() * 1.6;
      this.pieces.push({
        p: new THREE.Vector3(c.x + (Math.random() - 0.5) * 0.08, c.y + (Math.random() - 0.5) * 0.08, 0.05),
        v: new THREE.Vector3(
          (hx / r) * out * 1.4 + (Math.random() - 0.5) * 1.2,
          (hy / r) * out * 1.1 + 1.4 + Math.random() * 2.6,
          2.2 + Math.random() * 5.6
        ),
        rot: new THREE.Euler(Math.random() * 3, Math.random() * 3, Math.random() * 3),
        spin: new THREE.Vector3((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12),
        s: new THREE.Vector3(0.55 + Math.random() * 0.7, 0.45 + Math.random() * 0.7, 0.5 + Math.random() * 1.1),
        rest: false,
      });
    }
    fly.forEach((c, i) => rock.setColorAt(i, c.y < 1.3 ? dado : plain));
    if (rock.instanceColor) rock.instanceColor.needsUpdate = true;
    this.group.add(rock);
  }

  private buildLight() {
    const W = this.W;
    const H = this.H;
    /* the daylight waiting on the far side */
    const plateMat = new THREE.MeshBasicMaterial({ map: skyGrad(), color: 0xffffff, toneMapped: false });
    plateMat.color.setRGB(2.6, 2.5, 2.2);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.06, H - 0.06), plateMat);
    plate.position.set(0, H / 2, 0.018);
    plate.visible = false;
    this.sunPlate = plate;
    this.group.add(plate);

    /* bloom halo around the opening */
    const halo = new THREE.Mesh(
      new THREE.PlaneGeometry(W * 1.9, H * 1.9),
      new THREE.MeshBasicMaterial({
        map: soft(), color: 0xffd9a8, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      })
    );
    halo.position.set(0, H / 2, 0.14);
    this.halo = halo;
    this.group.add(halo);

    /* light spilled on the floor in front of the hole */
    const pool = new THREE.Mesh(
      new THREE.PlaneGeometry(W * 1.5, 11),
      new THREE.MeshBasicMaterial({
        map: soft(), color: 0xffe0b0, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      })
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.012, 5.2);
    this.pool = pool;
    this.group.add(pool);

    /* shafts of daylight crossing the room */
    for (let i = 0; i < 3; i++) {
      const cone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.55 + i * 0.25, 1.9 + i * 0.55, 9 + i * 1.5, 14, 1, true),
        new THREE.MeshBasicMaterial({
          map: soft(), color: 0xffe8c4, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
        })
      );
      cone.rotation.x = -Math.PI / 2;
      cone.rotation.z = (Math.random() - 0.5) * 0.5;
      cone.position.set((i - 1) * 0.7, 1.6 + i * 0.35, 4.6);
      cone.visible = false;
      this.beams.push(cone);
      this.group.add(cone);
    }

    this.flashLight = new THREE.PointLight(0xffc890, 0, 46, 2);
    this.flashLight.position.set(0, 1.9, 1.4);
    this.group.add(this.flashLight);

    this.emberLight = new THREE.PointLight(0xff6a1e, 0, 22, 2);
    this.emberLight.position.set(0, 0.9, 2.6);
    this.group.add(this.emberLight);

    /* daylight coming in through the hole */
    this.sun = new THREE.DirectionalLight(0xfff0d2, 0);
    this.sun.position.set(-5, 6.5, -11);
    this.sun.target.position.set(1.5, 0.4, 9);
    this.group.add(this.sun, this.sun.target);
  }

  private buildFire() {
    const layers: [number, number, THREE.Color, number][] = [
      [1.0, 6.2, new THREE.Color(3.4, 1.5, 0.4), 0.55],
      [0.7, 4.4, new THREE.Color(3.8, 2.6, 1.1), 0.45],
      [0.4, 2.9, new THREE.Color(4.2, 3.7, 2.8), 0.3],
    ];
    for (const [s0, s1, col, op] of layers) {
      const mat = new THREE.MeshBasicMaterial({
        map: soft(), color: col, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat);
      m.position.set(0, 1.7, 0.8);
      m.scale.setScalar(s0);
      m.visible = false;
      m.userData.s1 = s1;
      m.userData.op = op;
      this.fire.push(m);
      this.group.add(m);
    }

    /* shock rings: one in the wall plane, one across the floor */
    for (const idx of [0, 1]) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.82, 1, 72),
        new THREE.MeshBasicMaterial({
          color: 0xffe6c0, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
        })
      );
      ring.position.set(0, idx === 0 ? 1.72 : 0.02, idx === 0 ? 0.3 : 0.6);
      if (idx === 1) ring.rotation.x = -Math.PI / 2;
      ring.scale.setScalar(0.5);
      ring.visible = false;
      this.shock[idx] = ring;
      this.group.add(ring);
    }
  }

  private buildDebris() {
    const n = 230;
    this.sparkP = new Float32Array(n * 3);
    this.sparkV = new Float32Array(n * 3);
    this.sparkLife = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.sparkP, 3));
    const mat = new THREE.PointsMaterial({
      map: soft(), color: 0xffb765, size: 0.1, sizeAttenuation: true,
      transparent: true, opacity: 1, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.visible = false;
    this.sparks = pts;
    this.group.add(pts);
  }

  private buildDust() {
    for (let i = 0; i < 30; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: puff(), color: 0x8d8272, transparent: true, opacity: 0,
          depthWrite: false, blending: THREE.NormalBlending, toneMapped: false,
        })
      );
      s.visible = false;
      this.group.add(s);
      this.smoke.push({ s, v: new THREE.Vector3(), life: 0, max: 1, size: 1 });
    }
    for (let i = 0; i < 14; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: puff(), color: 0x9a8f7c, transparent: true, opacity: 0,
          depthWrite: false, blending: THREE.NormalBlending, toneMapped: false,
        })
      );
      s.visible = false;
      this.group.add(s);
      this.dust.push({ s, v: new THREE.Vector3(), life: 0, max: 1, size: 1 });
    }
  }

  /* --------------------------- detonate --------------------------- */

  detonate() {
    if (this.t >= 0) return;
    this.t = 0;
    this.flash = 1;
    for (const c of this.cover) c.visible = false;
    this.rim.visible = true;
    this.rock.visible = true;
    this.sunPlate.visible = true;
    this.sparks.visible = true;
    this.sparks.geometry.computeBoundingSphere();
    for (const b of this.beams) b.visible = true;
    for (const f of this.fire) {
      f.visible = true;
      f.scale.setScalar(0.35);
    }
    for (const s of this.shock) s.visible = true;

    /* sparks out of the hole */
    const n = this.sparkLife.length;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.6;
      this.sparkP[i * 3] = Math.cos(a) * r * 1.2;
      this.sparkP[i * 3 + 1] = 1.74 + Math.sin(a) * r * 0.9;
      this.sparkP[i * 3 + 2] = 0.15;
      const sp = 3 + Math.random() * 12;
      const dir = new THREE.Vector3(Math.cos(a) * 0.9, Math.sin(a) * 0.7 + 0.5, 1.6).normalize();
      this.sparkV[i * 3] = dir.x * sp * (0.5 + Math.random());
      this.sparkV[i * 3 + 1] = dir.y * sp * (0.5 + Math.random());
      this.sparkV[i * 3 + 2] = dir.z * sp * (0.6 + Math.random() * 1.2);
      this.sparkLife[i] = 0.5 + Math.random() * 1.7;
    }
    (this.sparks.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    /* the smoke that comes after the light */
    for (let i = 0; i < this.smoke.length; i++) {
      const s = this.smoke[i];
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.7;
      s.s.position.set(Math.cos(a) * r * 1.3, 1.7 + Math.sin(a) * r, 0.4 + Math.random() * 0.9);
      s.s.scale.setScalar(1.4 + Math.random() * 1.6);
      s.v.set((Math.random() - 0.5) * 1.2, 0.9 + Math.random() * 1.9, 1.1 + Math.random() * 2.2);
      s.max = 4.5 + Math.random() * 4;
      s.life = s.max + i * 0.06;
      s.size = 2.2 + Math.random() * 3.4;
      s.s.visible = true;
      (s.s.material as THREE.SpriteMaterial).opacity = 0;
    }
    for (let i = 0; i < this.dust.length; i++) {
      const d = this.dust[i];
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 2.4;
      d.s.position.set(Math.cos(a) * r, 0.35 + Math.random() * 0.7, 0.5);
      d.s.scale.setScalar(1.6 + Math.random() * 2);
      d.v.set((Math.random() - 0.5) * 3.4, 0.4 + Math.random() * 1.1, 2.2 + Math.random() * 4.6);
      d.max = 1.8 + Math.random() * 2.4;
      d.life = d.max + i * 0.04;
      d.size = 3.4 + Math.random() * 3.6;
      d.s.visible = true;
      (d.s.material as THREE.SpriteMaterial).opacity = 0;
    }
  }

  /* ---------------------------- update ---------------------------- */

  update(dt: number) {
    this.flash = Math.max(0, this.flash - dt * 3.4);

    /* unlit wall keeps the pieces still */
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;

    /* fireball */
    const grow = Math.min(1, t / 0.5);
    const fade = Math.max(0, 1 - t / 1.15);
    this.fire.forEach((f, i) => {
      const s1 = f.userData.s1 as number;
      const op = f.userData.op as number;
      f.scale.setScalar(0.35 + (s1 - 0.35) * (1 - Math.pow(1 - grow, 3)));
      f.position.z = 0.8 + t * 1.1 * (1 + i * 0.2);
      (f.material as THREE.MeshBasicMaterial).opacity = op * fade * (1 - i * 0.18);
    });

    /* flash light + embers */
    const fl = Math.exp(-t * 4.2);
    this.flashLight.intensity = 2400 * fl + 26 * Math.exp(-t * 0.9);
    this.emberLight.intensity = 90 * Math.exp(-t * 1.3);

    /* the daylight arrives a beat after the light */
    const sunK = Math.min(1, Math.max(0, (t - 0.25) / 1.1));
    this.sun.intensity = 3.4 * sunK;
    (this.halo.material as THREE.MeshBasicMaterial).opacity = 0.62 * sunK;
    (this.pool.material as THREE.MeshBasicMaterial).opacity = 0.3 * sunK;
    const plate = this.sunPlate.material as THREE.MeshBasicMaterial;
    const flick = t < 0.5 ? 0.7 + Math.random() * 0.5 : 1;
    plate.color.setRGB(2.6 * flick, 2.5 * flick, 2.2 * flick);
    this.beams.forEach((b, i) => {
      (b.material as THREE.MeshBasicMaterial).opacity = (0.045 + i * 0.012) * sunK * (0.85 + 0.15 * Math.sin(t * 2.4 + i));
    });

    /* shock rings */
    for (const [i, s] of this.shock.entries()) {
      const k = Math.min(1, t / (i === 0 ? 0.5 : 0.8));
      s.scale.setScalar(0.5 + k * (i === 0 ? 8 : 13));
      (s.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - k) * (i === 0 ? 1 : 0.7);
    }

    /* sparks */
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < this.sparkLife.length; i++) {
      if (this.sparkLife[i] <= 0) {
        this.sparkP[i * 3 + 1] = -999;
        continue;
      }
      this.sparkLife[i] -= dt;
      const i3 = i * 3;
      this.sparkV[i3 + 1] -= GRAV * dt * 0.7;
      this.sparkV[i3] *= 1 - dt * 0.6;
      this.sparkV[i3 + 2] *= 1 - dt * 0.5;
      this.sparkP[i3] += this.sparkV[i3] * dt;
      this.sparkP[i3 + 1] += this.sparkV[i3 + 1] * dt;
      this.sparkP[i3 + 2] += this.sparkV[i3 + 2] * dt;
      if (this.sparkP[i3 + 1] < 0.02) this.sparkLife[i] = 0;
    }
    pos.needsUpdate = true;
    (this.sparks.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - t / 2.2);

    /* smoke */
    for (const s of this.smoke) {
      if (!s.s.visible) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.s.visible = false;
        continue;
      }
      const k = 1 - s.life / s.max;
      s.s.position.addScaledVector(s.v, dt);
      s.v.multiplyScalar(1 - dt * 0.5);
      s.v.y += dt * 0.5;
      s.s.scale.setScalar((1.4 + s.size * Math.min(1, k * 1.6)) * (1 + k * 0.6));
      (s.s.material as THREE.SpriteMaterial).opacity = 0.33 * Math.sin(Math.min(1, k * 3) * Math.PI * 0.5) * (1 - k);
    }
    for (const d of this.dust) {
      if (!d.s.visible) continue;
      d.life -= dt;
      if (d.life <= 0) {
        d.s.visible = false;
        continue;
      }
      const k = 1 - d.life / d.max;
      d.s.position.addScaledVector(d.v, dt);
      d.v.multiplyScalar(1 - dt * 1.4);
      d.s.scale.setScalar(d.size * (0.6 + k * 1.5));
      (d.s.material as THREE.SpriteMaterial).opacity = 0.36 * (1 - k) * Math.min(1, k * 6);
    }

    /* the wall gives up a second time */
    if (t > 1.85 && !this.said.has(1)) {
      this.said.add(1);
      this.collapse();
      this.onCollapse?.();
    }

    this.stepPieces(dt);
  }

  private collapse() {
    /* knock a handful of the surviving ring loose */
    let n = 0;
    for (let i = 0; i < this.rimCells.length && n < 7; i++) {
      if (Math.random() > 0.45) continue;
      const c = this.rimCells[i];
      if (this.holeD(c.x, c.y) > 1.35) continue;
      n++;
      this.pieces.push({
        p: new THREE.Vector3(c.x, c.y, 0.05),
        v: new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.4 + Math.random(), 1.2 + Math.random() * 2.4),
        rot: new THREE.Euler(Math.random(), Math.random(), Math.random()),
        spin: new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6),
        s: new THREE.Vector3(0.9, 0.85, 0.9),
        rest: false,
      });
      this.dummy.position.set(c.x, c.y, 0.05);
      this.dummy.scale.setScalar(0.0001);
      this.dummy.updateMatrix();
      this.rim.setMatrixAt(i, this.dummy.matrix);
    }
    this.rim.instanceMatrix.needsUpdate = true;
    /* a puff of dust off the fresh break */
    const d = this.dust.find((x) => !x.s.visible);
    if (d) {
      d.s.visible = true;
      d.s.position.set(0, 1.2, 0.6);
      d.s.scale.setScalar(2.4);
      d.v.set(0, 0.3, 1.6);
      d.max = 2.2;
      d.life = 2.2;
      d.size = 3.2;
    }
  }

  private stepPieces(dt: number) {
    for (const p of this.pieces) {
      if (p.rest) continue;
      p.v.y -= GRAV * dt;
      p.p.addScaledVector(p.v, dt);
      p.rot.x += p.spin.x * dt;
      p.rot.y += p.spin.y * dt;
      p.rot.z += p.spin.z * dt;
      const half = 0.06;
      if (p.p.y < half) {
        p.p.y = half;
        if (Math.abs(p.v.y) < 2.2) {
          p.v.set(0, 0, 0);
          p.spin.set(0, 0, 0);
          p.rot.x = 0;
          p.rot.z = 0;
          p.rest = true;
        } else {
          p.v.y = -p.v.y * 0.34;
          p.v.x *= 0.55;
          p.v.z *= 0.55;
          p.spin.multiplyScalar(0.5);
        }
      }
      if (p.p.z > 7) {
        p.p.z = 7;
        p.v.z = -Math.abs(p.v.z) * 0.3;
      }
    }
    this.updateInstances();
  }

  private updateInstances() {
    const cap = this.rock.instanceMatrix.count;
    const n = Math.min(this.pieces.length, cap);
    for (let i = 0; i < n; i++) {
      const p = this.pieces[i];
      this.dummy.position.copy(p.p);
      this.dummy.rotation.copy(p.rot);
      this.dummy.scale.copy(p.s);
      this.dummy.updateMatrix();
      this.rock.setMatrixAt(i, this.dummy.matrix);
    }
    this.rock.count = n;
    this.rock.instanceMatrix.needsUpdate = true;
  }
}
