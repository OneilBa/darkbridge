import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import CLIPS from "./anim/clips.json";
import avatarUrl from "./models/avatar.glb?url";
import type { Pose, Waypoint } from "./pose";

/* ------------------------------------------------------------------ */
/*  The avatar: a scanned-ready human (Ready Player Me "Wolf3D" body)   */
/*  on a Mixamo skeleton, with locomotion borrowed from a Mixamo rig.   */
/* ------------------------------------------------------------------ */

type AnimName = "idle" | "walk" | "run";

interface ClipJson {
  dur: number;
  /** ground speed the cycle was authored for, m/s (feet stay planted if the
   *  clip is played at speed / this) */
  speed?: number;
  tracks: { n: string; p: string; t: number[]; v: number[][] }[];
}

export type BodyKind = "rpm" | "agent";

interface Body {
  scene: THREE.Object3D;
  clips: Record<AnimName, THREE.AnimationClip>;
}

/** one template per character mesh; all of them share the Mixamo bone names, so
 *  a single baked clip set drives any of them */
const BODIES: Partial<Record<BodyKind, Body>> = {};
let CLIPSET: Record<AnimName, THREE.AnimationClip> | null = null;
/** authored ground speed per clip, used to keep the feet from skating */
const CLIP_SPEED: Partial<Record<AnimName, number>> = {};

function buildClips(): Record<AnimName, THREE.AnimationClip> {
  const src = CLIPS as unknown as Record<AnimName, ClipJson>;
  const out: Partial<Record<AnimName, THREE.AnimationClip>> = {};
  for (const name of ["idle", "walk", "run"] as AnimName[]) {
    const c = src[name];
    const tracks: THREE.KeyframeTrack[] = [];
    for (const tr of c.tracks) {
      const times = new Float32Array(tr.t);
      const flat: number[] = [];
      for (const v of tr.v) for (const x of v) flat.push(x);
      const values = new Float32Array(flat);
      if (tr.p === "q") tracks.push(new THREE.QuaternionKeyframeTrack(`${tr.n}.quaternion`, times, values));
      else tracks.push(new THREE.VectorKeyframeTrack(`${tr.n}.position`, times, values));
    }
    out[name] = new THREE.AnimationClip(name, c.dur, tracks);
    if (c.speed) CLIP_SPEED[name] = c.speed;
  }
  return out as Record<AnimName, THREE.AnimationClip>;
}

/** the avatar's jacket is a tail coat — cut the tails off so everyone wears a
 *  hip length shirt, otherwise the NPCs read as people in frock coats */
function trimBelow(geo: THREE.BufferGeometry, y: number) {
  const pos = geo.attributes.position;
  const idx = geo.index;
  if (!idx) return;
  const keep: number[] = [];
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i);
    const b = idx.getX(i + 1);
    const c = idx.getX(i + 2);
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    if (cy >= y) keep.push(a, b, c);
  }
  geo.setIndex(keep);
  geo.computeBoundingSphere();
}

/** build a shared template (also used by the offline harness) */
export function initActors(
  scene: THREE.Object3D,
  clips?: Record<AnimName, THREE.AnimationClip>,
  kind: BodyKind = "rpm"
) {
  if (BODIES[kind]) return;
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = false;
      m.receiveShadow = false;
      m.frustumCulled = true;
      if (m.name === "Wolf3D_Outfit_Top") trimBelow(m.geometry, 0.97);
    }
  });
  CLIPSET ??= clips ?? buildClips();
  BODIES[kind] = { scene, clips: clips ?? CLIPSET };
}

export function actorsReady() {
  return !!BODIES.rpm && !!CLIPSET;
}

export async function preloadActors(): Promise<void> {
  if (BODIES.rpm) return;
  const loader = new GLTFLoader();
  const res = await fetch(avatarUrl);
  const buf = await res.arrayBuffer();
  const gltf = await new Promise<{ scene: THREE.Object3D }>((ok, bad) => loader.parse(buf, "", ok, bad));
  initActors(gltf.scene, undefined, "rpm");

  /* the second body lives in public/ so the single-file bundle stays small; if
     it is missing (eg. the html was opened straight off disk) we simply do not
     use it and every NPC falls back to the default body */
  try {
    const base = import.meta.env?.BASE_URL ?? "/";
    const r2 = await fetch(`${base}agent.glb`);
    if (!r2.ok) throw new Error(`agent.glb ${r2.status}`);
    const buf2 = await r2.arrayBuffer();
    const g2 = await new Promise<{ scene: THREE.Object3D }>((ok, bad) => loader.parse(buf2, "", ok, bad));
    initActors(g2.scene, undefined, "agent");
  } catch (err) {
    console.warn("[actors] second body unavailable, using the default one only", err);
  }
}

