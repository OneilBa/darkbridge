import * as THREE from "three";

/* ------------------------------------------------------------------ */
/*  Small helpers                                                      */
/* ------------------------------------------------------------------ */

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Tileable fractal value noise in 0..1 */
function valueNoise(size: number, seed: number, octaves = 5, base = 4, gain = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  const r = rng(seed);
  let amp = 1;
  let total = 0;
  let freq = base;
  for (let o = 0; o < octaves; o++) {
    const grid = new Float32Array(freq * freq);
    for (let i = 0; i < grid.length; i++) grid[i] = r();
    const cell = size / freq;
    for (let y = 0; y < size; y++) {
      const gy = y / cell;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      const y0m = y0 % freq;
      const y1 = (y0 + 1) % freq;
      for (let x = 0; x < size; x++) {
        const gx = x / cell;
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const sx = fx * fx * (3 - 2 * fx);
        const x0m = x0 % freq;
        const x1 = (x0 + 1) % freq;
        const a = grid[y0m * freq + x0m];
        const b = grid[y0m * freq + x1];
        const c = grid[y1 * freq + x0m];
        const d = grid[y1 * freq + x1];
        out[y * size + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
    }
    total += amp;
    amp *= gain;
    freq *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

let ANISO = 8;

function toTex(c: HTMLCanvasElement, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
  }
  t.anisotropy = ANISO;
  t.needsUpdate = true;
  return t;
}

function imageCanvas(size: number, fn: (x: number, y: number, i: number) => [number, number, number]) {
  const c = makeCanvas(size, size);
  const g = c.getContext("2d")!;
  const img = g.createImageData(size, size);
  let i = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const [r, gg, b] = fn(x, y, i);
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = gg;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/* ------------------------------------------------------------------ */
/*  Texture generators                                                 */
/* ------------------------------------------------------------------ */

function makeWallTextures() {
  const S = 1024;
  const n1 = valueNoise(S, 11, 6, 4);
  const n2 = valueNoise(S, 12, 4, 64, 0.7);
  const n3 = valueNoise(S, 13, 3, 2, 0.6);
  const bw = S / 6;
  const bh = S / 12;
  const mw = 3.2;
  const r = rng(5);
  const tints: number[] = [];
  for (let i = 0; i < 12 * 8; i++) tints.push(r());
  const hMap = new Float32Array(S * S);
  const color = imageCanvas(S, (x, y, i) => {
    const row = Math.floor(y / bh);
    const off = row & 1 ? bw / 2 : 0;
    const xx = (x + off) % S;
    const bx = xx % bw;
    const by = y % bh;
    const d = Math.min(bx, bw - bx, by, bh - by);
    const col = Math.floor(xx / bw);
    const tint = tints[row * 8 + col];
    const mortar = d < mw;
    const soft = Math.min(1, d / (mw * 3.5));
    hMap[i] = mortar ? 0.1 : 0.55 + 0.35 * soft + (n2[i] - 0.5) * 0.25;
    let c = 0.86 + (n1[i] - 0.5) * 0.18 + (n2[i] - 0.5) * 0.08 + (tint - 0.5) * 0.06;
    if (n3[i] < 0.38) c -= (0.38 - n3[i]) * 0.5; // grime blotches
    if (mortar) c *= 0.92;
    if (!mortar && n2[i] > 0.82 && n1[i] < 0.45) c *= 0.7; // chipped paint pits
    const v = clamp255(c * 255);
    return [v, v * 0.99, v * 0.96];
  });
  const bump = imageCanvas(S, (_x, _y, i) => {
    const v = clamp255(hMap[i] * 255);
    return [v, v, v];
  });
  return { map: toTex(color), bump: toTex(bump, false) };
}

function makeFloorTextures(polished: boolean) {
  const S = 512;
  const n1 = valueNoise(S, polished ? 21 : 31, 6, 4);
  const n2 = valueNoise(S, polished ? 22 : 32, 4, 32, 0.7);
  const r = rng(polished ? 3 : 4);
  const color = imageCanvas(S, (x, y, i) => {
    let c = 0.5 + (n1[i] - 0.5) * 0.4 + (n2[i] - 0.5) * 0.12;
    if (r() < 0.025) c -= 0.12 + r() * 0.1;
    else if (r() < 0.02) c += 0.1;
    if (x < 2 || y < 2) c *= 0.55; // expansion joints
    const v = clamp255(c * 255);
    return [v, v * 0.985, v * 0.96];
  });
  const g = color.getContext("2d")!;
  g.strokeStyle = "rgba(20,20,20,0.35)";
  g.lineWidth = 1;
  const rc = rng(77);
  for (let k = 0; k < 4; k++) {
    g.beginPath();
    let x = rc() * S;
    let y = rc() * S;
    g.moveTo(x, y);
    for (let s = 0; s < 14; s++) {
      x += (rc() - 0.5) * 40;
      y += (rc() - 0.3) * 40;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  const rough = imageCanvas(S, (_x, _y, i) => {
    const base = polished ? 0.38 : 0.7;
    const v = clamp255((base + (n1[i] - 0.5) * 0.5 + (n2[i] - 0.5) * 0.25) * 255);
    return [v, v, v];
  });
  const bump = imageCanvas(S, (_x, _y, i) => {
    const v = clamp255((n1[i] * 0.6 + n2[i] * 0.4) * 255);
    return [v, v, v];
  });
  return { map: toTex(color), rough: toTex(rough, false), bump: toTex(bump, false) };
}

function makeGrain() {
  const S = 256;
  const n1 = valueNoise(S, 41, 5, 8);
  const n2 = valueNoise(S, 42, 3, 64, 0.8);
  const c = imageCanvas(S, (_x, _y, i) => {
    const v = clamp255((0.55 + (n1[i] - 0.5) * 0.5 + (n2[i] - 0.5) * 0.3) * 255);
    return [v, v, v];
  });
  return toTex(c, false);
}

function makeWeave(base: [number, number, number], tint = 0.1) {
  const S = 256;
  const n1 = valueNoise(S, 51, 5, 4);
  const c = imageCanvas(S, (x, y, i) => {
    const tw = Math.sin(((x + y) / 256) * Math.PI * 40) * 0.5 + 0.5;
    const tw2 = Math.sin(((x - y) / 256) * Math.PI * 40) * 0.5 + 0.5;
    const k = 0.86 + tw * 0.07 + tw2 * 0.07 + (n1[i] - 0.5) * tint * 2;
    return [clamp255(base[0] * k), clamp255(base[1] * k), clamp255(base[2] * k)];
  });
  const bump = imageCanvas(S, (x, y, i) => {
    const tw = Math.sin(((x + y) / 256) * Math.PI * 40) * 0.5 + 0.5;
    const v = clamp255((tw * 0.6 + n1[i] * 0.4) * 255);
    return [v, v, v];
  });
  return { map: toTex(c), bump: toTex(bump, false) };
}


/** Neutral, tileable skin detail: subtle mottling + pores (used as an albedo
 *  multiplier so one texture works for every skin tone) */
function makeSkinTextures() {
  const S = 512;
  const n1 = valueNoise(S, 71, 5, 6);
  const n2 = valueNoise(S, 72, 4, 32);
  const n3 = valueNoise(S, 73, 2, 128, 0.6);
  const map = imageCanvas(S, (_x, _y, i) => {
    const mottle = (n1[i] - 0.5) * 0.16;
    const pores = (n3[i] - 0.5) * 0.07;
    const warm = (n2[i] - 0.5) * 0.05;
    const k = 0.94 + mottle + pores;
    return [
      clamp255(255 * k * (1 + warm * 0.6)),
      clamp255(255 * k * (1 - warm * 0.1)),
      clamp255(255 * k * (1 - warm * 0.5)),
    ];
  });
  const bump = imageCanvas(S, (_x, _y, i) => {
    const v = clamp255((n2[i] * 0.55 + n3[i] * 0.45) * 255);
    return [v, v, v];
  });
  return { map: toTex(map), bump: toTex(bump, false) };
}

function makeTicking() {
  const S = 512;
  const n1 = valueNoise(S, 61, 5, 4);
  const c = imageCanvas(S, (x, _y, i) => {
    const stripe = Math.floor(x / 16) % 2 === 0;
    let k = 0.9 + (n1[i] - 0.5) * 0.18;
    if (n1[i] < 0.3) k -= 0.12; // stains
    const w = Math.sin(x * 1.2) * 0.02;
    return stripe
      ? [clamp255((205 + w * 255) * k), clamp255(214 * k), clamp255(222 * k)]
      : [clamp255(86 * k), clamp255(112 * k), clamp255(150 * k)];
  });
  return toTex(c);
}

function makeWood() {
  const S = 512;
  const c = makeCanvas(S, S);
  const g = c.getContext("2d")!;
  g.fillStyle = "#8a5f3b";
  g.fillRect(0, 0, S, S);
  const r = rng(91);
  for (let i = 0; i < 900; i++) {
    const y = r() * S;
    const a = 0.04 + r() * 0.18;
    g.strokeStyle = r() < 0.5 ? `rgba(60,34,16,${a})` : `rgba(190,140,90,${a * 0.7})`;
    g.lineWidth = 0.6 + r() * 1.6;
    g.beginPath();
    const ph = r() * 6.28;
    const amp = 1 + r() * 3;
    for (let x = 0; x <= S; x += 16) {
      const yy = y + Math.sin((x / S) * Math.PI * 2 + ph) * amp;
      if (x === 0) g.moveTo(x, yy);
      else g.lineTo(x, yy);
    }
    g.stroke();
  }
  // scuffs and stains
  for (let i = 0; i < 24; i++) {
    g.fillStyle = `rgba(20,10,5,${0.05 + r() * 0.1})`;
    g.beginPath();
    g.ellipse(r() * S, r() * S, 4 + r() * 22, 3 + r() * 10, 0, 0, 6.28);
    g.fill();
  }
  return toTex(c);
}

function makeTile() {
  const S = 512;
  const n1 = valueNoise(S, 71, 4, 8);
  const tiles = 8;
  const ts = S / tiles;
  const hMap = new Float32Array(S * S);
  const c = imageCanvas(S, (x, y, i) => {
    const bx = x % ts;
    const by = y % ts;
    const d = Math.min(bx, ts - bx, by, ts - by);
    const grout = d < 2.2;
    const tid = Math.floor(x / ts) * 13 + Math.floor(y / ts) * 7;
    const tv = ((Math.sin(tid * 12.9898) * 43758.5453) % 1 + 1) % 1;
    hMap[i] = grout ? 0.1 : 0.9;
    let k = 0.9 + (tv - 0.5) * 0.05 + (n1[i] - 0.5) * 0.08;
    if (d < 6 && !grout) k -= 0.04;
    if (grout) return [clamp255(150 * k), clamp255(152 * k), clamp255(146 * k)];
    return [clamp255(232 * k), clamp255(234 * k), clamp255(228 * k)];
  });
  const bump = imageCanvas(S, (_x, _y, i) => {
    const v = clamp255(hMap[i] * 255);
    return [v, v, v];
  });
  return { map: toTex(c), bump: toTex(bump, false) };
}

/* ------------------------------ posters ----------------------------- */

function paperWear(g: CanvasRenderingContext2D, W: number, H: number, seed: number) {
  const r = rng(seed);
  g.globalAlpha = 0.07;
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = r() < 0.5 ? "#000" : "#fff";
    g.fillRect(r() * W, r() * H, 1 + r() * 2, 1 + r() * 2);
  }
  g.globalAlpha = 1;
  // folds
  const folds = [W / 2, 0, 0, H / 3, 0, (H * 2) / 3];
  g.lineWidth = 2;
  g.strokeStyle = "rgba(255,255,255,0.18)";
  g.beginPath();
  g.moveTo(folds[0], 0);
  g.lineTo(folds[0], H);
  g.moveTo(0, folds[3]);
  g.lineTo(W, folds[3]);
  g.moveTo(0, folds[5]);
  g.lineTo(W, folds[5]);
  g.stroke();
  g.strokeStyle = "rgba(0,0,0,0.16)";
  g.beginPath();
  g.moveTo(folds[0] + 2, 0);
  g.lineTo(folds[0] + 2, H);
  g.moveTo(0, folds[3] + 2);
  g.lineTo(W, folds[3] + 2);
  g.moveTo(0, folds[5] + 2);
  g.lineTo(W, folds[5] + 2);
  g.stroke();
  // vignette
  const grad = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.75);
  grad.addColorStop(0, "rgba(0,0,0,0)");
  grad.addColorStop(1, "rgba(0,0,0,0.28)");
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
}

function spaced(g: CanvasRenderingContext2D, text: string, x: number, y: number, sp: number) {
  const widths = [...text].map((ch) => g.measureText(ch).width + sp);
  const total = widths.reduce((a, b) => a + b, 0) - sp;
  let cx = x - total / 2;
  [...text].forEach((ch, i) => {
    g.fillText(ch, cx, y);
    cx += widths[i];
  });
}

function makePoster(kind: number): HTMLCanvasElement {
  const W = 400;
  const H = 580;
  const c = makeCanvas(W, H);
  const g = c.getContext("2d")!;
  const r = rng(100 + kind);
  g.textBaseline = "alphabetic";
  if (kind === 0) {
    // mountain lake
    let gr = g.createLinearGradient(0, 0, 0, H * 0.62);
    gr.addColorStop(0, "#1b2650");
    gr.addColorStop(0.55, "#b4556b");
    gr.addColorStop(1, "#ffc98a");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#ffe8b8";
    g.beginPath();
    g.arc(W * 0.62, H * 0.5, 34, 0, 6.28);
    g.fill();
    const layers = [
      { y: H * 0.5, col: "#6a4f7a", amp: 90 },
      { y: H * 0.55, col: "#3d3563", amp: 80 },
      { y: H * 0.6, col: "#221f45", amp: 60 },
    ];
    for (const L of layers) {
      g.fillStyle = L.col;
      g.beginPath();
      g.moveTo(0, H * 0.7);
      let x = 0;
      while (x <= W) {
        g.lineTo(x, L.y - r() * L.amp);
        x += 28 + r() * 30;
      }
      g.lineTo(W, H * 0.7);
      g.closePath();
      g.fill();
    }
    gr = g.createLinearGradient(0, H * 0.62, 0, H);
    gr.addColorStop(0, "#d28a77");
    gr.addColorStop(1, "#1a1b3a");
    g.fillStyle = gr;
    g.fillRect(0, H * 0.62, W, H * 0.38);
    g.globalAlpha = 0.35;
    g.fillStyle = "#ffe8b8";
    for (let i = 0; i < 18; i++) g.fillRect(W * 0.62 - 30 + r() * 10, H * 0.64 + i * 7, 55 - i * 2.5, 2);
    g.globalAlpha = 1;
    g.fillStyle = "#0c0f22";
    for (let i = 0; i < 16; i++) {
      const x = r() * W;
      const h = 40 + r() * 60;
      g.beginPath();
      g.moveTo(x, H * 0.85 + 70);
      g.lineTo(x - 14, H * 0.85 + 70);
      g.lineTo(x, H * 0.85 + 70 - h);
      g.lineTo(x + 14, H * 0.85 + 70);
      g.fill();
    }
    g.fillStyle = "#fff";
    g.font = "600 22px Georgia, serif";
    spaced(g, "WILDERNESS", W / 2, H - 28, 7);
  } else if (kind === 1) {
    // sports car sunset
    let gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#2a0f4a");
    gr.addColorStop(0.45, "#e2427b");
    gr.addColorStop(0.62, "#ffb347");
    gr.addColorStop(0.62, "#150826");
    gr.addColorStop(1, "#2a0f4a");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#ffd36e";
    g.beginPath();
    g.arc(W / 2, H * 0.52, 80, Math.PI, 0);
    g.fill();
    g.strokeStyle = "rgba(255,80,160,0.6)";
    g.lineWidth = 1.5;
    for (let i = -10; i <= 10; i++) {
      g.beginPath();
      g.moveTo(W / 2, H * 0.62);
      g.lineTo(W / 2 + i * 60, H);
      g.stroke();
    }
    for (let j = 0; j < 8; j++) {
      const y = H * 0.62 + Math.pow(j / 8, 2) * (H * 0.38);
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }
    g.fillStyle = "#07040f";
    g.beginPath();
    g.moveTo(50, 400);
    g.bezierCurveTo(70, 370, 130, 360, 170, 345);
    g.bezierCurveTo(210, 325, 260, 328, 290, 352);
    g.bezierCurveTo(330, 358, 350, 372, 352, 400);
    g.lineTo(340, 412);
    g.lineTo(60, 412);
    g.closePath();
    g.fill();
    g.beginPath();
    g.arc(110, 412, 26, 0, 6.28);
    g.arc(292, 412, 26, 0, 6.28);
    g.fill();
    g.fillStyle = "#e9e9ef";
    g.beginPath();
    g.arc(110, 412, 11, 0, 6.28);
    g.arc(292, 412, 11, 0, 6.28);
    g.fill();
    g.fillStyle = "#ff4d8d";
    g.font = "italic 800 54px Impact, Arial Black, sans-serif";
    g.textAlign = "center";
    g.fillText("SUNSET", W / 2, 90);
    g.fillStyle = "#ffd36e";
    g.fillText("RUN", W / 2, 148);
    g.textAlign = "left";
  } else if (kind === 2) {
    // city night
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#050816");
    gr.addColorStop(1, "#1f2a52");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff";
    for (let i = 0; i < 120; i++) g.fillRect(r() * W, r() * H * 0.6, 1.2, 1.2);
    g.fillStyle = "#f2f0dc";
    g.beginPath();
    g.arc(300, 110, 36, 0, 6.28);
    g.fill();
    g.fillStyle = "#c9c7b2";
    g.beginPath();
    g.arc(288, 100, 8, 0, 6.28);
    g.arc(310, 124, 6, 0, 6.28);
    g.fill();
    let x = 0;
    while (x < W) {
      const w = 30 + r() * 40;
      const h = 120 + r() * 260;
      g.fillStyle = `rgb(${10 + r() * 14},${14 + r() * 14},${30 + r() * 20})`;
      g.fillRect(x, H - h - 60, w, h + 60);
      for (let wy = H - h - 50; wy < H - 70; wy += 14) {
        for (let wx = x + 5; wx < x + w - 6; wx += 11) {
          if (r() < 0.45) {
            g.fillStyle = r() < 0.8 ? "#ffd98a" : "#9fd8ff";
            g.fillRect(wx, wy, 5, 8);
          }
        }
      }
      x += w + 2;
    }
    g.fillStyle = "#fff";
    g.font = "300 40px Helvetica, Arial, sans-serif";
    g.textAlign = "center";
    spaced(g, "NEW CITY", W / 2, 70, 10);
    g.textAlign = "left";
  } else if (kind === 3) {
    // palm beach
    const gr = g.createLinearGradient(0, 0, 0, H * 0.6);
    gr.addColorStop(0, "#38b6c7");
    gr.addColorStop(0.7, "#ffd1a1");
    gr.addColorStop(1, "#ff9a62");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff4d1";
    g.beginPath();
    g.arc(260, H * 0.45, 42, 0, 6.28);
    g.fill();
    const sea = g.createLinearGradient(0, H * 0.55, 0, H * 0.8);
    sea.addColorStop(0, "#1c8fa6");
    sea.addColorStop(1, "#0d4a66");
    g.fillStyle = sea;
    g.fillRect(0, H * 0.55, W, H * 0.25);
    g.fillStyle = "#e9c88f";
    g.fillRect(0, H * 0.78, W, H * 0.22);
    g.strokeStyle = "#2b1a10";
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(90, H * 0.95);
    g.quadraticCurveTo(110, H * 0.6, 170, H * 0.28);
    g.stroke();
    g.strokeStyle = "#0e4a2c";
    g.lineWidth = 5;
    for (let i = 0; i < 9; i++) {
      const a = -0.4 + i * 0.5;
      g.beginPath();
      g.moveTo(170, H * 0.28);
      g.quadraticCurveTo(170 + Math.cos(a) * 60, H * 0.28 - 50 + Math.sin(a) * 20, 170 + Math.cos(a) * 110, H * 0.28 + 30 + Math.sin(a) * 50);
      g.stroke();
    }
    g.fillStyle = "#fff";
    g.font = "700 46px Georgia, serif";
    g.textAlign = "center";
    spaced(g, "FREEDOM", W / 2, H - 40, 6);
    g.textAlign = "left";
  } else {
    // basketball poster
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#c2410c");
    gr.addColorStop(1, "#431407");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#111";
    g.beginPath();
    g.arc(W / 2, 270, 130, 0, 6.28);
    g.fill();
    g.strokeStyle = "#e5671a";
    g.lineWidth = 7;
    g.beginPath();
    g.arc(W / 2, 270, 120, 0, 6.28);
    g.moveTo(W / 2 - 120, 270);
    g.lineTo(W / 2 + 120, 270);
    g.moveTo(W / 2, 150);
    g.lineTo(W / 2, 390);
    g.stroke();
    g.beginPath();
    g.arc(W / 2 - 140, 270, 120, -0.9, 0.9);
    g.arc(W / 2 + 140, 270, 120, Math.PI - 0.9, Math.PI + 0.9);
    g.stroke();
    g.fillStyle = "#fff";
    g.font = "900 70px Impact, Arial Black, sans-serif";
    g.textAlign = "center";
    g.fillText("SLAM", W / 2, 80);
    g.font = "700 26px Helvetica, Arial, sans-serif";
    spaced(g, "FINALS NIGHT", W / 2, H - 50, 8);
    g.textAlign = "left";
  }
  paperWear(g, W, H, 300 + kind);
  return c;
}

function makeFamilyPhoto() {
  const W = 260;
  const H = 200;
  const c = makeCanvas(W, H);
  const g = c.getContext("2d")!;
  g.fillStyle = "#f4f1ea";
  g.fillRect(0, 0, W, H);
  const gr = g.createLinearGradient(0, 14, 0, H - 38);
  gr.addColorStop(0, "#8fb4d6");
  gr.addColorStop(1, "#7aa45a");
  g.fillStyle = gr;
  g.fillRect(14, 14, W - 28, H - 52);
  const people = [
    { x: 80, h: 70, col: "#a23b3b" },
    { x: 125, h: 84, col: "#2f4f7a" },
    { x: 170, h: 64, col: "#c9a227" },
  ];
  for (const p of people) {
    g.fillStyle = "#e0b08a";
    g.beginPath();
    g.arc(p.x, H - 38 - p.h - 12, 11, 0, 6.28);
    g.fill();
    g.fillStyle = p.col;
    g.beginPath();
    g.roundRect(p.x - 15, H - 38 - p.h, 30, p.h, 10);
    g.fill();
  }
  g.fillStyle = "rgba(255,255,255,0.12)";
  g.fillRect(14, 14, W - 28, 40);
  paperWear(g, W, H, 999);
  return c;
}

function makeTally() {
  const W = 512;
  const H = 256;
  const c = makeCanvas(W, H);
  const g = c.getContext("2d")!;
  const r = rng(808);
  g.strokeStyle = "rgba(25,25,25,0.8)";
  g.lineCap = "round";
  const groups = 11;
  for (let i = 0; i < groups; i++) {
    const gx = 30 + (i % 6) * 78;
    const gy = 40 + Math.floor(i / 6) * 100;
    g.lineWidth = 3.4;
    const full = i < groups - 1 ? 5 : 3;
    for (let k = 0; k < Math.min(4, full); k++) {
      g.beginPath();
      g.moveTo(gx + k * 12 + r() * 2, gy + r() * 3);
      g.lineTo(gx + k * 12 + r() * 3, gy + 62 + r() * 3);
      g.stroke();
    }
    if (full === 5) {
      g.beginPath();
      g.moveTo(gx - 8, gy + 52);
      g.lineTo(gx + 54, gy + 8);
      g.stroke();
    }
  }
  return toTex(c, true, false);
}

function makeSky() {
  const S = 256;
  const n = valueNoise(S, 111, 5, 4);
  const c = imageCanvas(S, (x, y, i) => {
    const t = y / S;
    const cl = Math.max(0, n[i] - 0.45) * 2.2;
    const r = 150 + t * 60 + cl * 70;
    const gg = 190 + t * 40 + cl * 55;
    const b = 235 + t * 10 + cl * 20;
    void x;
    return [clamp255(r), clamp255(gg), clamp255(b)];
  });
  return toTex(c);
}

function makeGobo() {
  const S = 512;
  const c = makeCanvas(S, S);
  const g = c.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, S, S);
  g.fillStyle = "#fff";
  const cols = 5;
  const rows = 3;
  const pw = S / cols;
  const ph = S / rows;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      g.fillRect(x * pw + 10, y * ph + 12, pw - 20, ph - 24);
    }
  }
  const t = toTex(c, true, false);
  t.minFilter = THREE.LinearFilter;
  return t;
}

export function makeBlobTexture() {
  const c = makeCanvas(128, 128);
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  gr.addColorStop(0, "rgba(0,0,0,0.75)");
  gr.addColorStop(0.5, "rgba(0,0,0,0.35)");
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return toTex(c, true, false);
}

export function makeAOTexture() {
  const c = makeCanvas(8, 64);
  const g = c.getContext("2d")!;
  const gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, "rgba(0,0,0,0.8)");
  gr.addColorStop(0.35, "rgba(0,0,0,0.3)");
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 8, 64);
  const t = toTex(c, true, false);
  return t;
}

