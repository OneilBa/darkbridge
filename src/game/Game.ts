import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { buildAssets, Assets } from "./assets";
import { buildWorld, World } from "./world";
import { populate, makeIntroGuard, Crowd } from "./npcs";
import { Person } from "./person";
import { AudioEngine } from "./audio";
import { PostFX } from "./postfx";
import { AABB, Interactable } from "./util";

export type Phase = "title" | "black" | "blink" | "look" | "guard" | "dialogue" | "leave" | "timecard" | "play";

export interface UIState {
  loading: boolean;
  started: boolean;
  phase: Phase;
  subtitle: { who: string; text: string } | null;
  title: string | null;
  titleOn: boolean;
  hint: string | null;
  prompt: string | null;
  notice: string | null;
  card: boolean;
  locked: boolean;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
const linear = (k: number) => k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);

interface Tween {
  t: number;
  dur: number;
  fn: (k: number) => void;
  ease: (k: number) => number;
  done: () => void;
  fail: (e: unknown) => void;
}

/** thrown through the cutscene promise chain when the player skips */
class SkipSignal extends Error {}

export class Game {
  private container: HTMLElement;
  private ui: (s: Partial<UIState>) => void;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(72, 1, 0.04, 140);
  private post!: PostFX;
  private assets!: Assets;
  private world!: World;
  private crowd!: Crowd;
  private guard!: Person;
  private audio = new AudioEngine();

  private time = 0;
  private last = 0;
  private tweens: Tween[] = [];
  private disposed = false;
  private began = false;
  private phase: Phase = "title";

  // look state
  private mode: "lying" | "standing" = "lying";
  private theta = 1.0; // lying nod
  private phi = 0; // lying head turn
  private yaw = Math.PI;
  private pitch = 0;
  private pull = 0; // soft look-at strength (cutscene)
  private pullTheta = 0;
  private pullPhi = 0;
  private headLying = new THREE.Vector3(-1.35, 1.69, -4.2);
  private pos = new THREE.Vector3(0, 0, -2.7);
  private vel = new THREE.Vector2();
  private stepAcc = 0;
  private bob = 0;

  // post state
  private open = 0;
  private fade = 0;
  private blur = 0.03;
  private exposure = 1.8;

  private keys = new Set<string>();
  private dragging = false;
  private noticeTimer = 0;
  private promptCur: Interactable | null = null;
  private tmpV = new THREE.Vector3();
  private tmpF = new THREE.Vector3();
  private tmpU = new THREE.Vector3();
  private firstFrame = true;
  private guardCast = false;
  private farFlag = 0;
  private dtMax = 0.05;
  private muted = false;
  private nearDoor = 0;
  private doorCool = 6;
  private subTimer = 0;
  private introRunning = false;
  private timers = new Set<number>();
  private walkWaiters = new Set<(e: unknown) => void>();
  private adaptive = true;
  private pr = 1;
  private fpsT = 0;
  private fpsN = 0;

  private handlers: [EventTarget, string, EventListener][] = [];

  constructor(container: HTMLElement, ui: (s: Partial<UIState>) => void) {
    this.container = container;
    this.ui = ui;
    this.init();
  }

