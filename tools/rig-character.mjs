/*
 * Put a proper skeleton on a static character mesh.
 *
 * Downloaded character models are often a single unrigged triangle soup (the
 * Sketchfab "Secret Agent" is: 39k tris, PBR textures, no bones). We cannot
 * animate that, so we borrow the skeleton and the skin weights of the rigged
 * avatar we already ship (Ready Player Me body on a Mixamo skeleton), transfer
 * those weights onto the new mesh by nearest-surface lookup, smooth them and
 * write a skinned GLB with the same bone names the clip baker expects.
 *
 * Usage:  node tools/rig-character.mjs <character.glb> [out.glb] [donor.glb]
 *   default out   public/agent.glb   (fetched at runtime, keeps the html small)
 *   default donor src/game/models/avatar.glb   (rigged, Mixamo bone names)
 *   writes a GLB whose bind pose is a T-pose aligned with the Mixamo rest pose,
 *   so tools/bake-clips.mjs can drive it with no extra setup.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import fs from "node:fs";

/* ---------- DOM stubs so GLTFLoader is happy in node ---------- */
globalThis.self = globalThis;
class FakeImg {
  constructor() {
    this.h = {};
    this.width = 4;
    this.height = 4;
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
const ctx2d = {
  createRadialGradient: () => grad,
  createLinearGradient: () => grad,
  fillRect: () => undefined,
  clearRect: () => undefined,
  beginPath: () => undefined,
  arc: () => undefined,
  fill: () => undefined,
  fillStyle: "",
  globalCompositeOperation: "",
};
globalThis.document = {
  createElementNS: () => new FakeImg(),
  createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }),
};

const load = (p) =>
  new Promise((res, rej) => {
    const b = fs.readFileSync(p);
    new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", res, rej);
  });

const CHAR = process.argv[2];
if (!CHAR) {
  console.error("usage: node tools/rig-character.mjs <character.glb> [out.glb] [donor.glb]");
  process.exit(1);
}
const OUT = process.argv[3] || "public/agent.glb";
const DONOR = process.argv[4] || "src/game/models/avatar.glb";

const strip = (n) => n.replace(/^mixamorig:?/, "");
const donor = await load(DONOR);
const char = await load(CHAR);

/* ---------- 1. donor skeleton, canonical T-pose ---------- */
const donorBones = [];
const donorMeshes = [];
donor.scene.traverse((o) => {
  if (o.isBone) donorBones.push(o);
  if (o.isSkinnedMesh) donorMeshes.push(o);
});
if (!donorBones.length) throw new Error("donor has no skeleton");
donor.scene.updateMatrixWorld(true);

/* the donor rests in an A-pose; straighten it to a T-pose using the reference
   Mixamo rig, exactly like tools/bake-clips.mjs does for the clips */
const xbot = await load("_models/Xbot.glb");
xbot.scene.updateMatrixWorld(true);
const srcBones = new Map();
let srcSkinned = null;
xbot.scene.traverse((o) => {
  if (!srcSkinned && o.isSkinnedMesh) srcSkinned = o;
});
for (const b of srcSkinned.skeleton.bones) srcBones.set(strip(b.name), b);
const donorByName = new Map(donorBones.map((b) => [b.name, b]));
const childOf = new Map();
for (const b of donorBones) {
  const src = srcBones.get(b.name);
  if (!src) continue;
  const kid = src.children.map((c) => strip(c.name)).find((n) => donorByName.has(n));
  if (kid) childOf.set(b.name, kid);
}
const dirOf = (map, name) => {
  const kid = childOf.get(name);
  if (!kid) return null;
  const a = map.get(name).getWorldPosition(new THREE.Vector3());
  const b = map.get(kid).getWorldPosition(new THREE.Vector3());
  return b.sub(a).normalize();
};
const srcRestDir = new Map();
for (const b of donorBones) srcRestDir.set(b.name, dirOf(srcBones, b.name));

