import * as THREE from "three";

export interface AABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface Interactable {
  pos: THREE.Vector3;
  radius: number;
  label: string;
  action: () => void;
  /** minimum dot product between view direction and direction to the object */
  minDot?: number;
  /** hold the key rather than tapping it */
  hold?: boolean;
}

/** Box whose UVs are scaled to world meters so textures tile consistently. */
export function wbox(
  w: number,
  h: number,
  d: number,
  mats: THREE.Material | THREE.Material[],
  tile: number | number[] = 2.4,
  off: [number, number] = [0, 0]
) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const dims = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    const t = Array.isArray(tile) ? tile[f] : tile;
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, (uv.getX(i) * dims[f][0]) / t + off[0], (uv.getY(i) * dims[f][1]) / t + off[1]);
    }
  }
  const m = new THREE.Mesh(g, mats);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function wplane(w: number, h: number, mat: THREE.Material, tile = 2.4, off: [number, number] = [0, 0]) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile + off[0], (uv.getY(i) * h) / tile + off[1]);
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

/** same tiling convention as wplane, but with a rectangular hole punched out */
export function holePlane(
  w: number,
  h: number,
  hole: { x: number; y: number; w: number; h: number },
  mat: THREE.Material,
  tile = 2.4,
) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, -h / 2);
  s.lineTo(w / 2, -h / 2);
  s.lineTo(w / 2, h / 2);
  s.lineTo(-w / 2, h / 2);
  s.closePath();
  const p = new THREE.Path();
  p.moveTo(hole.x - hole.w / 2, hole.y - hole.h / 2);
  p.lineTo(hole.x + hole.w / 2, hole.y - hole.h / 2);
  p.lineTo(hole.x + hole.w / 2, hole.y + hole.h / 2);
  p.lineTo(hole.x - hole.w / 2, hole.y + hole.h / 2);
  p.closePath();
  s.holes.push(p);
  const g = new THREE.ShapeGeometry(s);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + w / 2) / tile, (pos.getY(i) + h / 2) / tile);
  uv.needsUpdate = true;
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

export function box(w: number, h: number, d: number, mat: THREE.Material, cast = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
}

export function cyl(rt: number, rb: number, h: number, mat: THREE.Material, seg = 14, cast = true) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
}

export function sphere(rx: number, ry: number, rz: number, mat: THREE.Material, seg = 20, cast = true) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, seg, Math.floor(seg * 0.7)), mat);
  m.scale.set(rx, ry, rz);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
}

export function at<T extends THREE.Object3D>(parent: THREE.Object3D, o: T, x: number, y: number, z: number, ry = 0): T {
  o.position.set(x, y, z);
  if (ry) o.rotation.y = ry;
  parent.add(o);
  return o;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

export class Batch {
  private ms: THREE.Matrix4[] = [];
  constructor(public geo: THREE.BufferGeometry, public mat: THREE.Material) {}
  add(x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ry = 0, rz = 0) {
    _e.set(0, ry, rz);
    _q.setFromEuler(_e);
    this.ms.push(_m.clone().compose(new THREE.Vector3(x, y, z), _q.clone(), new THREE.Vector3(sx, sy, sz)));
  }
  build(parent: THREE.Object3D, cast = false) {
    if (!this.ms.length) return null;
    const im = new THREE.InstancedMesh(this.geo, this.mat, this.ms.length);
    this.ms.forEach((m, i) => im.setMatrixAt(i, m));
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = cast;
    im.receiveShadow = true;
    im.frustumCulled = false;
    parent.add(im);
    return im;
  }
}

export function clampAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