  /* ================================================================ */
  /*  Setup                                                            */
  /* ================================================================ */
  private init() {
    const r = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    this.renderer = r;
    this.pr = Math.min(window.devicePixelRatio || 1, 1.5);
    r.setPixelRatio(this.pr);
    r.setSize(this.container.clientWidth, this.container.clientHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.domElement.style.display = "block";
    r.domElement.style.width = "100%";
    r.domElement.style.height = "100%";
    this.container.appendChild(r.domElement);

    this.assets = buildAssets(r.capabilities.getMaxAnisotropy());
    this.assets.m.sky.color.setRGB(2.1, 2.25, 2.5);

    const pmrem = new THREE.PMREMGenerator(r);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.22;
    this.scene.background = new THREE.Color(0x000000);
    this.scene.fog = new THREE.FogExp2(0x1b2127, 0.011);

    this.world = buildWorld(this.assets, {
      notice: (m) => this.notice(m),
      water: (on) => this.audio.water(on),
      flush: () => this.audio.flush(),
      click: () => this.audio.click(),
      rattle: () => this.audio.rattle(),
      toggleLight: () => this.world.setCellLight(this.world.cellLightOn ? 0 : 1),
    });
    this.scene.add(this.world.group);
    this.world.setCellLight(0.4);
    this.world.cellLightOn = true;
    // hall shadow lights are static: render once
    this.world.hallShadowLights.forEach((l) => {
      l.shadow.autoUpdate = false;
      l.shadow.needsUpdate = true;
    });

    this.crowd = populate(this.scene, this.assets, (p, jingle) => this.npcStep(p, jingle));
    this.guard = makeIntroGuard(this.scene, this.assets, (p, jingle) => this.npcStep(p, jingle, true));
    this.guard.blob.visible = false;

    this.post = new PostFX(r, this.scene, this.camera);
    this.camera.rotation.order = "YXZ";
    this.resize();

    const on = (t: EventTarget, ev: string, fn: (e: never) => void) => {
      t.addEventListener(ev, fn as unknown as EventListener);
      this.handlers.push([t, ev, fn as unknown as EventListener]);
    };
    on(window, "resize", () => this.resize());
    on(window, "keydown", (e: KeyboardEvent) => this.onKey(e, true));
    on(window, "keyup", (e: KeyboardEvent) => this.onKey(e, false));
    on(window, "mousemove", (e: MouseEvent) => this.onMouse(e));
    on(r.domElement, "mousedown", () => {
      this.dragging = true;
      if (this.began && !document.pointerLockElement) this.requestLock();
    });
    on(window, "mouseup", () => (this.dragging = false));
    on(document, "pointerlockchange", () => this.ui({ locked: !!document.pointerLockElement }));
    on(window, "blur", () => this.keys.clear());

    this.last = performance.now();
    r.setAnimationLoop(() => this.frame());
    this.setupDebug();
    window.setTimeout(() => this.ui({ loading: false }), 300);
  }

  private setupDebug() {
    const q = new URLSearchParams(window.location.search);
    const skip = q.get("skip");
    if (q.get("fast")) this.dtMax = parseFloat(q.get("fast") || "0.25") || 0.25;
    if (q.get("fast") || q.get("skip")) this.adaptive = false;
    if (skip) {
      window.setTimeout(() => {
        this.began = true;
        this.ui({ started: true });
        this.audio.init();
        if (skip === "play") this.enterPlay();
        else if (skip === "look") {
          this.setPhase("look");
          this.open = 1;
          this.blur = 0;
          this.exposure = 1;
          this.guard.root.visible = true;
          this.world.setCellLight(0.12);
        } else if (skip === "guard") {
          void this.runIntro(true);
        }
        const cam = q.get("cam");
        if (cam) {
          const [x, y, z, yaw, pitch] = cam.split(",").map(Number);
          this.pos.set(x, 0, z);
          this.camera.position.set(x, y, z);
          this.yaw = yaw;
          this.pitch = pitch;
          this.mode = "standing";
          this.fade = 0;
          this.open = 1;
        }
      }, 500);
    }
    (window as unknown as { __game: Game }).__game = this;
  }

  /** debug helper used for automated screenshots */
  debugView(x: number, y: number, z: number, yaw: number, pitch: number) {
    this.ui({ locked: true, hint: null, card: false, prompt: null });
    this.mode = "standing";
    this.pos.set(x, 0, z);
    this.camera.position.set(x, y, z);
    this.yaw = yaw;
    this.pitch = pitch;
    this.fade = 0;
    this.open = 1;
    this.blur = 0;
    this.exposure = 1;
    this.vel.set(0, 0);
  }

  debugGuard() {
    this.ui({ locked: true, hint: null });
    this.mode = "lying";
    this.theta = 1.2;
    this.phi = 0.5;
    this.open = 1;
    this.fade = 0;
    this.blur = 0;
    this.exposure = 1;
    this.world.setCellLight(1);
    this.world.setDoor(1.75);
    this.guard.root.visible = true;
    this.guard.setPosition(-0.4, 0, -3.1, Math.atan2(this.headLying.x + 0.4, this.headLying.z + 3.1));
    this.guard.lookTarget = this.headLying.clone();
    this.guard.talking = true;
    this.enableGuardShadow(true);
    this.world.cellLight.shadow.autoUpdate = true;
    this.setPhase("dialogue");
    this.startPull(true);
  }

  debugLying(theta: number, phi: number) {
    this.ui({ locked: true, hint: null });
    this.mode = "lying";
    this.theta = theta;
    this.phi = phi;
    this.fade = 0;
    this.open = 1;
    this.blur = 0;
    this.exposure = 1;
  }

  private resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1.2 ? 80 : 72;
    this.camera.updateProjectionMatrix();
    this.post.setSize(w, h);
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.handlers.forEach(([t, ev, fn]) => t.removeEventListener(ev, fn));
    this.audio.stopSpeech();
    if (document.pointerLockElement) document.exitPointerLock();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    if (this.audio.ctx) void this.audio.ctx.close();
  }