/* bones top-down */
const depth = new Map();
const order = [];
const walk = (o, d) => {
  if (o.isBone) {
    depth.set(o, d);
    order.push(o);
    for (const c of o.children) walk(c, d + 1);
  } else for (const c of o.children) walk(c, d);
};
walk(donor.scene, 0);
order.sort((a, b) => depth.get(a) - depth.get(b));

const qa = new THREE.Quaternion();
const pw = new THREE.Quaternion();
const aim = new THREE.Quaternion();
const ta = new THREE.Vector3();
const tb = new THREE.Vector3();
let aimed = 0;
for (const bone of order) {
  const target = srcRestDir.get(bone.name);
  bone.parent.updateWorldMatrix(true, false);
  bone.parent.getWorldQuaternion(pw);
  if (target && childOf.has(bone.name)) {
    const kid = donorByName.get(childOf.get(bone.name));
    bone.getWorldPosition(ta);
    kid.getWorldPosition(tb);
    aim.setFromUnitVectors(tb.sub(ta).normalize(), target);
    bone.getWorldQuaternion(qa);
    qa.premultiply(aim);
    bone.quaternion.copy(pw.clone().invert().multiply(qa).normalize());
    bone.updateMatrixWorld(true);
    aimed++;
  }
}
donor.scene.updateMatrixWorld(true);
console.log("donor bones", donorBones.length, "straightened", aimed);

/* ---------- 2. bake the donor surface to world space with its weights ---------- */
const refPos = [];   // Vector3
const refW = [];     // [b0,b1,b2,b3][w0..w3]
const v3 = new THREE.Vector3();
for (const mesh of donorMeshes) {
  mesh.skeleton.update();
  const pos = mesh.geometry.attributes.position;
  const si = mesh.geometry.attributes.skinIndex;
  const sw = mesh.geometry.attributes.skinWeight;
  for (let i = 0; i < pos.count; i++) {
    v3.fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v3);
    v3.applyMatrix4(mesh.matrixWorld);
    refPos.push(v3.clone());
    if (si && sw) refW.push([si.getX(i), si.getY(i), si.getZ(i), si.getW(i), sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)]);
    else refW.push([0, 0, 0, 0, 1, 0, 0, 0]);
  }
}
console.log("donor reference vertices", refPos.length);

/* ---------- 3. the character mesh, scaled into donor space ---------- */
let charMesh = null;
char.scene.traverse((o) => {
  if (!charMesh && o.isMesh) charMesh = o;
});
char.scene.updateMatrixWorld(true);
const geo = charMesh.geometry.clone();
geo.applyMatrix4(charMesh.matrixWorld);
geo.computeBoundingBox();
const cbb = geo.boundingBox;
const csize = cbb.getSize(new THREE.Vector3());
const dbb = new THREE.Box3();
for (const p of refPos) dbb.expandByPoint(p);
const dsize = dbb.getSize(new THREE.Vector3());
const scale = dsize.y / csize.y;
const cx = (cbb.min.x + cbb.max.x) / 2;
const cz = (cbb.min.z + cbb.max.z) / 2;
const dx = (dbb.min.x + dbb.max.x) / 2;
const dz = (dbb.min.z + dbb.max.z) / 2;
const m = new THREE.Matrix4()
  .makeTranslation(dx, 0, dz)
  .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
  .multiply(new THREE.Matrix4().makeTranslation(-cx, -cbb.min.y, -cz));
geo.applyMatrix4(m);
console.log("character scale", scale.toFixed(3), "→ height", (csize.y * scale).toFixed(3), "donor", dsize.y.toFixed(3));

