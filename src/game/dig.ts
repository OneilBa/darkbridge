import * as THREE from "three";
import { Assets } from "./assets";

/**
 * The wall job.
 *
 * Three stacked layers so the hole reads like real demolition:
 *   1. glazed tiles       – thin, pop off first, ring as they land
 *   2. concrete blocks    – coarse sedond layer, crumble away as the hole grows
 *   3. the void in the wall – near-black recess that turns into the hole proper
 *
 * Everything that comes off becomes physics debris: it falls with gravity,
 * bounces, and settles into a height-mapped rubble pile on the floor.
 */

interface Unit {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  rot: number;
  /** progress value at which this piece lets go */
  at: number;
  alive: boolean;
  col: number;
  row: number;
}

interface Chunk {
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  axis: THREE.Vector3;
  spin: number;
  s: number;
  rest: boolean;
  life: number;
}

interface DustP {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  max: number;
  size: number;
}

export interface DigHooks {
  /** a swing landed */
  onStrike?: (power: number, local: THREE.Vector3) => void;
  /** wall material let go (sound of tile / block hitting the deck) */
  onChunk?: (local: THREE.Vector3, size: number, tile: boolean) => void;
  /** the wall is open */
  onBreak?: () => void;
}

const DUST_N = 260;
const CHUNK_N = 300;

export class DigSite {
  readonly group = new THREE.Group();
  /** 0..1 — how much of the wall is gone */
  progress = 0;
  complete = false;

  private tiles: Unit[] = [];
  private blocks: Unit[] = [];
  private tileMesh: THREE.InstancedMesh;
  private blockMesh: THREE.InstancedMesh;
  private tilesAlive: number;
  private blocksAlive: number;

  private chunks: Chunk[] = [];
  private chunkMesh: THREE.InstancedMesh;
  private chunkHead = 0;

  private dust: DustP[] = [];
  private dustPos: Float32Array;
  private dustLife: Float32Array;
  private dustSize: Float32Array;
  private dustGeo: THREE.BufferGeometry;
  private dustHead = 0;

  private floorDust: THREE.Mesh;
  private holeGlow: THREE.Mesh;

  private pile: Float32Array;
  private pileW = 11;
  private pileH = 9;

  private strikeCount = 0;
  private hooks: DigHooks;
  private baseY: number;
  private target: THREE.Vector3;
  private rnd = mulberry(0x5eed1);

  constructor(A: Assets, wall: { center: THREE.Vector3; normal: THREE.Vector3; width: number; height: number }, hooks: DigHooks = {}) {
    this.hooks = hooks;
    this.baseY = wall.center.y;
    this.target = wall.center.clone();

    this.group.position.copy(wall.center);
    if (wall.normal.z < 0) this.group.rotation.y = Math.PI;

    const W = wall.width;
    const H = wall.height;

    /* ------------------------------ layers ------------------------------ */
    const shell = new THREE.Mesh(new THREE.BoxGeometry(W * 1.12, H * 1.08, 0.42), new THREE.MeshStandardMaterial({
      color: 0x14130f, roughness: 1, metalness: 0, side: THREE.BackSide,
    }));
    shell.position.set(0, 0, -0.23);
    shell.receiveShadow = false;
    this.group.add(shell);

    /* tiles: 9 x 13 = 117 little glazed squares */
    const tCols = 9;
    const tRows = 13;
    const tW = (W / tCols) * 1.04;
    const tH = (H / tRows) * 1.03;
    const tiles: Unit[] = [];
    for (let r = 0; r < tRows; r++) {
      for (let c = 0; c < tCols; c++) {
        const off = r % 2 ? 0 : 0;
        tiles.push({
          x: (c - (tCols - 1) / 2) * (W / tCols) + off,
          y: (r - (tRows - 1) / 2) * (H / tRows),
          z: 0.012,
          w: tW, h: tH, d: 0.016,
          rot: (this.rnd() - 0.5) * 0.05,
          at: 0, alive: true, col: c, row: r,
        });
      }
    }
    this.order(tiles, 0, 0.58);
    this.tiles = tiles;
    this.tilesAlive = tiles.length;

    /* concrete course behind: 5 x 7 = 35 blocks, staggered joints */
    const bCols = 5;
    const bRows = 7;
    const bW = (W / bCols) * 1.06;
    const bH = (H / bRows) * 1.04;
    const blocks: Unit[] = [];
    for (let r = 0; r < bRows; r++) {
      for (let c = 0; c < bCols; c++) {
        const dx = r % 2 ? W / bCols / 2 : 0;
        blocks.push({
          x: (c - (bCols - 1) / 2) * (W / bCols) + dx,
          y: (r - (bRows - 1) / 2) * (H / bRows),
          z: -0.028,
          w: bW, h: bH, d: 0.07,
          rot: (this.rnd() - 0.5) * 0.04,
          at: 0, alive: true, col: c, row: r,
        });
      }
    }
    this.order(blocks, 0.24, 0.96);
    this.blocks = blocks;
    this.blocksAlive = blocks.length;

    const unitGeo = new THREE.BoxGeometry(1, 1, 1);
    scaleUV(unitGeo, (W / tCols) / 1.2, (H / tRows) / 1.2);
    this.tileMesh = new THREE.InstancedMesh(unitGeo, A.m.tile, tiles.length);
    this.tileMesh.castShadow = true;
    this.tileMesh.receiveShadow = true;
    this.tileMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.tileMesh);

