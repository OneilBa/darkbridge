/*
 * Bake the NPC animation clips.
 *
 * The characters use a Ready Player Me body (Mixamo-style skeleton, metres,
 * A-pose rest) while the locomotion comes from a Mixamo clip set whose rest
 * pose is a T-pose (and which stores centimetres).  Copying raw local
 * quaternions across throws the limbs into the air, and a naive world-space
 * delta leaves the arms in the A-pose / crossing the chest, because the two
 * rest poses differ by ~45 degrees at the shoulders.
 *
 * So we retarget in three steps:
 *   1. build a "canonical" target pose whose bone directions match the source
 *      rest pose (arms straight out) by aiming each target bone at the source
 *      rest direction of the matching child;
 *   2. for every frame, take the source bone's world rotation delta from its
 *      rest pose and apply it to that canonical orientation;
 *   3. solve the target's local quaternion top-down through the hierarchy.
 *
 * Usage:  node tools/bake-clips.mjs [source.glb] [target.glb] [out.json] [--walk=file.fbx]
 *   defaults: _models/Xbot.glb, src/game/models/avatar.glb, src/game/anim/clips.json
 *   the source rig only needs matching bone names (Mixamo convention); its clips
 *   supply idle/walk/run, the target body receives them
 *
 *   e.g. node tools/bake-clips.mjs --walk="Walking (1).fbx"   (re-bake the walk only)
 *
 *   --walk=<file> takes the walk cycle from another rig instead (a Mixamo "Walking"
 *   FBX, for instance); the walk is then baked on its own and merged into out.json,
 *   leaving the existing idle and run untouched.  Any root motion in the donor is
 *   removed so the clip walks on the spot, and its translations are rescaled by the
 *   hip-height ratio (Mixamo FBX files are in centimetres, the bodies are in metres).
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import fs from "node:fs";

/* ---- just enough DOM for GLTFLoader to believe in images ---- */
globalThis.self = globalThis;
class FakeImg {
  constructor() {
    this.h = {};
    this.width = 2;
    this.height = 2;
  }
  addEventListener(t, f) {
    (this.h[t] ||= []).push(f);
  }
  removeEventListener() {}
  set src(_v) {
    queueMicrotask(() => (this.h.load || []).forEach((f) => f({})));
  }
  get src() {
    return "";
  }
}
const grad = { addColorStop: () => undefined };
globalThis.document = {
  createElementNS: () => new FakeImg(),
  createElement: () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      createRadialGradient: () => grad,
      createLinearGradient: () => grad,
      fillRect: () => undefined,
      clearRect: () => undefined,
      beginPath: () => undefined,
      arc: () => undefined,
      fill: () => undefined,
      fillStyle: "",
      globalCompositeOperation: "",
    }),
  }),
};

const load = (p) =>
  new Promise((res, rej) => {
    const b = fs.readFileSync(p);
    new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", res, rej);
  });

const loadFBX = (p) => {
  const b = fs.readFileSync(p);
  return new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "");
};

const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const rest = argv.filter((a) => !a.startsWith("--"));
const SRC = rest[0] || "_models/Xbot.glb";
const DST = rest[1] || "src/game/models/avatar.glb";
const OUT = rest[2] || "src/game/anim/clips.json";
const WALK_FROM = flag("walk");
const rpm = await load(DST);
const xbot = WALK_FROM ? null : await load(SRC);

const firstSkinned = (root) => {
  let s = null;
  root.traverse((o) => {
    if (!s && o.isSkinnedMesh) s = o;
  });
  return s;
};
const dstMesh = firstSkinned(rpm.scene);
if (!dstMesh) throw new Error("no skinned mesh in the target");