/* ---------- 4. weights: nearest donor vertices, then smooth ---------- */
const SIZE = 0.05;
const grid = new Map();
const key = (x, y, z) => `${x},${y},${z}`;
for (let i = 0; i < refPos.length; i++) {
  const p = refPos[i];
  const k = key(Math.floor(p.x / SIZE), Math.floor(p.y / SIZE), Math.floor(p.z / SIZE));
  let cell = grid.get(k);
  if (!cell) grid.set(k, (cell = []));
  cell.push(i);
}
const pos = geo.attributes.position;
const vcount = pos.count;
const weights = new Array(vcount);
let misses = 0;
for (let i = 0; i < vcount; i++) {
  const p = new THREE.Vector3().fromBufferAttribute(pos, i);
  const gx = Math.floor(p.x / SIZE);
  const gy = Math.floor(p.y / SIZE);
  const gz = Math.floor(p.z / SIZE);
  const found = [];
  for (let ring = 0; ring <= 6 && found.length < 8; ring++) {
    for (let x = -ring; x <= ring; x++)
      for (let y = -ring; y <= ring; y++)
        for (let z = -ring; z <= ring; z++) {
          if (ring > 0 && Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== ring) continue;
          const cell = grid.get(key(gx + x, gy + y, gz + z));
          if (cell) for (const j of cell) found.push(j);
        }
  }
  if (!found.length) misses++;
  /* nearest donor surface points, weighted by inverse square distance */
  const cand = found
    .map((j) => ({ j, d: refPos[j].distanceToSquared(p) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 8);
  /* accumulate per bone id — the four slots of two different donor vertices do
     not line up, so slot-by-slot averaging would mix unrelated bones */
  const acc = new Map();
  for (const { j, d } of cand) {
    const w = 1 / (d + 1e-5);
    const r = refW[j];
    for (let k = 0; k < 4; k++) {
      /* refW layout is [j0..j3, w0..w3] */
      const bone = r[k];
      const ww = w * r[4 + k];
      if (ww <= 0) continue;
      acc.set(bone, (acc.get(bone) || 0) + ww);
    }
  }
  const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top.reduce((s2, q) => s2 + q[1], 0) || 1;
  const row = top.map((q) => q[1] / sum);
  while (row.length < 4) row.push(0);
  const bones4 = top.map((q) => q[0]);
  while (bones4.length < 4) bones4.push(bones4[0] ?? 0);
  weights[i] = row;
  weights[i].push(bones4[0], bones4[1], bones4[2], bones4[3]);
}
console.log("weight lookup misses", misses);
{
  let flat = 0;
  const hist = new Map();
  for (let i = 0; i < vcount; i++) {
    const w = weights[i];
    if (w[4] === w[5] && w[5] === w[6] && w[6] === w[7]) flat++;
    for (let k = 0; k < 4; k++) if (w[k] > 0.001) hist.set(w[4 + k], (hist.get(w[4 + k]) || 0) + 1);
  }
  console.log("vertices with a single bone", flat, "of", vcount, "bones used", hist.size);
  console.log("bone histogram (top 12)", [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([b2, c]) => `${donorBones[b2]?.name}:${c}`).join(" "));
}

/* adjacency for smoothing */
const idxArr = geo.index;
const nbr = Array.from({ length: vcount }, () => new Set());
for (let i = 0; i < idxArr.count; i += 3) {
  const a = idxArr.getX(i);
  const b = idxArr.getX(i + 1);
  const c = idxArr.getX(i + 2);
  nbr[a].add(b).add(c);
  nbr[b].add(a).add(c);
  nbr[c].add(a).add(b);
}
/* we never animate fingers, so fold every finger influence into the hand bone:
   the character's hands are a low-poly blob and per-finger weights tear them */
const collapse = new Map();
{
  const handOf = (name) => {
    if (/^LeftHand/.test(name)) return donorBones.findIndex((b2) => b2.name === "LeftHand");
    if (/^RightHand/.test(name)) return donorBones.findIndex((b2) => b2.name === "RightHand");
    return -1;
  };
  donorBones.forEach((b2, i) => {
    const h = handOf(b2.name);
    if (h >= 0 && i !== h) collapse.set(i, h);
  });
  console.log("finger bones folded into the hands", collapse.size);
}
const fold = (id) => (collapse.has(id) ? collapse.get(id) : id);
for (let i = 0; i < vcount; i++) {
  const w = weights[i];
  for (let k = 4; k < 8; k++) w[k] = fold(w[k]);
  /* merge duplicates that the fold created */
  const acc2 = new Map();
  for (let k = 0; k < 4; k++) if (w[k] > 0) acc2.set(w[4 + k], (acc2.get(w[4 + k]) || 0) + w[k]);
  const top2 = [...acc2.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum2 = top2.reduce((s2, q) => s2 + q[1], 0) || 1;
  const row2 = top2.map((q) => q[1] / sum2);
  while (row2.length < 4) row2.push(0);
  const b4 = top2.map((q) => q[0]);
  while (b4.length < 4) b4.push(b4[0] ?? 0);
  weights[i] = row2.concat(b4);
}

const smooth = (passes) => {
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array(vcount);
    for (let i = 0; i < vcount; i++) {
      const acc = new Map();
      const add = (bone, w) => acc.set(bone, (acc.get(bone) || 0) + w);
      const own = weights[i];
      for (let k = 0; k < 4; k++) add(own[4 + k], own[k] * 1.4);
      for (const j of nbr[i]) {
        const o = weights[j];
        for (let k = 0; k < 4; k++) add(o[4 + k], o[k]);
      }
      const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      /* drop the crumbs so the skin does not jitter */
      const keep = top.filter((q, k) => k === 0 || q[1] > 0.02);
      const sum = top.reduce((s, q) => s + q[1], 0);
      const row = top.map((q) => q[1] / sum);
      while (row.length < 4) {
        row.push(0);
        top.push([0, 0]);
      }
      row.push(top[0][0], top[1][0], top[2][0], top[3][0]);
      next[i] = row;
    }
    for (let i = 0; i < vcount; i++) weights[i] = next[i];
  }
};
smooth(14);

/* ---------- 5. write the GLB ---------- */
const boneIndex = new Map(donorBones.map((b, i) => [b, i]));
const worldQ = new Map();
const worldT = new Map();
for (const b of donorBones) {
  const world = b.matrixWorld.clone();
  worldQ.set(b, world);
}
/* canonical world matrices (donor.scene is at the origin) */
const ibm = donorBones.map((b) => new THREE.Matrix4().copy(b.matrixWorld).invert());
const local = donorBones.map((b) => {
  const parentWorld = b.parent.isBone ? b.parent.matrixWorld : new THREE.Matrix4();
  return new THREE.Matrix4().copy(parentWorld).invert().multiply(b.matrixWorld);
});

const posArr = [];
const nrmArr = [];
const uvArr = [];
const jointsArr = [];
const weightsArr = [];
const geoNrm = geo.attributes.normal;
const geoUv = geo.attributes.uv;
for (let i = 0; i < vcount; i++) {
  posArr.push(+pos.getX(i).toFixed(5), +pos.getY(i).toFixed(5), +pos.getZ(i).toFixed(5));
  nrmArr.push(+(geoNrm ? geoNrm.getX(i) : 0).toFixed(4), +(geoNrm ? geoNrm.getY(i) : 1).toFixed(4), +(geoNrm ? geoNrm.getZ(i) : 0).toFixed(4));
  uvArr.push(+(geoUv ? geoUv.getX(i) : 0).toFixed(5), +(geoUv ? geoUv.getY(i) : 0).toFixed(5));
  const w = weights[i];
  const sum = w[0] + w[1] + w[2] + w[3] || 1;
  weightsArr.push(w[0] / sum, w[1] / sum, w[2] / sum, w[3] / sum);
  jointsArr.push(w[4], w[5], w[6], w[7]);
}
const indexArr = [];
for (let i = 0; i < idxArr.count; i++) indexArr.push(idxArr.getX(i));

/* ---------- 4b. textures: downscale so the GLB stays shippable ---------- */
const jpeg = (await import("jpeg-js")).default;
const resizeJpeg = (buf, size, quality) => {
  const img = jpeg.decode(Buffer.from(buf), { useTArray: true });
  if (img.width <= size) return Buffer.from(buf);
  const src = img.data;
  const out = Buffer.alloc(size * size * 4);
  const f = img.width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      const x0 = Math.floor(x * f), x1 = Math.min(img.width, Math.ceil((x + 1) * f));
      const y0 = Math.floor(y * f), y1 = Math.min(img.height, Math.ceil((y + 1) * f));
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * img.width + sx) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++;
        }
      }
      const o = (y * size + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return Buffer.from(jpeg.encode({ data: out, width: size, height: size }, quality).data);
};

