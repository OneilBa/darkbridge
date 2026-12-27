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
 * Usage:  node tools/bake-clips.mjs [source.glb] [target.glb] [out.json]
 *   defaults: _models/Xbot.glb, src/game/models/avatar.glb, src/game/anim/clips.json
 *   the source rig only needs matching bone names (Mixamo convention); its clips
 *   supply idle/walk/run, the target body receives them
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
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

const SRC = process.argv[2] || "_models/Xbot.glb";
const DST = process.argv[3] || "src/game/models/avatar.glb";
const OUT = process.argv[4] || "src/game/anim/clips.json";
const xbot = await load(SRC);
const rpm = await load(DST);

const firstSkinned = (root) => {
  let s = null;
  root.traverse((o) => {
    if (!s && o.isSkinnedMesh) s = o;
  });
  return s;
};
const srcMesh = firstSkinned(xbot.scene);
const dstMesh = firstSkinned(rpm.scene);
if (!srcMesh || !dstMesh) throw new Error("no skinned mesh");

/* ---- bone tables ---- */
const strip = (n) => n.replace(/^mixamorig:?/, "");
const srcBones = new Map();
for (const b of srcMesh.skeleton.bones) srcBones.set(strip(b.name), b);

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
const matchedBones = dstBones.filter((b) => srcBones.has(b.name));
const matched = matchedBones.map((b) => b.name);
console.log("target bones", dstBones.length, "matched", matched.length,
  "unmatched", dstBones.filter((b) => !srcBones.has(b.name)).map((b) => b.name).join(",") || "none");

/* a child that both rigs share, used to measure a bone's direction */
const childOf = new Map();
for (const name of matched) {
  const src = srcBones.get(name);
  const kid = src.children.map((c) => strip(c.name)).find((n) => dstByName.has(n));
  if (kid) childOf.set(name, kid);
}
console.log("direction pairs", childOf.size, "leaves", matched.filter((n) => !childOf.has(n)).join(",") || "none");

/* ---- 1. rest poses ---- */
xbot.scene.updateMatrixWorld(true);
rpm.scene.updateMatrixWorld(true);
const srcRestQ = new Map();
const srcRestDir = new Map();
for (const name of matched) srcRestDir.set(name, dirOf(srcBones, name));
for (const name of matched) srcRestQ.set(name, srcBones.get(name).getWorldQuaternion(new THREE.Quaternion()));

function dirOf(map, name) {
  const kid = childOf.get(name);
  if (!kid) return null;
  const a = map.get(name).getWorldPosition(new THREE.Vector3());
  const b = map.get(kid).getWorldPosition(new THREE.Vector3());
  return b.sub(a).normalize();
}

/* ---- 2. canonical target pose (aim at the source rest directions) ---- */
const dstRestQ = new Map(); // canonical world rotation per bone
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const parentWorld = new THREE.Quaternion();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const aim = new THREE.Quaternion();
let aimed = 0;
for (const bone of dstBones) {
  const name = bone.name;
  const target = srcRestDir.get(name);
  bone.parent.updateWorldMatrix(true, false);
  bone.parent.getWorldQuaternion(parentWorld);
  if (target && dstByName.has(childOf.get(name))) {
    /* current world direction of this bone (its local rotation is still rest) */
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
console.log("canonical pose aimed", aimed, "of", dstBones.length);

/* sanity: canonical directions should now match the source rest directions */
let worst = 0;
for (const [name, target] of srcRestDir) {
  const cur = dirOf(dstByName, name);
  if (cur) worst = Math.max(worst, THREE.MathUtils.radToDeg(cur.angleTo(target)));
}
console.log("canonical direction error max", worst.toFixed(2), "deg");

const srcHip = srcBones.get("Hips");
const dstHip = dstByName.get("Hips");
const srcHipRest = srcHip.getWorldPosition(new THREE.Vector3());
const dstHipRestLocal = dstHip.position.clone();

/* ---- 3. bake ---- */
const FPS = 20;
const WANT = ["idle", "walk", "run"];
const out = {};
const r4 = (n) => Number(n.toFixed(4));

for (const clip of xbot.animations) {
  if (!WANT.includes(clip.name)) continue;
  const mixer = new THREE.AnimationMixer(xbot.scene);
  const action = mixer.clipAction(clip);
  action.play();
  mixer.update(0);

  const frames = Math.max(2, Math.round(clip.duration * FPS) + 1);
  const times = Array.from({ length: frames }, (_, i) => Number((i / FPS).toFixed(3)));
  const quats = new Map();
  const hipPos = [];
  let maxErr = 0;

  for (let f = 0; f < frames; f++) {
    mixer.setTime(times[f]);
    xbot.scene.updateMatrixWorld(true);
    rpm.scene.updateMatrixWorld(true);

    srcHip.getWorldPosition(tmpA);
    hipPos.push(tmpA.clone().sub(srcHipRest));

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
      quats.set(bone.name, [r4(qb.x), r4(qb.y), r4(qb.z), r4(qb.w)]);
    }

    /* verification: how far off are the posed bone directions? */
    for (const [name, sdir] of srcRestDir) {
      if (!sdir) continue;
      const s = srcBones.get(name);
      const kid = srcBones.get(childOf.get(name));
      const sd = kid.getWorldPosition(new THREE.Vector3()).sub(s.getWorldPosition(new THREE.Vector3())).normalize();
      const t = dstByName.get(name);
      const tkid = dstByName.get(childOf.get(name));
      const td = tkid.getWorldPosition(new THREE.Vector3()).sub(t.getWorldPosition(new THREE.Vector3())).normalize();
      maxErr = Math.max(maxErr, THREE.MathUtils.radToDeg(sd.angleTo(td)));
    }
  }
  console.log(clip.name.padEnd(5), "frames", frames, "max bone-direction error", maxErr.toFixed(2), "deg");

  /* flatten: one track per bone + a hips position track */
  const tracks = [];
  for (const bone of dstBones) {
    const v = [];
    for (let f = 0; f < frames; f++) v.push(quats.get(bone.name));
    if (v[0]) tracks.push({ n: bone.name, p: "q", t: times, v });
  }
  if (dstHip) {
    const x0 = hipPos[0].x;
    const z0 = hipPos[0].z;
    const vals = hipPos.map((p) => [
      r4(dstHipRestLocal.x + (p.x - x0)),
      r4(dstHipRestLocal.y + p.y),
      r4(dstHipRestLocal.z + (p.z - z0)),
    ]);
    tracks.push({ n: "Hips", p: "t", t: times, v: vals });
  }
  out[clip.name] = { dur: Number(clip.duration.toFixed(3)), tracks };
  console.log("     ", "tracks", tracks.length, "hipY", hipPos.map((p) => p.y.toFixed(2)).slice(0, 4).join(","));
}

fs.writeFileSync(OUT, JSON.stringify(out));
console.log("wrote", OUT, fs.statSync(OUT).size, "bytes");