export function labelTexture(
  lines: string[],
  w: number,
  h: number,
  opts: { bg?: string; fg?: string; font?: string; border?: string } = {}
) {
  const c = makeCanvas(w, h);
  const g = c.getContext("2d")!;
  if (opts.bg) {
    g.fillStyle = opts.bg;
    g.fillRect(0, 0, w, h);
  }
  if (opts.border) {
    g.strokeStyle = opts.border;
    g.lineWidth = Math.max(2, h * 0.04);
    g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);
  }
  g.fillStyle = opts.fg ?? "#111";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const lh = h / (lines.length + 0.4);
  const size = Math.min(lh * 0.82, w / 6);
  g.font = opts.font ?? `700 ${size}px Helvetica, Arial, sans-serif`;
  lines.forEach((l, i) => g.fillText(l, w / 2, lh * (i + 0.75)));
  return toTex(c, true, false);
}

/* ------------------------------------------------------------------ */
/*  Material library                                                   */
/* ------------------------------------------------------------------ */

export interface Assets {
  m: Record<string, THREE.Material> & {
    wallUp: THREE.MeshStandardMaterial;
    wallLow: THREE.MeshStandardMaterial;
    wallHall: THREE.MeshStandardMaterial;
    wallHallLow: THREE.MeshStandardMaterial;
    ceiling: THREE.MeshStandardMaterial;
    floorCell: THREE.MeshStandardMaterial;
    floorHall: THREE.MeshStandardMaterial;
    bars: THREE.MeshStandardMaterial;
    steel: THREE.MeshStandardMaterial;
    steelBright: THREE.MeshStandardMaterial;
    frame: THREE.MeshStandardMaterial;
    mattress: THREE.MeshStandardMaterial;
    sheet: THREE.MeshStandardMaterial;
    blanket: THREE.MeshStandardMaterial;
    blanketSolid: THREE.MeshStandardMaterial;
    blanketGrey: THREE.MeshStandardMaterial;
    pillow: THREE.MeshStandardMaterial;
    wood: THREE.MeshStandardMaterial;
    plastic: THREE.MeshStandardMaterial;
    plasticWhite: THREE.MeshStandardMaterial;
    porcelain: THREE.MeshPhysicalMaterial;
    tile: THREE.MeshStandardMaterial;
    mirror: THREE.MeshStandardMaterial;
    lamp: THREE.MeshStandardMaterial;
    black: THREE.MeshStandardMaterial;
    rubber: THREE.MeshStandardMaterial;
    paper: THREE.MeshStandardMaterial;
    orange: THREE.MeshStandardMaterial;
    yellow: THREE.MeshStandardMaterial;
    curtain: THREE.MeshStandardMaterial;
    water: THREE.MeshStandardMaterial;
    sky: THREE.MeshBasicMaterial;
    tvScreen: THREE.MeshBasicMaterial;
    blob: THREE.MeshBasicMaterial;
    ao: THREE.MeshBasicMaterial;
    uniformInmate: THREE.MeshStandardMaterial;
    uniformGuard: THREE.MeshStandardMaterial;
    pantsGuard: THREE.MeshStandardMaterial;
    concrete: THREE.MeshStandardMaterial;
    concreteDark: THREE.MeshStandardMaterial;
    rubble: THREE.MeshStandardMaterial;
  };
  tex: {
    skin: THREE.Texture;
    skinBump: THREE.Texture;
    cloth: THREE.Texture;
    clothBump: THREE.Texture;
    posters: THREE.Texture[];
    photo: THREE.Texture;
    tally: THREE.Texture;
    gobo: THREE.Texture;
    sky: THREE.Texture;
    grain: THREE.Texture;
  };
}