/* textures: reuse what the character file carries */
const srcJson = char.parser?.json;
const images = [];
if (srcJson?.images && char.parser?.associations) {
  for (const img of srcJson.images) {
    const buf = char.parser.associations.get?.(null);
    void buf;
  }
}
/* simpler: pull the images straight out of the source GLB container */
const glbImages = (() => {
  const d = fs.readFileSync(CHAR);
  let off = 12;
  let json = null;
  let bin = null;
  while (off < d.length) {
    const len = d.readUInt32LE(off);
    const type = d.readUInt32LE(off + 4);
    const data = d.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString("utf8"));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len + ((4 - (len % 4)) % 4);
  }
  return (json?.images || []).map((img) => {
    const bv = json.bufferViews[img.bufferView];
    const start = bv.byteOffset || 0;
    return { data: bin.subarray(start, start + bv.byteLength), mimeType: img.mimeType };
  });
})();
void images;
console.log("character textures", glbImages.length);

/* ---- buffer assembly ---- */
const chunks = [];
let byteLength = 0;
const pad4 = (n) => (4 - (n % 4)) % 4;
const pushBuffer = (buf) => {
  const offset = byteLength;
  chunks.push({ offset, data: buf });
  byteLength += buf.length;
  const p = pad4(byteLength);
  if (p) {
    chunks.push({ offset: byteLength, data: Buffer.alloc(p) });
    byteLength += p;
  }
  return offset;
};
const accessors = [];
const bufferViews = [];
const addView = (buf, target) => {
  const offset = pushBuffer(buf);
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, ...(target ? { target } : {}) });
  return bufferViews.length - 1;
};
const minMax = (arr, stride) => {
  const min = Array(stride).fill(Infinity);
  const max = Array(stride).fill(-Infinity);
  for (let i = 0; i < arr.length; i += stride) for (let k = 0; k < stride; k++) {
    min[k] = Math.min(min[k], arr[i + k]);
    max[k] = Math.max(max[k], arr[i + k]);
  }
  return { min, max };
};
const posBuf = Buffer.from(new Float32Array(posArr).buffer);
const { min: pmin, max: pmax } = minMax(posArr, 3);
accessors.push({ bufferView: addView(posBuf, 34962), componentType: 5126, count: vcount, type: "VEC3", min: pmin, max: pmax });
accessors.push({ bufferView: addView(Buffer.from(new Float32Array(nrmArr).buffer), 34962), componentType: 5126, count: vcount, type: "VEC3" });
accessors.push({ bufferView: addView(Buffer.from(new Float32Array(uvArr).buffer), 34962), componentType: 5126, count: vcount, type: "VEC2" });
accessors.push({ bufferView: addView(Buffer.from(new Uint16Array(jointsArr).buffer), 34962), componentType: 5123, count: vcount, type: "VEC4" });
accessors.push({ bufferView: addView(Buffer.from(new Float32Array(weightsArr).buffer), 34962), componentType: 5126, count: vcount, type: "VEC4" });
accessors.push({ bufferView: addView(Buffer.from(new Uint32Array(indexArr).buffer), 34963), componentType: 5125, count: indexArr.length, type: "SCALAR" });
const ibmBuf = Buffer.alloc(donorBones.length * 64);
ibm.forEach((mat, i) => {
  const a = new Float32Array(16);
  mat.toArray(a);
  a.forEach((v, k) => ibmBuf.writeFloatLE(v, i * 64 + k * 4));
});
accessors.push({ bufferView: addView(ibmBuf), componentType: 5126, count: donorBones.length, type: "MAT4" });
const IBM_ACCESSOR = accessors.length - 1;