  /* ================================================================ */
  /*  Input                                                            */
  /* ================================================================ */
  requestLock() {
    try {
      const p = this.renderer.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === "function") p.catch(() => undefined);
    } catch {
      /* not available */
    }
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    if (down && e.code === "KeyM" && this.audio.ready) {
      this.muted = !this.muted;
      this.audio.setMaster(this.muted ? 0 : 0.9, 0.1);
    }
    if (down && e.code === "KeyE" && this.phase === "play" && this.promptCur) {
      this.promptCur.action();
    }
  }

  private onMouse(e: MouseEvent) {
    const locked = !!document.pointerLockElement;
    if (!locked && !this.dragging) return;
    if (!this.began) return;
    const dx = e.movementX || 0;
    const dy = e.movementY || 0;
    const s = 0.0023;
    this.applyLook(dx * s, dy * s);
  }

  private applyLook(dx: number, dy: number) {
    if (this.mode === "lying") {
      if (this.phase === "black" || this.phase === "blink" || this.phase === "timecard") return;
      this.phi = Math.max(-1.55, Math.min(1.55, this.phi - dx));
      this.theta = Math.max(-0.55, Math.min(1.8, this.theta + dy));
    } else {
      this.yaw -= dx;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy));
    }
  }

  /* ================================================================ */
  /*  Utilities                                                        */
  /* ================================================================ */
  private setPhase(p: Phase) {
    this.phase = p;
    this.ui({ phase: p });
  }

  private tween(dur: number, fn: (k: number) => void, ease: (k: number) => number = easeInOut) {
    return new Promise<void>((res, rej) => {
      this.tweens.push({ t: 0, dur: Math.max(0.0001, dur), fn, ease, done: res, fail: rej });
    });
  }

  private sleep(s: number) {
    return this.tween(s, () => undefined, linear);
  }

  private eyes(to: number, dur: number) {
    const from = this.open;
    return this.tween(dur, (k) => (this.open = lerp(from, to, k)), to > from ? easeInOut : easeOut);
  }

  /** setTimeout that is cancelled when the cutscene is skipped */
  private later(ms: number, fn: () => void) {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  private clearTimers() {
    this.timers.forEach((id) => window.clearTimeout(id));
    this.timers.clear();
  }

  private notice(msg: string) {
    this.ui({ notice: msg });
    this.noticeTimer = 4.2;
  }

  private npcStep(p: Person, jingle: boolean, loud = false) {
    const d = p.root.position.distanceTo(this.camera.position);
    if (d > 24 || !this.audio.ready) return;
    const pos = this.tmpV.copy(p.root.position);
    pos.y += 0.1;
    const guard = p.kind === "guard";
    this.audio.footstep(pos.clone(), (loud ? 1.15 : 0.7) * (guard ? 1 : 0.8), guard);
    if (jingle) this.audio.keys(pos.clone().setY(1), loud ? 0.9 : 0.5);
  }

  /* ================================================================ */
  /*  Cutscene                                                         */
  /* ================================================================ */
  begin() {
    if (this.began) return;
    this.began = true;
    this.audio.init();
    this.audio.resume();
    this.requestLock();
    this.ui({ started: true, locked: !!document.pointerLockElement });
    void this.runIntro();
  }

  /** Public: the player held the skip button through the cutscene. */
  skipCutscene() {
    if (!this.began || this.phase === "play" || this.phase === "title") return;
    this.cancelCutscene();
  }

  private cancelCutscene() {
    if (!this.introRunning) return;
    const pending = this.tweens;
    this.tweens = [];
    for (const tw of pending) tw.fail(new SkipSignal());
    const walkers = [...this.walkWaiters];
    this.walkWaiters.clear();
    for (const fail of walkers) fail(new SkipSignal());
  }

  /** await a walking NPC, but allow the cutscene to be skipped mid-walk */
  private waitWalk(p: Promise<void>) {
    return new Promise<void>((res, rej) => {
      const fail = (e: unknown) => rej(e);
      this.walkWaiters.add(fail);
      p.then(
        () => {
          this.walkWaiters.delete(fail);
          res();
        },
        () => {
          this.walkWaiters.delete(fail);
          res();
        }
      );
    });
  }

  private async runIntro(skipBlink = false) {
    this.introRunning = true;
    try {
      await this.introBody(skipBlink);
    } catch (e) {
      if (!(e instanceof SkipSignal)) throw e;
      this.finishSkip();
    } finally {
      this.introRunning = false;
    }
  }

  /** Jump straight into the cell, as if the cutscene had played out. */
  private finishSkip() {
    const a = this.audio;
    this.tweens = [];
    a.stopSpeech();
    a.heartbeat(false);
    a.setMuffle(20000, 0.2);
    a.setMaster(0.9, 0.5);
    a.setHum(1, 0.6);
    a.hallLevel = 1;
    this.pull = 0;
    this.guard.halt();
    this.guard.talking = false;
    this.guard.lookTarget = null;
    this.guard.root.visible = false;
    this.enableGuardShadow(false);
    this.world.setDoor(0);
    this.world.setCellLight(1);
    this.world.cellLight.shadow.autoUpdate = false;
    this.world.cellLight.shadow.needsUpdate = true;
    this.keys.clear();
    this.clearTimers();
    this.open = 1;
    this.fade = 0;
    this.blur = 0;
    this.exposure = 1;
    this.enterPlay();
    this.ui({ subtitle: null, title: null, titleOn: false, hint: null, card: true });
    this.later(5200, () => this.ui({ card: false }));
    this.later(4200, () => {
      this.ui({ hint: "WASD to move · Mouse to look · E to interact" });
      this.later(8000, () => this.ui({ hint: null }));
    });
  }

  private async introBody(skipBlink = false) {
    const a = this.audio;
    this.setPhase("black");
    this.mode = "lying";
    this.open = 0;
    this.fade = 0;
    this.blur = 0.03;
    this.exposure = 1.9;
    this.world.cellLight.shadow.autoUpdate = true;
    a.setMuffle(420, 0.1);
    a.setHum(0, 0.1);
    a.heartbeat(true, 54, 0.6);
    a.hallLevel = 0.6;
    if (skipBlink) {
      this.open = 1;
      this.blur = 0;
      this.exposure = 1;
      this.setPhase("look");
    } else {
      await this.sleep(3.6);
      // ----- blink sequence: eyes try to open
      this.setPhase("blink");
      a.setMuffle(900, 3);
      await this.eyes(0.16, 1.5);
      await this.sleep(0.55);
      await this.eyes(0, 0.4);
      await this.sleep(0.9);
      void this.tween(5.5, (k) => (this.exposure = lerp(1.9, 1.0, k)));
      void this.tween(6.5, (k) => (this.blur = lerp(0.03, 0.0, k)));
      a.setMuffle(2500, 3);
      await this.eyes(0.55, 1.2);
      await this.sleep(0.35);
      await this.eyes(0, 0.26);
      await this.sleep(0.5);
      a.setMuffle(20000, 4);
      await this.eyes(1, 1.8);
      this.setPhase("look");
    }
    this.ui({ hint: "Look around — move your mouse" });
    this.later(6500, () => this.ui({ hint: null }));
    a.heartbeat(true, 66, 0.35);

    // ----- guard approaches so that he reaches the door ~10s after eyes open
    const g = this.guard;
    g.setPosition(-12, 0, 1.15, Math.PI / 2);
    g.root.visible = true;
    const approach = [
      { x: -0.2, z: 1.15 },
      { x: -0.18, z: 0.5 },
    ];
    const speed = 1.35;
    const len = 11.8 + 0.65;
    const startDelay = Math.max(0.2, 9.4 - len / speed);
    await this.sleep(startDelay);
    this.setPhase("look");
    await this.waitWalk(g.walk(approach, speed));
    this.setPhase("guard");
    // unlock
    g.faceToward(0.1, 0.0);
    a.keys(this.world.lockPos, 1.1);
    a.lockUnlock(this.world.lockPos);
    await this.sleep(0.75);
    // open door
    a.doorOpen(this.world.doorPos, 1.6);
    void this.tween(1.6, (k) => this.world.setDoor(1.75 * k), easeInOut);
    await this.sleep(1.0);
    // walk into the cell
    const enter = g.walk(
      [
        { x: 0.3, z: 0.25 },
        { x: 0.5, z: -0.6 },
        { x: 0.2, z: -1.7 },
        { x: -0.1, z: -2.6 },
        { x: -0.4, z: -3.1 },
      ],
      1.2
    );
    this.later(2200, () => void this.flickerOn());
    await this.waitWalk(enter);
    this.enableGuardShadow(true);
    g.faceToward(this.headLying.x, this.headLying.z);
    g.lookTarget = this.headLying.clone();
    await this.sleep(0.8);

    // ----- dialogue
    this.setPhase("dialogue");
    this.startPull(true);
    const lines: { t: string; pause: number }[] = [
      { t: "Hey. Hey, you. Wake up.", pause: 0.9 },
      { t: "Do you even remember what you did last night?", pause: 1.7 },
      { t: "You killed someone.", pause: 1.1 },
      { t: "The cops arrested you, and the judge has already made his decision.", pause: 1.0 },
      { t: "You're going to spend the next one year in jail.", pause: 1.4 },
      { t: "Breakfast is in an hour. Don't cause any trouble.", pause: 0.6 },
    ];
    for (const l of lines) {
      this.ui({ subtitle: { who: "GUARD", text: l.t } });
      a.stopSpeech();
      a.speak(l.t);
      g.talking = true;
      await this.sleep(Math.max(1.8, l.t.length / 12.2 + 0.5));
      g.talking = false;
      this.ui({ subtitle: null });
      await this.sleep(l.pause);
    }
    this.startPull(false);
    g.lookTarget = null;

    // ----- guard leaves, door closes
    this.setPhase("leave");
    const out = g.walk(
      [
        { x: 0.0, z: -2.3 },
        { x: 0.3, z: -1.5 },
        { x: 0.55, z: -0.6 },
        { x: 0.35, z: 0.45 },
        { x: -0.3, z: 1.2 },
      ],
      1.25
    );
    await this.waitWalk(out);
    // pull the door shut behind him
    a.doorOpen(this.world.doorPos, 1.0);
    await this.tween(1.0, (k) => this.world.setDoor(1.75 * (1 - k * k)), linear);
    a.slam(this.world.doorPos);
    a.keys(this.world.lockPos, 1);
    g.walk([{ x: -9, z: 1.15 }], 1.3);
    await this.sleep(0.9);
    a.lockUnlock(this.world.lockPos);
    await this.sleep(1.1);

    // ----- cut to black, time card
    a.heartbeat(false);
    void this.tween(1.4, (k) => this.fade = k, linear);
    a.setMaster(0.25, 1.4);
    await this.sleep(1.8);
    this.setPhase("timecard");
    this.guard.root.visible = false;
    this.enableGuardShadow(false);
    this.enterPlay(true);
    a.drone(7.5, 0.09);
    await this.sleep(1.2);
    this.ui({ title: "1 hour later...", titleOn: false });
    await this.sleep(0.1);
    this.ui({ titleOn: true });
    await this.sleep(4.8);
    this.ui({ titleOn: false });
    await this.sleep(2.0);
    this.ui({ title: null });

    // ----- playable
    a.setMaster(0.9, 2.5);
    this.setPhase("play");
    this.ui({ card: true });
    this.open = 0.8;
    void this.eyes(1, 1.6);
    await this.tween(3.0, (k) => (this.fade = 1 - k), easeInOut);
    this.later(4500, () => this.ui({ card: false }));
    this.later(5200, () => {
      this.ui({ hint: "WASD to move · Mouse to look · E to interact" });
      this.later(9000, () => this.ui({ hint: null }));
    });
  }

  private startPull(on: boolean) {
    const target = this.tmpV.set(-0.4, 1.66, -3.1).sub(this.headLying).normalize();
    this.pullPhi = Math.asin(THREE.MathUtils.clamp(target.x, -1, 1));
    this.pullTheta = Math.atan2(target.z, target.y);
    this.pull = on ? 1 : 0;
  }

  private enableGuardShadow(on: boolean) {
    if (this.guardCast === on) return;
    this.guardCast = on;
    this.guard.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = on;
    });
    this.world.cellLight.shadow.needsUpdate = true;
  }

  private async flickerOn() {
    try {
      const seq = [0.8, 0.05, 0.9, 0.1, 0.6, 1, 0.3, 1];
      this.audio.click(this.world.doorPos);
      for (const v of seq) {
        this.world.setCellLight(v);
        await this.sleep(0.05 + Math.random() * 0.09);
      }
      this.world.setCellLight(1);
      this.audio.setHum(1, 1.5);
    } catch (e) {
      if (!(e instanceof SkipSignal)) throw e;
      this.world.setCellLight(1);
    }
  }

  private enterPlay(inBlack = false) {
    this.mode = "standing";
    this.yaw = Math.PI;
    this.pitch = -0.04;
    this.pos.set(0.0, 0, -2.75);
    this.world.setDoor(0);
    this.world.setCellLight(1);
    this.guard.root.visible = false;
    this.enableGuardShadow(false);
    this.world.cellLight.shadow.autoUpdate = false;
    this.world.cellLight.shadow.needsUpdate = true;
    this.audio.setHum(1, 0.5);
    this.audio.setMuffle(20000, 0.3);
    this.audio.heartbeat(false);
    this.audio.hallLevel = 1;
    this.blur = 0;
    this.exposure = 1;
    if (!inBlack) {
      this.open = 1;
      this.fade = 0;
      this.setPhase("play");
      this.ui({ hint: "WASD to move · Mouse to look · E to interact" });
    }
    this.camera.position.set(this.pos.x, 1.68, this.pos.z);
  }

  /* ================================================================ */
  /*  Frame                                                            */
  /* ================================================================ */
  private frame() {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(this.dtMax, (now - this.last) / 1000);
    this.last = now;
    this.time += dt;
    this.update(dt);
    this.post.render(dt, this.time);
    if (this.adaptive && this.began) {
      this.fpsT += (now - (this.last - dt * 1000)) / 1000 * 0 + dt;
      this.fpsN++;
      if (this.fpsT > 2.5) {
        const fps = this.fpsN / this.fpsT;
        this.fpsT = 0;
        this.fpsN = 0;
        if (fps < 32 && this.pr > 0.95) {
          this.pr = Math.max(0.9, this.pr - 0.2);
          this.renderer.setPixelRatio(this.pr);
          this.resize();
        }
      }
    }
    if (this.firstFrame) {
      this.firstFrame = false;
      // Static hall shadow maps have now been generated; nothing else casts into them.
    }
  }

  private update(dt: number) {
    // tweens
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i];
      tw.t += dt;
      const k = Math.min(1, tw.t / tw.dur);
      tw.fn(tw.ease(k));
      if (k >= 1) {
        this.tweens.splice(i, 1);
        tw.done();
      }
    }

    // keyboard look fallback
    const ls = 1.7 * dt;
    if (this.keys.has("ArrowLeft")) this.applyLook(-ls, 0);
    if (this.keys.has("ArrowRight")) this.applyLook(ls, 0);
    if (this.keys.has("ArrowUp")) this.applyLook(0, -ls);
    if (this.keys.has("ArrowDown")) this.applyLook(0, ls);

    // soft look-at during cutscene
    if (this.pull > 0) {
      const k = Math.min(1, dt * 1.6);
      this.theta += (this.pullTheta - this.theta) * k;
      this.phi += (this.pullPhi - this.phi) * k;
    }

    // world & people
    this.world.update(dt, this.time);
    for (const p of this.crowd.all) p.update(dt, this.time);
    this.guard.update(dt, this.time);
    for (const w of this.crowd.watchers) {
      const d = w.root.position.distanceTo(this.camera.position);
      if (d < 8 && this.mode === "standing") {
        w.lookTarget = this.camera.position;
      } else w.lookTarget = null;
    }
    this.farFlag += dt;

    // player
    if (this.mode === "standing" && (this.phase === "play" || this.phase === "timecard")) this.movePlayer(dt);
    this.updateCamera(dt);
    this.updateInteraction(dt);

    // a passing guard warns you away from the bars
    if (this.phase === "play") {
      this.doorCool -= dt;
      if (this.pos.z > -1.0) this.nearDoor += dt;
      else this.nearDoor = Math.max(0, this.nearDoor - dt * 2);
      if (this.nearDoor > 3.2 && this.doorCool <= 0) {
        this.doorCool = 45;
        this.nearDoor = 0;
        const lines = ["Back away from the bars, inmate. You're not going anywhere yet.", "Hey! Away from the door. Stay inside your cell."];
        const t = lines[Math.floor(Math.random() * lines.length)];
        this.ui({ subtitle: { who: "GUARD (OUTSIDE)", text: t } });
        this.audio.stopSpeech();
        this.audio.speak(t);
        this.subTimer = 4.8;
      }
      if (this.subTimer > 0) {
        this.subTimer -= dt;
        if (this.subTimer <= 0) this.ui({ subtitle: null });
      }
    }

    // notice timeout
    if (this.noticeTimer > 0) {
      this.noticeTimer -= dt;
      if (this.noticeTimer <= 0) this.ui({ notice: null });
    }

    // audio listener
    if (this.audio.ready) {
      this.camera.getWorldDirection(this.tmpF);
      this.tmpU.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
      this.audio.setListener(this.camera.position, this.tmpF, this.tmpU);
    }

    // post uniforms
    const u = this.post.u;
    u.uOpen.value = this.open;
    u.uFade.value = this.fade;
    u.uBlur.value = this.blur;
    u.uExposure.value = this.exposure;
    let beat = 0;
    if (this.audio.ready && this.phase !== "play") {
      const ph = (((this.audio.ctx.currentTime - this.audio.lastBeat) % 1) + 1) % 1;
      beat = Math.exp(-ph * 9) + (ph > 0.28 ? Math.exp(-(ph - 0.3) * 10) * 0.55 : 0);
    }
    u.uBeat.value = beat * (this.phase === "play" ? 0 : 0.7);
    u.uVignette.value = this.phase === "play" ? 0.5 : 0.62;
    u.uLidLight.value = this.world.cellLightLevel * 0.5 + 0.25;
  }

  private movePlayer(dt: number) {
    const k = this.keys;
    const f = (k.has("KeyW") || k.has("KeyZ") ? 1 : 0) - (k.has("KeyS") ? 1 : 0);
    const s = (k.has("KeyD") ? 1 : 0) - (k.has("KeyA") || k.has("KeyQ") ? 1 : 0);
    const run = k.has("ShiftLeft") || k.has("ShiftRight");
    const speed = run ? 2.7 : 1.55;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    let wx = fx * f + rx * s;
    let wz = fz * f + rz * s;
    const len = Math.hypot(wx, wz);
    if (len > 0) {
      wx /= len;
      wz /= len;
    }
    this.vel.x = lerp(this.vel.x, wx * speed, Math.min(1, dt * 9));
    this.vel.y = lerp(this.vel.y, wz * speed, Math.min(1, dt * 9));
    const before = this.pos.clone();
    this.pos.x += this.vel.x * dt;
    this.resolve();
    this.pos.z += this.vel.y * dt;
    this.resolve();
    const moved = this.pos.distanceTo(before);
    this.bob += moved * (run ? 5.2 : 6.4);
    this.stepAcc += moved;
    if (this.stepAcc > (run ? 0.95 : 0.74)) {
      this.stepAcc = 0;
      this.audio.footstep(null, run ? 1.0 : 0.7, false);
    }
  }

  private resolve() {
    const r = 0.3;
    for (let pass = 0; pass < 2; pass++) {
      for (const c of this.world.colliders as AABB[]) {
        const nx = Math.max(c.minX, Math.min(this.pos.x, c.maxX));
        const nz = Math.max(c.minZ, Math.min(this.pos.z, c.maxZ));
        const dx = this.pos.x - nx;
        const dz = this.pos.z - nz;
        const d2 = dx * dx + dz * dz;
        if (d2 < r * r) {
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            this.pos.x = nx + (dx / d) * r;
            this.pos.z = nz + (dz / d) * r;
          } else {
            // inside box: push out along the shallowest axis
            const l = this.pos.x - c.minX;
            const rr = c.maxX - this.pos.x;
            const t = this.pos.z - c.minZ;
            const b = c.maxZ - this.pos.z;
            const m = Math.min(l, rr, t, b);
            if (m === l) this.pos.x = c.minX - r;
            else if (m === rr) this.pos.x = c.maxX + r;
            else if (m === t) this.pos.z = c.minZ - r;
            else this.pos.z = c.maxZ + r;
          }
        }
      }
    }
  }

  private updateCamera(dt: number) {
    const cam = this.camera;
    if (this.mode === "lying") {
      const th = this.theta;
      const ph = this.phi;
      const d = this.tmpF.set(Math.sin(ph), Math.cos(th) * Math.cos(ph), Math.sin(th) * Math.cos(ph)).normalize();
      const u0 = this.tmpU.set(0, Math.sin(th), -Math.cos(th));
      const k = 0.78 * (1 - Math.abs(d.y));
      if (k > 0.001 && Math.abs(d.y) < 0.995) {
        const proj = this.tmpV.set(0, 1, 0).addScaledVector(d, -d.y).normalize();
        u0.multiplyScalar(1 - k).addScaledVector(proj, k).normalize();
      }
      const breathe = Math.sin(this.time * 1.5) * 0.004;
      cam.position.set(this.headLying.x, this.headLying.y + breathe, this.headLying.z);
      cam.up.copy(u0);
      cam.lookAt(cam.position.x + d.x, cam.position.y + d.y, cam.position.z + d.z);
    } else {
      const bobY = Math.sin(this.bob) * 0.022;
      const bobX = Math.cos(this.bob * 0.5) * 0.012;
      cam.up.set(0, 1, 0);
      cam.position.set(this.pos.x, 1.68 + bobY + Math.sin(this.time * 1.2) * 0.002, this.pos.z);
      cam.rotation.set(this.pitch, this.yaw, bobX * 0.15, "YXZ");
    }
    void dt;
  }

  private updateInteraction(_dt: number) {
    if (this.phase !== "play") {
      if (this.promptCur) {
        this.promptCur = null;
        this.ui({ prompt: null });
      }
      return;
    }
    const cam = this.camera;
    cam.getWorldDirection(this.tmpF);
    let best: Interactable | null = null;
    let bestScore = -1;
    for (const it of this.world.interactables) {
      const to = this.tmpV.copy(it.pos).sub(cam.position);
      const dist = to.length();
      if (dist > it.radius) continue;
      to.divideScalar(dist || 1);
      const dot = to.dot(this.tmpF);
      if (dot < (it.minDot ?? 0.55)) continue;
      const score = dot * 2 - dist / it.radius;
      if (score > bestScore) {
        bestScore = score;
        best = it;
      }
    }
    if (best !== this.promptCur) {
      this.promptCur = best;
      this.ui({ prompt: best ? best.label : null });
    }
  }
}