/* ---- target bone table: built once, the donor only decides the canonical pose ---- */
const strip = (n) => n.replace(/^mixamorig:?/, "");
const dstList = [];
const collect = (o, depth) => {
  if (o.isBone) dstList.push({ bone: o, depth });
  for (const c of o.children) collect(c, depth + (o.isBone ? 1 : 0));
};
collect(dstMesh.skeleton.bones[0], 0);
for (const b of dstMesh.skeleton.bones) if (!dstList.find((d) => d.bone === b)) dstList.push({ bone: b, depth: 50 });
dstList.sort((a, b) => a.depth - b.depth);
const dstBones = dstList.map((d) => d.bone);
const dstByName = new Map(dstBones.map((b) => [b.name, b]));

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const parentWorld = new THREE.Quaternion();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const aim = new THREE.Quaternion();

/* a child that both rigs share, used to measure a bone's direction */
function dirOf(map, name) {
  const kid = childOf.get(name);
  if (!kid) return null;
  const a = map.get(name).getWorldPosition(new THREE.Vector3());
  const b = map.get(kid).getWorldPosition(new THREE.Vector3());
  return b.sub(a).normalize();
}
let childOf = new Map();

/**
 * Study a donor rig and aim the target at a canonical pose that matches its rest
 * pose.  Every donor needs its own pass, because two rigs can rest differently
 * (a Mixamo FBX and a ready-player-me body, for instance).
 */
function prepare(srcRoot, label) {
  const srcMesh = firstSkinned(srcRoot);
  if (!srcMesh) throw new Error(`no skinned mesh in ${label}`);

  dstMesh.skeleton.pose(); /* back to the target's own rest pose */
  rpm.scene.updateMatrixWorld(true);
  const dstHipRestLocal = dstByName.get("Hips").position.clone();

  const srcBones = new Map();
  for (const b of srcMesh.skeleton.bones) srcBones.set(strip(b.name), b);

  const matched = dstBones.filter((b) => srcBones.has(b.name)).map((b) => b.name);
  console.log(`[${label}] target bones`, dstBones.length, "matched", matched.length,
    "unmatched", dstBones.filter((b) => !srcBones.has(b.name)).map((b) => b.name).join(",") || "none");

  /* Pick the reference child from the target, so both rigs are always measured
     along the same bone (rigs do not order their children the same way: the donor
     Hips may list a thigh first, which would read as a 90 deg rest difference). */
  childOf = new Map();
  for (const name of matched) {
    const kid = dstByName.get(name).children.map((c) => c.name).find((n) => srcBones.has(n) && dstByName.has(n));
    if (kid) childOf.set(name, kid);
  }
  if (process.env.DEBUG_BAKE) {
    for (const n of ["Hips", "Spine", "LeftUpLeg", "LeftArm", "Neck"]) {
      const sk = srcBones.get(n)?.children.map((c) => strip(c.name)).join(",");
      const dk = dstByName.get(n)?.children.map((c) => c.name).join(",");
      console.log(`   ${n}: donor children [${sk}] target children [${dk}] pair ${childOf.get(n)}`);
    }
  }
  console.log(`[${label}] direction pairs`, childOf.size,
    "leaves", matched.filter((n) => !childOf.has(n)).join(",") || "none");

  /* ---- 1. donor rest pose ---- */
  srcRoot.updateMatrixWorld(true);
  const srcRestQ = new Map();
  const srcRestDir = new Map();
  for (const name of matched) srcRestQ.set(name, srcBones.get(name).getWorldQuaternion(new THREE.Quaternion()));
  for (const name of matched) srcRestDir.set(name, dirOf(srcBones, name));

  /* ---- 2. canonical target pose (aim at the donor rest directions) ---- */
  const dstRestQ = new Map();
  let aimed = 0;
  for (const bone of dstBones) {
    const name = bone.name;
    const target = srcRestDir.get(name);
    bone.parent.updateWorldMatrix(true, false);
    bone.parent.getWorldQuaternion(parentWorld);
    if (target && dstByName.has(childOf.get(name))) {
      const kid = dstByName.get(childOf.get(name));
      bone.getWorldPosition(tmpA);
      kid.getWorldPosition(tmpB);
      const cur = tmpB.sub(tmpA).normalize();
      aim.setFromUnitVectors(cur, target);
      bone.getWorldQuaternion(qa);
      qa.premultiply(aim);
      qb.copy(parentWorld).invert().multiply(qa).normalize();
      bone.quaternion.copy(qb);
      bone.updateMatrixWorld(true);
      aimed++;
      dstRestQ.set(name, qa.clone());
    } else {
      bone.getWorldQuaternion(qa);
      dstRestQ.set(name, qa.clone());
    }
  }
  rpm.scene.updateMatrixWorld(true);
  console.log(`[${label}] canonical pose aimed`, aimed, "of", dstBones.length);

  /* sanity: canonical directions should now match the donor rest directions */
  let worst = 0;
  let worstName = "";
  for (const [name, target] of srcRestDir) {
    const cur = dirOf(dstByName, name);
    const err = cur ? THREE.MathUtils.radToDeg(cur.angleTo(target)) : 0;
    if (err > worst) {
      worst = err;
      worstName = name;
    }
  }
  console.log(`[${label}] canonical direction error max`, worst.toFixed(2), "deg", worstName ? `(${worstName})` : "");

  const srcHip = srcBones.get("Hips");
  const dstHip = dstByName.get("Hips");
  const srcHipRest = srcHip.getWorldPosition(new THREE.Vector3());
  const dstHipRest = dstHip.getWorldPosition(new THREE.Vector3());
  /* donors come in their own units: a Mixamo FBX is in centimetres */
  const posScale = dstHipRest.y / (srcHipRest.y || 1);
  console.log(`[${label}] hip height`, srcHipRest.y.toFixed(2), "-> restoring scale", posScale.toFixed(4));

  return { srcRoot, srcBones, childOf, srcRestQ, srcRestDir, dstRestQ, srcHip, dstHip, dstHipRestLocal, posScale };
}