/* images + textures */
const imageDefs = [];
const textureDefs = [];
const samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
const TEX_SIZE = [2048, 512, 1024]; // albedo, metal/rough, normal
const TEX_Q = [88, 80, 92];
glbImages.forEach((img, i) => {
  const data = img.mimeType === "image/jpeg" ? resizeJpeg(img.data, TEX_SIZE[i] ?? 1024, TEX_Q[i] ?? 85) : Buffer.from(img.data);
  imageDefs.push({ bufferView: addView(data), mimeType: img.mimeType });
  textureDefs.push({ sampler: 0, source: imageDefs.length - 1 });
  console.log("  texture", i, (img.data.length / 1048576).toFixed(2), "MB →", (data.length / 1048576).toFixed(2), "MB");
});

/* nodes: armature → bones → mesh */
const nodes = [];
const boneNode = new Map();
for (const b of donorBones) {
  const t = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  local[boneIndex.get(b)].decompose(t, q, s);
  const node = {
    name: b.name,
    translation: t.toArray().map((x) => +x.toFixed(6)),
    rotation: q.toArray().map((x) => +x.toFixed(6)),
  };
  if (Math.abs(s.x - 1) > 1e-4 || Math.abs(s.y - 1) > 1e-4 || Math.abs(s.z - 1) > 1e-4) node.scale = s.toArray().map((x) => +x.toFixed(6));
  nodes.push(node);
  boneNode.set(b, nodes.length - 1);
}
for (const b of donorBones) {
  const kids = b.children.filter((c) => boneIndex.has(c)).map((c) => boneNode.get(c));
  if (kids.length) nodes[boneNode.get(b)].children = kids;
}
const roots = donorBones.filter((b) => !boneIndex.has(b.parent)).map((b) => boneNode.get(b));
const armatureIndex = nodes.length;
nodes.push({ name: "Armature", children: roots });
const meshNodeIndex = nodes.length;
nodes.push({ name: "AgentBody", mesh: 0, skin: 0 });