export function buildAssets(maxAniso: number): Assets {
  ANISO = Math.min(8, maxAniso);
  const wall = makeWallTextures();
  const floorC = makeFloorTextures(false);
  const floorH = makeFloorTextures(true);
  const grain = makeGrain();
  const sheetW = makeWeave([186, 192, 200], 0.08);
  const blanketW = makeWeave([92, 98, 70], 0.18);
  const greyW = makeWeave([120, 124, 130], 0.12);
  const pillowW = makeWeave([225, 225, 220], 0.06);
  const orangeW = makeWeave([232, 96, 30], 0.07);
  const navyW = makeWeave([104, 116, 132], 0.07);
  const pantsW = makeWeave([40, 44, 54], 0.07);
  for (const w of [sheetW, blanketW, greyW, pillowW]) {
    w.map.repeat.set(3, 3);
    w.bump.repeat.set(3, 3);
  }
  const ticking = makeTicking();
  const skinT = makeSkinTextures();
  const clothT = makeWeave([236, 236, 232], 0.05);
  const wood = makeWood();
  const tile = makeTile();
  const sky = makeSky();
  const gobo = makeGobo();

  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);

  const wallUp = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 0.9, color: 0xa9a592, roughness: 0.9, metalness: 0 });
  const wallLow = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 0.9, color: 0x56706b, roughness: 0.82, metalness: 0 });
  const wallHall = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 1.0, color: 0x9a9c8f, roughness: 0.9 });
  const wallHallLow = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 1.0, color: 0x3f565e, roughness: 0.8 });
  const ceiling = std({ map: floorC.map, bumpMap: floorC.bump, bumpScale: 1.2, color: 0xb4b1a6, roughness: 0.95 });
  const floorCell = std({ map: floorC.map, roughnessMap: floorC.rough, bumpMap: floorC.bump, bumpScale: 1.5, color: 0x8d8981, roughness: 1, metalness: 0 });
  const floorHall = std({ map: floorH.map, roughnessMap: floorH.rough, bumpMap: floorH.bump, bumpScale: 1, color: 0x948f86, roughness: 1, metalness: 0.02 });
  const bars = std({ color: 0x2c3138, roughness: 0.5, metalness: 0.75, roughnessMap: grain });
  const steel = std({ color: 0x77808a, roughness: 0.42, metalness: 0.85, roughnessMap: grain });
  const steelBright = std({ color: 0xb8c0c8, roughness: 0.3, metalness: 1, roughnessMap: grain });
  const frame = std({ color: 0x3b4650, roughness: 0.55, metalness: 0.6, roughnessMap: grain });
  const mattress = std({ map: ticking, color: 0xffffff, roughness: 0.95, bumpMap: sheetW.bump, bumpScale: 0.8 });
  const sheet = std({ map: sheetW.map, bumpMap: sheetW.bump, bumpScale: 0.7, roughness: 0.92 });
  const blanket = std({ map: blanketW.map, bumpMap: blanketW.bump, bumpScale: 0.5, roughness: 1 });
  const blanketSolid = std({ color: 0x5d6347, roughness: 1, bumpMap: grain, bumpScale: 0.35 });
  const blanketGrey = std({ map: greyW.map, bumpMap: greyW.bump, bumpScale: 1.2, roughness: 1 });
  const pillow = std({ map: pillowW.map, bumpMap: pillowW.bump, bumpScale: 0.6, roughness: 0.95 });
  const woodM = std({ map: wood, color: 0xd8c0a0, roughness: 0.6, bumpMap: wood, bumpScale: 0.6 });
  const plastic = std({ color: 0x4b6a8a, roughness: 0.45, metalness: 0.0 });
  const plasticWhite = std({ color: 0xe5e5e0, roughness: 0.4 });
  const porcelain = new THREE.MeshPhysicalMaterial({ color: 0xf4f4ef, roughness: 0.14, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.15 });
  const tileM = std({ map: tile.map, bumpMap: tile.bump, bumpScale: 0.8, color: 0xb9bdb8, roughness: 0.3, metalness: 0 });
  const mirror = std({ color: 0xa9b4ba, roughness: 0.12, metalness: 0.7, emissive: 0x27303a, emissiveIntensity: 1 });
  const lamp = std({ color: 0x222222, emissive: new THREE.Color(0xfff3d6), emissiveIntensity: 2.2 });
  const black = std({ color: 0x0c0c0e, roughness: 0.6, metalness: 0.2 });
  const rubber = std({ color: 0x18181a, roughness: 0.9 });
  const paper = std({ color: 0xe9e6da, roughness: 0.9 });
  const orange = std({ map: orangeW.map, bumpMap: orangeW.bump, bumpScale: 0.8, color: 0xffffff, roughness: 0.92 });
  const yellow = std({ color: 0xd9b21a, roughness: 0.5 });
  const curtain = std({ color: 0xb6c9cf, roughness: 0.6, transparent: true, opacity: 0.82, side: THREE.DoubleSide });
  const water = new THREE.MeshStandardMaterial({ color: 0xdff3ff, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.55 });
  const skyM = new THREE.MeshBasicMaterial({ map: sky, color: 0xffffff, toneMapped: false });
  const tv = new THREE.MeshBasicMaterial({ color: 0x8ab4ff, toneMapped: false });
  const blob = new THREE.MeshBasicMaterial({ map: makeBlobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const ao = new THREE.MeshBasicMaterial({ map: makeAOTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const uniformInmate = std({ map: orangeW.map, bumpMap: orangeW.bump, bumpScale: 0.8, roughness: 0.9 });
  const uniformGuard = std({ map: navyW.map, bumpMap: navyW.bump, bumpScale: 0.8, roughness: 0.88 });
  const pantsGuard = std({ map: pantsW.map, bumpMap: pantsW.bump, bumpScale: 0.8, roughness: 0.9 });
  // raw concrete behind the bathroom tile (the face you break through) and the
  // cool near-black of the void inside the wall
  const concrete = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 1.6, color: 0x8d8a80, roughness: 1, metalness: 0 });
  const concreteDark = std({ map: wall.map, bumpMap: wall.bump, bumpScale: 2.2, color: 0x2b2a28, roughness: 1, metalness: 0 });
  const rubble = std({ color: 0x9c968a, roughness: 0.96, metalness: 0.02, flatShading: true });

  const posters = [0, 1, 2, 3, 4].map((k) => toTex(makePoster(k), true, false));
  const photo = toTex(makeFamilyPhoto(), true, false);
  const tally = makeTally();

  return {
    m: {
      wallUp, wallLow, wallHall, wallHallLow, ceiling, floorCell, floorHall, bars, steel, steelBright, frame,
      mattress, sheet, blanket, blanketSolid, blanketGrey, pillow, wood: woodM, plastic, plasticWhite, porcelain, tile: tileM, mirror,
      lamp, black, rubber, paper, orange, yellow, curtain, water, sky: skyM, tvScreen: tv, blob, ao,
      uniformInmate, uniformGuard, pantsGuard, concrete, concreteDark, rubble,
    },
    tex: {
      skin: skinT.map,
      skinBump: skinT.bump,
      cloth: clothT.map,
      clothBump: clothT.bump,
      posters, photo, tally, gobo, sky, grain,
    },
  };
}