    const blockGeo = new THREE.BoxGeometry(1, 1, 1);
    scaleUV(blockGeo, (W / bCols) / 2.4, (H / bRows) / 2.4);
    this.blockMesh = new THREE.InstancedMesh(blockGeo, A.m.concrete, blocks.length);
    this.blockMesh.castShadow = true;
    this.blockMesh.receiveShadow = true;
    this.blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.blockMesh);

    this.pack(this.tiles, this.tileMesh, A.m.tile, 0);
    this.pack(this.blocks, this.blockMesh, A.m.concrete, 1);
    tint(this.tileMesh, tiles.length, 0.06, this.rnd);
    tint(this.blockMesh, blocks.length, 0.1, this.rnd);

    /* ----------------------------- debris ------------------------------ */
    this.chunkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), A.m.rubble, CHUNK_N);
    this.chunkMesh.castShadow = true;
    this.chunkMesh.receiveShadow = true;
    this.chunkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chunkMesh.count = 0;
    this.chunkMesh.frustumCulled = false;
    this.group.add(this.chunkMesh);

    this.pile = new Float32Array(this.pileW * this.pileH);

    /* ------------------------------ dust ------------------------------- */
    this.dustPos = new Float32Array(DUST_N * 3);
    this.dustLife = new Float32Array(DUST_N);
    this.dustSize = new Float32Array(DUST_N);
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute("position", new THREE.BufferAttribute(this.dustPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.dustGeo.setAttribute("aLife", new THREE.BufferAttribute(this.dustLife, 1).setUsage(THREE.DynamicDrawUsage));
    this.dustGeo.setAttribute("aSize", new THREE.BufferAttribute(this.dustSize, 1).setUsage(THREE.DynamicDrawUsage));
    const dustMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: A.m.blob.map },
        uColor: { value: new THREE.Color(0xbdb4a2) },
      },
      vertexShader: /* glsl */ `
        attribute float aLife;
        attribute float aSize;
        varying float vLife;
        void main() {
          vLife = aLife;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (420.0 / max(0.2, -mv.z)) * (1.35 - 0.5 * aLife);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform vec3 uColor;
        varying float vLife;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          float a = t.a * vLife * 0.5;
          if (a < 0.004) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const pts = new THREE.Points(this.dustGeo, dustMat);
    pts.frustumCulled = false;
    this.group.add(pts);

    /* dust smeared across the tiles under the hole */
    this.floorDust = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      map: A.m.blob.map, color: 0x8d8578, transparent: true, opacity: 0,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    }));
    this.floorDust.rotation.x = -Math.PI / 2;
    this.floorDust.position.set(0, -this.baseY + 0.009, 0.18);
    this.group.add(this.floorDust);

    /* faint light spilling out of the hole at night — sells the depth */
    this.holeGlow = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.8, H * 0.8), new THREE.MeshBasicMaterial({
      color: 0x2a3a52, transparent: true, opacity: 0, depthWrite: false,
    }));
    this.holeGlow.position.set(0, 0, -0.415);
    this.group.add(this.holeGlow);
  }

  /**
   * Radial ordering: the hole eats outward from the middle, each piece letting
   * go at its own radius. Pieces past ~0.9 of the half-size never go — that
   * permanent ring keeps a ragged, hand-made edge instead of a cut rectangle.
   */
  private order(units: Unit[], from: number, to: number) {
    const halfW = 0.3;
    const halfH = 0.46;
    const scored = units.map((u) => {
      const dNorm = Math.hypot(u.x / halfW, u.y / halfH);
      const edge = 0.74 + this.rnd() * 0.22;
      return { u, dNorm, edge };
    });
    for (const s of scored) {
      if (s.dNorm > s.edge) s.u.at = Infinity;
      else s.u.at = from + (to - from) * Math.pow(s.dNorm / s.edge, 0.85);
    }
  }

  private pack(units: Unit[], mesh: THREE.InstancedMesh, mat: THREE.Material, variant: number) {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    let n = 0;
    for (const u of units) {
      if (!u.alive) continue;
      e.set(0, 0, u.rot);
      q.setFromEuler(e);
      m.compose(new THREE.Vector3(u.x, u.y, u.z), q, new THREE.Vector3(u.w, u.h, u.d));
      mesh.setMatrixAt(n, m);
      n++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    void mat;
    void variant;
  }

  /* ---------------------------- pile helpers --------------------------- */
  private pileIndex(x: number, z: number) {
    const cx = Math.floor(((x + 0.45) / 0.95) * this.pileW);
    const cz = Math.floor(((z + 0.62) / 0.86) * this.pileH);
    if (cx < 0 || cz < 0 || cx >= this.pileW || cz >= this.pileH) return -1;
    return cz * this.pileW + cx;
  }

  private pileAt(x: number, z: number) {
    const i = this.pileIndex(x, z);
    return i < 0 ? 0 : this.pile[i];
  }

  private pileAdd(x: number, z: number, h: number) {
    const i = this.pileIndex(x, z);
    if (i < 0) return;
    // spill a little into the neighbours so the heap has shoulders
    this.pile[i] = Math.min(0.34, this.pile[i] + h);
    if (h > 0.02) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = this.pileIndex(x + dx * 0.09, z + dz * 0.09);
        if (j >= 0) this.pile[j] = Math.min(0.3, this.pile[j] + h * 0.34);
      }
    }
  }

  /* ------------------------------ spawning ----------------------------- */
  private spawnChunk(x: number, y: number, z: number, s: number, tile: boolean) {
    const c: Chunk = {
      p: new THREE.Vector3(x + (this.rnd() - 0.5) * s * 0.6, y + (this.rnd() - 0.5) * s * 0.6, z),
      v: new THREE.Vector3(
        (this.rnd() - 0.5) * 0.9,
        -0.1 - this.rnd() * 0.7,
        0.15 + this.rnd() * (tile ? 0.85 : 1.15),
      ),
      q: new THREE.Quaternion().setFromEuler(new THREE.Euler(this.rnd() * 6, this.rnd() * 6, this.rnd() * 6)),
      axis: new THREE.Vector3(this.rnd() - 0.5, this.rnd() - 0.5, this.rnd() - 0.5).normalize(),
      spin: (this.rnd() - 0.5) * 16,
      s,
      rest: false,
      life: 0,
    };
    // a small share of the pieces ricochet off the far wall of the shower and
    // skitter sideways along the floor — keeps the pour from looking uniform
    if (this.rnd() < 0.22) {
      c.v.x += (this.rnd() - 0.5) * 1.6;
      c.v.y += 0.5 * this.rnd();
    }
    if (this.chunks.length < CHUNK_N) this.chunks.push(c);
    else this.chunks[this.chunkHead] = c;
    this.chunkHead = (this.chunkHead + 1) % CHUNK_N;
    this.chunkMesh.count = Math.min(CHUNK_N, this.chunks.length);
  }

  private spawnDust(x: number, y: number, n: number, spread: number, speed: number) {
    for (let i = 0; i < n; i++) {
      const d: DustP = {
        p: new THREE.Vector3(
          x + (this.rnd() - 0.5) * spread,
          y + (this.rnd() - 0.5) * spread,
          0.02 + this.rnd() * 0.05,
        ),
        v: new THREE.Vector3(
          (this.rnd() - 0.5) * speed,
          (this.rnd() - 0.35) * speed * 0.9,
          0.1 + this.rnd() * speed,
        ),
        life: 1,
        max: 0.7 + this.rnd() * 1.5,
        size: 0.05 + this.rnd() * 0.13,
      };
      if (this.dust.length < DUST_N) this.dust.push(d);
      else this.dust[this.dustHead] = d;
      this.dustHead = (this.dustHead + 1) % DUST_N;
    }
  }

  /* ------------------------------- frames ------------------------------ */
  /** one swipe of the hands has landed: bite a little more wall away.
   *  Returns the world-space point of the impact (for sound / shake). */
  strike() {
    this.group.updateMatrixWorld();
    if (this.complete) return this.strikePoint();
    this.strikeCount++;
    this.progress = Math.min(1, this.progress + 0.019 + this.rnd() * 0.004);
    this.reveal();
    const local = this.strikeFx();
    return this.group.localToWorld(local);
  }

  update(dt: number) {
    this.reveal();
    this.stepChunks(dt);
    this.stepDust(dt);

    // ground dust creeps outward as the hole opens
    const p = this.progress;
    this.floorDust.scale.setScalar(0.7 + p * 1.5);
    (this.floorDust.material as THREE.MeshBasicMaterial).opacity = Math.min(0.5, p * 0.72);
    (this.holeGlow.material as THREE.MeshBasicMaterial).opacity = p > 0.5 ? (p - 0.5) * 0.5 : 0;
  }

  /** grit and dust where the fists just hit */
  private strikeFx() {
    const ang = this.rnd() * Math.PI * 2;
    const rad = Math.pow(this.rnd(), 0.7) * 0.16;
    const lx = Math.cos(ang) * rad;
    const ly = Math.sin(ang) * rad;
    this.spawnDust(lx, ly, 9 + Math.floor(this.rnd() * 7), 0.2, 0.55);
    // a thin trickle of grit that keeps falling between swings
    this.spawnDust(lx * 0.5, ly - 0.12, 4, 0.12, 0.22);
    const p = new THREE.Vector3(lx, ly, 0.05);
    this.hooks.onStrike?.(1, p);
    return p;
  }

  /** cross the threshold for every piece that should have let go by now */
  private reveal() {
    let tDirty = false;
    let bDirty = false;
    for (const u of this.tiles) {
      if (u.alive && this.progress >= u.at) {
        u.alive = false;
        this.tilesAlive--;
        tDirty = true;
        const n = this.rnd() < 0.4 ? 2 : 1;
        for (let i = 0; i < n; i++) this.spawnChunk(u.x, u.y, u.z + 0.02, u.w * (0.7 + this.rnd() * 0.5), true);
        this.spawnDust(u.x, u.y, 3, u.w, 0.4);
        this.hooks.onChunk?.(new THREE.Vector3(u.x, u.y, 0.02), u.w, true);
      }
    }
    for (const u of this.blocks) {
      if (u.alive && this.progress >= u.at) {
        u.alive = false;
        this.blocksAlive--;
        bDirty = true;
        const n = 2 + (this.rnd() < 0.5 ? 1 : 0);
        for (let i = 0; i < n; i++) {
          this.spawnChunk(u.x, u.y, u.z + 0.03, u.w * (0.34 + this.rnd() * 0.42), false);
        }
        this.spawnDust(u.x, u.y, 6, u.h, 0.7);
        this.hooks.onChunk?.(new THREE.Vector3(u.x, u.y, 0.03), u.h, false);
      }
    }
    if (tDirty) this.pack(this.tiles, this.tileMesh, this.tileMesh.material as THREE.Material, 0);
    if (bDirty) this.pack(this.blocks, this.blockMesh, this.blockMesh.material as THREE.Material, 1);
    void this.tilesAlive;
    void this.blocksAlive;

    if (!this.complete && this.progress >= 1) {
      this.complete = true;
      this.kickDustBurst();
      this.hooks.onBreak?.();
    }
  }

  private kickDustBurst() {
    for (let i = 0; i < 46; i++) {
      this.spawnDust((this.rnd() - 0.5) * 0.5, (this.rnd() - 0.5) * 0.8, 1, 0.1, 1.1);
    }
  }

  private stepChunks(dt: number) {
    const m = new THREE.Matrix4();
    const scl = new THREE.Vector3();
    const dq = new THREE.Quaternion();
    let any = false;
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i];
      if (!c.rest) {
        any = true;
        c.v.y -= 9.4 * dt;
        c.v.multiplyScalar(1 - dt * 0.5);
        c.p.addScaledVector(c.v, dt);
        if (c.spin) {
          dq.setFromAxisAngle(c.axis, c.spin * dt);
          c.q.premultiply(dq);
        }
        const floorH = this.pileAt(c.p.x, c.p.z) + c.s * 0.32;
        const ground = -this.baseY + 0.006 + floorH;
        if (c.p.y <= ground) {
          c.p.y = ground;
          if (Math.abs(c.v.y) < 1.15 && c.v.lengthSq() < 2.6) {
            c.rest = true;
            c.v.set(0, 0, 0);
            c.spin = 0;
            // lie flat-ish so the heap reads as dumped rubble
            c.q.setFromEuler(new THREE.Euler((this.rnd() - 0.5) * 0.5, this.rnd() * 6.28, (this.rnd() - 0.5) * 0.5));
            this.pileAdd(c.p.x, c.p.z, c.s * 0.5);
          } else {
            c.v.y = Math.abs(c.v.y) * 0.32;
            c.v.x *= 0.62;
            c.v.z *= 0.62;
            c.spin *= 0.5;
            if (c.v.lengthSq() > 0.4) this.spawnDust(c.p.x, c.p.y, 1, 0.05, 0.25);
          }
        }
        // do not let debris escape the little bathroom
        if (c.p.z > 1.05) { c.p.z = 1.05; c.v.z *= -0.3; }
        if (c.p.x < -0.55) { c.p.x = -0.55; c.v.x *= -0.3; }
        if (c.p.x > 0.5) { c.p.x = 0.5; c.v.x *= -0.3; }
      }
      scl.set(c.s, c.s * (0.55 + (i % 3) * 0.22), c.s * (0.6 + (i % 5) * 0.12));
      m.compose(c.p, c.q, scl);
      this.chunkMesh.setMatrixAt(i, m);
    }
    if (any || this.chunks.length) this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  private stepDust(dt: number) {
    const pos = this.dustPos;
    const life = this.dustLife;
    const size = this.dustSize;
    for (let i = 0; i < DUST_N; i++) {
      const d = this.dust[i];
      if (!d) {
        life[i] = 0;
        continue;
      }
      d.life -= dt / d.max;
      if (d.life <= 0) {
        life[i] = 0;
        this.dust[i] = undefined as unknown as DustP;
        continue;
      }
      d.v.y -= 0.35 * dt;
      d.v.multiplyScalar(1 - dt * 1.4);
      d.p.addScaledVector(d.v, dt);
      // dust settles on the floor instead of sinking through it
      const g = -this.baseY + 0.01;
      if (d.p.y < g) { d.p.y = g; d.v.set(d.v.x * 0.4, 0, d.v.z * 0.4); }
      pos[i * 3] = d.p.x;
      pos[i * 3 + 1] = d.p.y;
      pos[i * 3 + 2] = d.p.z;
      life[i] = Math.max(0, d.life);
      size[i] = d.size;
    }
    (this.dustGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.attributes.aLife as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
  }

  /** world-space point the hands should strike */
  strikePoint(out = new THREE.Vector3()) {
    return out.copy(this.target).add(new THREE.Vector3(0, 0, 0.02));
  }

  get broken() {
    return this.complete;
  }
}

/** squeeze each instance's UVs into a small patch of the tiling texture */
function scaleUV(geo: THREE.BufferGeometry, sx: number, sy: number) {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * sx + 0.13, uv.getY(i) * sy + 0.21);
  uv.needsUpdate = true;
}

/** subtle per-piece value spread so the wall does not look like one material */
function tint(mesh: THREE.InstancedMesh, n: number, amt: number, rnd: () => number) {
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const v = 1 - amt * 0.5 + rnd() * amt;
    c.setRGB(v * (0.96 + rnd() * 0.08), v * (0.96 + rnd() * 0.06), v * (0.94 + rnd() * 0.08));
    mesh.setColorAt(i, c);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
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