/* --------------------------- blob shadow --------------------------- */

let blobTex: THREE.Texture | null = null;
function shadowTexture() {
  if (!blobTex) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 64;
    const c = cv.getContext("2d");
    if (c) {
      const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, "rgba(0,0,0,0.62)");
      g.addColorStop(0.55, "rgba(0,0,0,0.3)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = g;
      c.fillRect(0, 0, 64, 64);
    }
    blobTex = new THREE.CanvasTexture(cv);
  }
  return blobTex;
}

/* ------------------------------ fabric ----------------------------- */

const fabricCache = new Map<string, THREE.Texture>();
/** a plain woven cloth so the uniform is not a flat plastic colour */
function fabric(color: string) {
  const hit = fabricCache.get(color);
  if (hit) return hit;
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const c = cv.getContext("2d");
  if (c) {
    c.fillStyle = color;
    c.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 128; i += 2) {
      c.fillStyle = `rgba(255,255,255,${(Math.random() * 0.05).toFixed(3)})`;
      c.fillRect(0, i, 128, 1);
      c.fillStyle = `rgba(0,0,0,${(Math.random() * 0.07).toFixed(3)})`;
      c.fillRect(i, 0, 1, 128);
    }
    for (let i = 0; i < 220; i++) {
      c.fillStyle = `rgba(0,0,0,${(Math.random() * 0.05).toFixed(3)})`;
      c.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  t.userData.baseColour = color; // handy for offline previews
  fabricCache.set(color, t);
  return t;
}

const UNIFORM = {
  inmate: { top: "#c2571c", pants: "#3b4048" },
  guard: { top: "#2f3a48", pants: "#242c38" },
};

/** shirt / smock colours a prisoner might be issued */
const SHIRT: Record<string, string> = {
  orange: "#c2571c",
  white: "#cfc9bd",
  grey: "#6d7278",
  denim: "#3f5670",
  brown: "#6b5a44",
};

export interface ActorOpts {
  kind: "inmate" | "guard";
  body?: BodyKind;
  height?: number;
  build?: number;
  skin?: number;
  beard?: boolean;
  hair?: number;
  hairStyle?: string;
  /** inmate upper body: "bare" leaves the shirt off (bare torso) */
  top?: "bare" | "orange" | "white" | "grey" | "denim" | "brown";
  pants?: keyof typeof SHIRT | string;
  pose?: Pose;
  detail?: "high" | "low";
  variant?: number;
}

const SEATED: Pose[] = ["sit", "sitCards", "sitWrite"];
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);

export class Actor {
  readonly root = new THREE.Group();
  readonly blob: THREE.Mesh;
  readonly headP = new THREE.Object3D();
  kind: "inmate" | "guard";
  speed = 1.1;
  talking = false;
  lookTarget: THREE.Vector3 | null = null;
  onStep: ((a: Actor, jingle: boolean) => void) | null = null;

  private clips: Record<AnimName, THREE.AnimationClip>;
  private mixer: THREE.AnimationMixer;
  private actions: Record<AnimName, THREE.AnimationAction>;
  private cur: AnimName = "idle";
  private body: THREE.Object3D;
  private bones = new Map<string, THREE.Bone>();
  private hipsRest = new THREE.Vector3(0, 1.019, 0.01);
  private head: THREE.Bone | null = null;

  private targets: Waypoint[] = [];
  private loop = true;
  private idx = 0;
  private waiting = 0;
  private heading = 0;
  private headingTarget: number | null = null;
  private curSpeed = 0;
  private resolvers: (() => void)[] = [];
  private stepAcc = 0;
  private seated = false;
  private poseKind: Pose = "stand";
  private lookYaw = 0;
  private lookPitch = 0;
  private headBase = new THREE.Quaternion();
  private headTracks: Partial<Record<AnimName, THREE.Interpolant>> = {};
  private tmpQ = new THREE.Quaternion();
  private tmpQ2 = new THREE.Quaternion();
  private tmpQ3 = new THREE.Quaternion();

