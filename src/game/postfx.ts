import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uOpen: { value: 1 },
    uBlur: { value: 0 },
    uFade: { value: 0 },
    uVignette: { value: 0.55 },
    uGrain: { value: 0.045 },
    uBeat: { value: 0 },
    uExposure: { value: 1 },
    uLidLight: { value: 0.4 },
    uAlarm: { value: 0 },
    uJump: { value: 0 },
    uFlash: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uOpen, uBlur, uFade, uVignette, uGrain, uBeat, uExposure, uLidLight, uAlarm, uJump, uFlash;
    uniform vec2 uRes;
    varying vec2 vUv;

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    vec3 blurSample(vec2 uv, float r) {
      if (r < 0.0004) return texture2D(tDiffuse, uv).rgb;
      vec3 acc = vec3(0.0);
      float asp = uRes.y / uRes.x;
      for (int i = 0; i < 22; i++) {
        float fi = float(i);
        float a = fi * 2.39996;
        float rad = sqrt((fi + 0.5) / 22.0) * r;
        acc += texture2D(tDiffuse, uv + vec2(cos(a) * asp, sin(a)) * rad).rgb;
      }
      return acc / 22.0;
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;

      // eyelids
      float ax = abs(c.x) * 2.0;
      float aperture = uOpen * 0.62 * (1.0 - 0.5 * ax * ax) + smoothstep(0.82, 1.0, uOpen) * 1.2;
      float edge = abs(c.y) - aperture; // > 0 : covered
      float soft = 0.02 + 0.05 * (1.0 - uOpen);
      float lid = smoothstep(-soft, soft, edge);
      float inside = clamp(-edge / 0.2, 0.0, 1.0);

      float blur = uBlur + (1.0 - inside) * 0.014 * (1.0 - uOpen * 0.6) * step(uOpen, 0.995);
      // slight chromatic aberration at the edges
      float ab = 0.0007 + dot(c, c) * 0.0028;
      vec3 col;
      if (blur > 0.0004) {
        col = blurSample(uv, blur);
      } else {
        col.r = texture2D(tDiffuse, uv + c * ab * 0.8).r;
        col.g = texture2D(tDiffuse, uv).g;
        col.b = texture2D(tDiffuse, uv - c * ab * 0.8).b;
      }

      // overexposed "just woke up" brightness
      col *= uExposure;
      col += max(col - 0.75, 0.0) * (uExposure - 1.0) * 1.2;

      // subtle filmic contrast + desaturation
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(l), col, 0.94);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.18);

      // lid color: skin-lit red near the edge, almost black deeper
      float depth = max(edge, 0.0);
      float glow = exp(-depth * 11.0);
      vec3 lidCol = vec3(0.006, 0.002, 0.002) + vec3(0.55, 0.13, 0.07) * glow * uLidLight;
      col = mix(col, lidCol, lid);

      // vignette (pulses with the heartbeat)
      float v = smoothstep(0.95, 0.28, length(c * vec2(1.15, 1.0)));
      col *= mix(1.0, v, clamp(uVignette + uBeat * 0.25, 0.0, 1.0));

      // ---- the bust: the room bleeds red from the edges in ----
      float rv = smoothstep(0.98, 0.15, length(c * vec2(1.06, 1.0)));
      float pulse = 0.84 + 0.16 * sin(uTime * 10.5);
      col = mix(col, col * vec3(1.3, 0.46, 0.46), uAlarm * 0.85);
      col += vec3(0.78, 0.045, 0.055) * pow(1.0 - rv, 2.1) * uAlarm * 1.15 * pulse;
      float lum2 = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, vec3(lum2 * 0.5, lum2 * 0.06, lum2 * 0.07), uAlarm * 0.55);

      // ---- jumpscare flash ----
      col = mix(col, vec3(1.0, 0.93, 0.9), uJump * 0.5);
      col += uJump * 0.12 * (0.5 + 0.5 * sin(uTime * 70.0));

      // ---- the wall coming down: white-hot, with the heat rolling outward ----
      float heat = smoothstep(1.05, 0.0, length(c * vec2(1.0, 1.15)));
      col = mix(col, vec3(1.0, 0.96, 0.86), uFlash * (0.55 + 0.45 * heat));
      col += vec3(1.0, 0.62, 0.24) * uFlash * heat * 0.5;

      // grain
      float n = hash(uv * uRes + fract(uTime) * 91.7);
      col += (n - 0.5) * uGrain * (1.0 - l * 0.4);

      col *= (1.0 - uFade);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class PostFX {
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  final: ShaderPass;

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const size = renderer.getSize(new THREE.Vector2());
    // explicit MSAA target: the default composer target has no samples, which
    // left every silhouette jaggies (what read as "pixelated" edges)
    const rt = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.renderTarget1.samples = 4;
    this.composer.renderTarget2.samples = 4;
    this.composer.renderTarget1.texture.type = THREE.HalfFloatType;
    this.composer.renderTarget2.texture.type = THREE.HalfFloatType;
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(size, 0.22, 0.55, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.final = new ShaderPass(FinalShader);
    this.composer.addPass(this.final);
    this.setSize(size.x, size.y);
  }

  get u() {
    return this.final.uniforms as typeof FinalShader.uniforms;
  }

  setSize(w: number, h: number) {
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.u.uRes.value.set(w * pr, h * pr);
  }

  render(dt: number, time: number) {
    this.u.uTime.value = time;
    this.composer.render(dt);
  }
}