/* ---- 3. bake ---- */
const FPS = 20;
const r4 = (n) => Number(n.toFixed(4));

function bake(tab, name, clip) {
  const { srcRoot, srcBones, childOf, srcRestQ, srcRestDir, dstRestQ, srcHip, dstHip, dstHipRestLocal, posScale } = tab;
  const mixer = new THREE.AnimationMixer(srcRoot);
  const act = mixer.clipAction(clip);
  act.setLoop(THREE.LoopOnce, 1).clampWhenFinished = true;
  act.play();
  mixer.update(0);

  /* whole cycles only, so the loop closes on itself */
  const frames = Math.max(2, Math.round(clip.duration * FPS));
  const dur = Number((frames / FPS).toFixed(3));
  const times = Array.from({ length: frames + 1 }, (_, i) => Number((i / FPS).toFixed(3)));
  const quats = [];
  const hipPos = [];
  let maxErr = 0;

  for (let f = 0; f <= frames; f++) {
    mixer.setTime(clip.duration * Math.min(1, f / frames));
    srcRoot.updateMatrixWorld(true);
    rpm.scene.updateMatrixWorld(true);

    srcHip.getWorldPosition(tmpA);
    hipPos.push(tmpA.clone());
    if (process.env.DEBUG_BAKE) {
      const sk = srcBones.get("LeftFoot");
      const fp = sk ? sk.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
      console.log(`   src f${f} hip ${tmpA.toArray().map((v) => v.toFixed(1)).join(",")} footL ${fp.toArray().map((v) => v.toFixed(1)).join(",")}`);
    }

    const frame = new Map();
    for (const bone of dstBones) {
      const src = srcBones.get(bone.name);
      if (!src) continue;
      src.getWorldQuaternion(qa);
      qa.multiply(srcRestQ.get(bone.name).clone().invert()); // world-space delta from rest
      qa.multiply(dstRestQ.get(bone.name)); // apply to the canonical orientation
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(parentWorld);
      qb.copy(parentWorld).invert().multiply(qa).normalize();
      bone.quaternion.copy(qb);
      bone.updateMatrixWorld(true);
      frame.set(bone.name, [r4(qb.x), r4(qb.y), r4(qb.z), r4(qb.w)]);
    }
    quats.push(frame);

    /* verification: how far off are the posed bone directions? */
    for (const [bone, sdir] of srcRestDir) {
      if (!sdir || !childOf.has(bone)) continue;
      const s = srcBones.get(bone);
      const kid = srcBones.get(childOf.get(bone));
      const sd = kid.getWorldPosition(new THREE.Vector3()).sub(s.getWorldPosition(new THREE.Vector3())).normalize();
      const t = dstByName.get(bone);
      const tkid = dstByName.get(childOf.get(bone));
      const td = tkid.getWorldPosition(new THREE.Vector3()).sub(t.getWorldPosition(new THREE.Vector3())).normalize();
      maxErr = Math.max(maxErr, THREE.MathUtils.radToDeg(sd.angleTo(td)));
    }
  }

  /* loop closure: the last sample should sit on the first one */
  let loopGap = 0;
  for (const bone of dstBones) {
    const a = quats[0].get(bone.name);
    const b = quats[frames].get(bone.name);
    if (!a || !b) continue;
    const q1 = new THREE.Quaternion(a[0], a[1], a[2], a[3]);
    const q2 = new THREE.Quaternion(b[0], b[1], b[2], b[3]);
    loopGap = Math.max(loopGap, THREE.MathUtils.radToDeg(q1.angleTo(q2)));
  }

  /* hips translation: cut the root motion so the clip walks on the spot */
  const p0 = hipPos[0];
  const driftX = hipPos[frames].x - p0.x;
  const driftZ = hipPos[frames].z - p0.z;
  const stride = Math.hypot(driftX, driftZ) * posScale;
  let bob = 0;
  const vals = hipPos.map((p, i) => {
    const u = i / frames;
    const x = (p.x - p0.x - driftX * u) * posScale;
    const y = (p.y - p0.y) * posScale;
    const z = (p.z - p0.z - driftZ * u) * posScale;
    bob = Math.max(bob, Math.abs(y));
    return [r4(dstHipRestLocal.x + x), r4(dstHipRestLocal.y + y), r4(dstHipRestLocal.z + z)];
  });

  const tracks = [];
  for (const bone of dstBones) {
    const v = quats.map((fr) => fr.get(bone.name));
    if (v[0]) tracks.push({ n: bone.name, p: "q", t: times, v });
  }
  if (dstHip) tracks.push({ n: "Hips", p: "t", t: times, v: vals });

  console.log(name.padEnd(5), "frames", frames, "dur", dur.toFixed(3),
    "max bone-direction error", maxErr.toFixed(2), "deg", "loop gap", loopGap.toFixed(2), "deg");
  console.log("     ", "tracks", tracks.length, "bob", bob.toFixed(3), "m",
    "root travel", stride.toFixed(2), "m/cycle =>", (stride / dur).toFixed(2), "m/s implied");

  /* the ground speed this cycle wants: the rig can then play it at any pace
     without the feet skating */
  const speed = dur > 0 ? Number((stride / dur).toFixed(3)) : 0;
  return { dur, speed, tracks };
}

const WANT = ["idle", "walk", "run"];
const out = {};

if (WALK_FROM) {
  /* keep whatever is already baked and swap in the new walk cycle */
  if (fs.existsSync(OUT)) Object.assign(out, JSON.parse(fs.readFileSync(OUT, "utf8")));
  const donor = loadFBX(WALK_FROM);
  const clip = donor.animations.reduce((a, b) => (!a || b.tracks.length > a.tracks.length ? b : a), null);
  if (!clip) throw new Error(`no animation in ${WALK_FROM}`);
  console.log(`[walk donor] clip "${clip.name}" dur`, clip.duration.toFixed(3), "tracks", clip.tracks.length);
  out.walk = bake(prepare(donor, "walk donor"), "walk", clip);
} else {
  const tab = prepare(xbot.scene, "source");
  for (const clip of xbot.animations) {
    if (!WANT.includes(clip.name)) continue;
    out[clip.name] = bake(tab, clip.name, clip);
  }
}

fs.writeFileSync(OUT, JSON.stringify(out));
console.log("wrote", OUT, fs.statSync(OUT).size, "bytes", "clips", Object.keys(out).join(","));