const gltf = {
  asset: { version: "2.0", generator: "darkbridge rig-character" },
  scene: 0,
  scenes: [{ nodes: [armatureIndex, meshNodeIndex] }],
  nodes,
  meshes: [
    {
      name: "AgentBody",
      primitives: [
        {
          attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 },
          indices: 5,
          material: 0,
        },
      ],
    },
  ],
  skins: [{ joints: donorBones.map((b) => boneNode.get(b)), inverseBindMatrices: IBM_ACCESSOR, skeleton: boneNode.get(donorBones.find((b) => !boneIndex.has(b.parent))) }],
  materials: [
    {
      name: "AgentSkin",
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicRoughnessTexture: { index: 1 },
        metallicFactor: 1,
        roughnessFactor: 1,
      },
      ...(textureDefs.length > 2 ? { normalTexture: { index: 2, scale: 1 } } : {}),
    },
  ],
  textures: textureDefs,
  samplers,
  images: imageDefs,
  accessors,
  bufferViews,
  buffers: [{ byteLength }],
};

/* ---- container ---- */
const bin = Buffer.concat(chunks.map((c) => c.data));
let jsonText = Buffer.from(JSON.stringify(gltf), "utf8");
while (jsonText.length % 4) jsonText = Buffer.concat([jsonText, Buffer.from(" ")]);
const binPadded = bin.length % 4 ? Buffer.concat([bin, Buffer.alloc(4 - (bin.length % 4))]) : bin;
const total = 12 + 8 + jsonText.length + 8 + binPadded.length;
const head = Buffer.alloc(12);
head.writeUInt32LE(0x46546c67, 0);
head.writeUInt32LE(2, 4);
head.writeUInt32LE(total, 8);
const jsonHead = Buffer.alloc(8);
jsonHead.writeUInt32LE(jsonText.length, 0);
jsonHead.writeUInt32LE(0x4e4f534a, 4);
const binHead = Buffer.alloc(8);
binHead.writeUInt32LE(binPadded.length, 0);
binHead.writeUInt32LE(0x004e4942, 4);
fs.writeFileSync(OUT, Buffer.concat([head, jsonHead, jsonText, binHead, binPadded]));
console.log("wrote", OUT, fs.statSync(OUT).size, "bytes", "bones", donorBones.length, "verts", vcount);