  constructor(o: ActorOpts) {
    const body = BODIES[o.body === "agent" && BODIES.agent ? "agent" : "rpm"];
    if (!body) throw new Error("actors not preloaded");
    this.clips = body.clips;
    this.kind = o.kind;
    this.body = cloneSkinned(body.scene);
    this.root.add(this.body);

    /* the skin hex is treated as a tint against a mid "reference" skin so the
       texture (which is already skin coloured) only shifts shade */
    const skinHex = o.skin ?? 0xd9a47c;
    const ref = [0xd9, 0xa4, 0x7c];
    const tint = new THREE.Color(
      Math.min(1.3, Math.max(0.5, ((skinHex >> 16) & 255) / ref[0])),
      Math.min(1.3, Math.max(0.5, ((skinHex >> 8) & 255) / ref[1])),
      Math.min(1.3, Math.max(0.5, (skinHex & 255) / ref[2]))
    );
    const height = o.height ?? 1;
    const build = o.build ?? 1;

    const u = UNIFORM[o.kind];
    /* the RPM body mesh only carries the arms/neck, so the shirt mesh is what
       gives the torso; "bare" is only for the odd character who we still want
       to look shirtless (it leaves a hole, so nothing uses it by default) */
    const bare = o.kind === "inmate" && o.top === "bare";
    const shirtColour = o.kind === "guard" ? u.top : SHIRT[o.top ?? ""] ?? u.top;
    const pantsColour = (o.pants && (SHIRT[o.pants] ?? o.pants)) || u.pants;
    const shirt = fabric(shirtColour);
    const pants = fabric(pantsColour);
    const shoe = fabric("#151719");

    /* the second body comes from a scanned/downloaded mesh whose triangles are not
       all wound the same way: about a tenth of the coat faces inwards, and backface
       culling turns those patches into see-through holes (you look straight into the
       coat). Drawing it two-sided fills them instead. */
    const twoSided = body === BODIES.agent;

    this.body.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      const name = m.name;
      const mat = (m.material as THREE.MeshStandardMaterial).clone();
      if (name === "Wolf3D_Head" || name === "Wolf3D_Body") {
        mat.color.copy(tint);
        mat.roughness = 0.62;
        mat.metalness = 0;
      } else if (name === "Wolf3D_Outfit_Top") {
        m.visible = !bare;
        mat.map = shirt;
        mat.color.setHex(0xffffff);
        mat.roughness = 0.94;
        mat.metalness = 0;
      } else if (name === "Wolf3D_Outfit_Bottom") {
        mat.map = pants;
        mat.color.setHex(0xffffff);
        mat.roughness = 0.94;
        mat.metalness = 0;
      } else if (name === "Wolf3D_Outfit_Footwear") {
        mat.map = shoe;
        mat.color.setHex(0xffffff);
        mat.roughness = 0.55;
        mat.metalness = 0.05;
      } else if (name === "Wolf3D_Beard") {
        m.visible = !!o.beard;
        mat.color.setHex(0x2a211a);
      } else if (name === "Wolf3D_Teeth") {
        mat.roughness = 0.35;
      }
      if (twoSided) mat.side = THREE.DoubleSide;
      m.material = mat;
    });

    this.root.scale.set(height * build, height, height * build);

    this.mixer = new THREE.AnimationMixer(this.body);
    this.actions = {
      idle: this.mixer.clipAction(this.clips.idle),
      walk: this.mixer.clipAction(this.clips.walk),
      run: this.mixer.clipAction(this.clips.run),
    };
    for (const a of Object.values(this.actions)) {
      a.setLoop(THREE.LoopRepeat, Infinity);
      a.clampWhenFinished = false;
      a.enabled = true;
      a.setEffectiveWeight(0);
    }
    for (const name of Object.keys(this.actions) as AnimName[]) {
      const track = this.actions[name].getClip().tracks.find((t) => t.name === "Head.quaternion");
      if (track) this.headTracks[name] = track.createInterpolant();
    }
    this.actions.idle.setEffectiveWeight(1).play();
    this.actions.idle.time = Math.random() * 2.4;

    this.body.traverse((obj) => {
      const b = obj as THREE.Bone;
      if (b.isBone) this.bones.set(b.name, b);
    });
    this.hipsRest.copy(this.bones.get("Hips")?.position ?? new THREE.Vector3());
    this.head = this.bones.get("Head") ?? null;
    if (this.head) {
      this.headBase.copy(this.head.quaternion);
      /* a touch of head size variation so the crowd does not look cloned */
      const v = ((o.variant ?? 0) % 1 + 1) % 1;
      this.head.scale.setScalar(0.97 + v * 0.07);
      this.headP.position.set(0, 0.1, 0.06);
      this.head.add(this.headP);
    }

    this.blob = new THREE.Mesh(
      new THREE.PlaneGeometry(1.05, 1.05),
      new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, opacity: 0.85 })
    );
    this.blob.rotation.x = -Math.PI / 2;
    this.blob.position.y = 0.015;
    this.blob.renderOrder = 1;
    this.root.add(this.blob);

    if (o.pose) this.setPose(o.pose, true);
  }

  /* ------------------------------ pose ------------------------------ */

  setPose(p: Pose, instant = false) {
    const seated = SEATED.indexOf(p) >= 0;
    this.poseKind = p;
    if (seated === this.seated) return;
    this.seated = seated;
    if (instant) this.mixer.update(0);
    void instant;
  }

  /** a seated pose solved against the rig: hips dropped onto the bench, thighs
   *  forward, shins down, forearms reaching the table top (or the knees) */
  private applySeat() {
    const hips = this.bones.get("Hips");
    if (!hips) return;
    hips.position.set(this.hipsRest.x, this.hipsRest.y - 0.5, this.hipsRest.z);
    const set = (n: string, x: number, y = 0, z = 0) => {
      const b = this.bones.get(n);
      if (b) b.rotation.set(x, y, z);
    };
    /* thighs forward, shins vertical, feet flat on the floor */
    set("LeftUpLeg", 1.3, 0.06, 0.03);
    set("RightUpLeg", 1.3, -0.06, -0.03);
    set("LeftLeg", 1.75);
    set("RightLeg", 1.75);
    set("LeftFoot", -0.15);
    set("RightFoot", -0.15);
    /* a touch of forward lean, head lifted so he still looks at you */
    set("Spine", 0.1);
    set("Spine1", 0.08);
    set("Neck", -0.1);
    /* arms: elbows hang, forearms reach forward so the hands land on the table
       top (0.79 m) or on the knees — measured on the rig */
    const table = this.poseKind === "sitCards" || this.poseKind === "sitWrite";
    const armX = table ? 0.3 : 0.45;
    const armZ = table ? 0.5 : 0.4;
    const fore = table ? 1.6 : 1.15;
    set("LeftArm", armX, 0, armZ);
    set("RightArm", armX, 0, -armZ);
    set("LeftForeArm", 0, 0, fore);
    set("RightForeArm", 0, 0, -fore);
  }

  setPath(wps: Waypoint[], loop = true) {
    this.targets = wps;
    this.loop = loop;
    this.idx = 0;
  }

  walk(wps: Waypoint[], speed?: number): Promise<void> {
    if (speed) this.speed = speed;
    this.loop = false;
    this.targets = wps;
    this.idx = 0;
    return new Promise((res) => this.resolvers.push(res));
  }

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

  setPosition(x: number, y: number, z: number, heading = this.heading) {
    this.root.position.set(x, y, z);
    this.heading = heading;
    this.headingTarget = null;
    this.root.rotation.y = heading;
  }

  private finishRoute() {
    const r = this.resolvers;
    this.resolvers = [];
    r.forEach((f) => f());
  }

  private play(name: AnimName, fade = 0.25) {
    if (this.cur === name) return;
    const next = this.actions[name];
    const prev = this.actions[this.cur];
    next.reset().setEffectiveWeight(1).fadeIn(fade).play();
    prev.fadeOut(fade);
    this.cur = name;
  }

  update(dt: number, time: number) {
    const pos = this.root.position;

    /* ---------------- route ---------------- */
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
      if (dist < 0.12) {
        this.waiting = wp.wait ?? 0;
        if (wp.face !== undefined) this.headingTarget = wp.face;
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
    if (this.seated) this.curSpeed = 0;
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

    /* footsteps */
    if (this.curSpeed > 0.15) {
      this.stepAcc += this.curSpeed * dt;
      if (this.stepAcc > 0.78) {
        this.stepAcc = 0;
        this.onStep?.(this, this.kind === "guard");
      }
    }

    /* ---------------- animation ---------------- */
    if (this.seated) {
      if (this.cur !== "idle") this.play("idle");
    } else if (this.curSpeed > 2.4) {
      this.play("run", 0.2);
    } else if (this.curSpeed > 0.1) {
      this.play("walk", 0.25);
    } else {
      this.play("idle", 0.3);
    }
    // keep the feet in step with the ground speed
    if (this.cur === "walk") this.actions.walk.timeScale = THREE.MathUtils.clamp(this.curSpeed / (CLIP_SPEED.walk ?? 1.45), 0.55, 1.9);
    if (this.cur === "run") this.actions.run.timeScale = THREE.MathUtils.clamp(this.curSpeed / (CLIP_SPEED.run ?? 3.6), 0.7, 1.6);

    this.mixer.update(this.seated ? dt * 0.35 : dt);
    if (this.seated) this.applySeat();
    if (this.talking) this.animateMouth(dt);
    /* Three only writes a bone when the animated value changed since the last
       frame (PropertyMixer.apply compares accumulators), so a bone whose track is
       static keeps whatever we left on it. The Head track is static, which made
       the look-at below compound into a full spin. Sample the clip ourselves. */
    if (this.head && this.headTracks[this.cur]) this.sampleHead();

    this.animateHead(dt, time);
  }

  /** the head pose the current clip wants, straight from its quaternion track */
  private sampleHead() {
    const track = this.headTracks[this.cur];
    if (!track) return;
    const res = track.evaluate(this.actions[this.cur].time) as Float32Array;
    this.headBase.set(res[0], res[1], res[2], res[3]).normalize();
    return true;
  }

  private animateHead(dt: number, time: number) {
    /* without a head track we cannot rebuild the pose from data, and writing on
       top of the bone would just accumulate, so leave it to the mixer */
    if (!this.head || !this.headTracks[this.cur]) return;
    let wantYaw = 0;
    let wantPitch = 0;
    if (this.lookTarget) {
      const hw = this.head.getWorldPosition(new THREE.Vector3());
      const dx = this.lookTarget.x - hw.x;
      const dy = this.lookTarget.y - hw.y;
      const dz = this.lookTarget.z - hw.z;
      const flat = Math.hypot(dx, dz) || 1;
      wantYaw = Math.atan2(dx, dz) - this.heading;
      while (wantYaw > Math.PI) wantYaw -= Math.PI * 2;
      while (wantYaw < -Math.PI) wantYaw += Math.PI * 2;
      wantYaw = THREE.MathUtils.clamp(wantYaw, -0.75, 0.75);
      wantPitch = THREE.MathUtils.clamp(Math.atan2(dy, flat), -0.35, 0.3);
      if (Math.abs(wantYaw) > 1.1) wantYaw *= 0.4;
    } else {
      wantYaw = Math.sin(time * 0.31 + this.heading * 3) * 0.16;
      wantPitch = 0;
    }
    const k = Math.min(1, dt * 3.4);
    this.lookYaw += (wantYaw - this.lookYaw) * k;
    this.lookPitch += (wantPitch - this.lookPitch) * k;
    if (Math.abs(this.lookYaw) < 0.004 && Math.abs(this.lookPitch) < 0.004) {
      this.head.quaternion.copy(this.headBase);
      return;
    }
    this.head.parent?.updateWorldMatrix(true, false);
    const pw = this.head.parent!.getWorldQuaternion(this.tmpQ);
    /* yaw about the world up axis, expressed in the head's local frame */
    this.tmpQ2.setFromAxisAngle(UP, -this.lookYaw);
    this.tmpQ3.copy(pw).invert().multiply(this.tmpQ2).multiply(pw);
    this.head.quaternion.copy(this.headBase).premultiply(this.tmpQ3);
    /* then a little pitch about the head's own right axis */
    this.head.quaternion.multiply(this.tmpQ2.setFromAxisAngle(RIGHT, this.lookPitch));
  }

  /** jaw movement while someone talks */
  private talkT = 0;
  private animateMouth(dt: number) {
    const jaw = this.bones.get("Jaw");
    if (!jaw) return;
    this.talkT += dt * 9;
    jaw.rotation.x = Math.max(0, Math.sin(this.talkT)) * 0.13;
  }
}
