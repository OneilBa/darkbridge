import * as THREE from "three";

type Dest = AudioNode;

export class AudioEngine {
  ctx!: AudioContext;
  master!: GainNode;
  bus!: GainNode; // dry bus (post muffle)
  muffle!: BiquadFilterNode;
  reverb!: ConvolverNode;
  revSend!: GainNode;
  ready = false;
  private white!: AudioBuffer;
  private pink!: AudioBuffer;
  private brown!: AudioBuffer;
  private heartOn = false;
  private heartNext = 0;
  private heartPeriod = 1.05;
  private heartGain = 0.5;
  private eventTimer = 0;
  private humGain!: GainNode;
  private waterGain: GainNode | null = null;
  private waterSrc: AudioBufferSourceNode | null = null;
  private lastStepTime = 0;
  hallLevel = 1;
  voice: SpeechSynthesisVoice | null = null;

  init() {
    if (this.ready) return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC();
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = "lowpass";
    this.muffle.frequency.value = 20000;
    this.bus = ctx.createGain();
    this.bus.connect(this.muffle);
    this.muffle.connect(this.master);
    this.master.connect(comp);
    comp.connect(ctx.destination);

    // reverb
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.makeImpulse(2.6, 2.4);
    this.revSend = ctx.createGain();
    this.revSend.gain.value = 0.5;
    this.revSend.connect(this.reverb);
    const rvOut = ctx.createGain();
    rvOut.gain.value = 0.7;
    this.reverb.connect(rvOut);
    rvOut.connect(this.bus);

    this.white = this.noise("white");
    this.pink = this.noise("pink");
    this.brown = this.noise("brown");
    this.ready = true;
    this.startAmbience();
    window.setInterval(() => this.tick(), 50);
    this.pickVoice();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = () => this.pickVoice();
    }
  }

  resume() {
    if (this.ctx && this.ctx.state === "suspended") void this.ctx.resume();
  }

  /* ----------------------------- buffers ---------------------------- */
  private noise(type: "white" | "pink" | "brown") {
    const len = this.ctx.sampleRate * 4;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (type === "white") d[i] = w;
      else if (type === "pink") {
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      } else {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      }
    }
    return buf;
  }

  private makeImpulse(seconds: number, decay: number) {
    const rate = this.ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const n = Math.random() * 2 - 1;
        lp += (n - lp) * (0.25 + 0.6 * (1 - t)); // darker tail
        d[i] = lp * Math.pow(1 - t, decay) * (i < 400 ? i / 400 : 1);
      }
    }
    return buf;
  }

  private loopSrc(buf: AudioBuffer, rate = 1) {
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.playbackRate.value = rate;
    s.loopStart = 0;
    s.start(0, Math.random() * 3);
    return s;
  }

  /* ---------------------------- ambience ---------------------------- */
  private startAmbience() {
    const ctx = this.ctx;
    // room rumble
    const rum = this.loopSrc(this.brown);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 160;
    const g1 = ctx.createGain();
    g1.gain.value = 0.55;
    rum.connect(lp).connect(g1).connect(this.bus);
    // ventilation hiss
    const vent = this.loopSrc(this.pink, 0.9);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1100;
    bp.Q.value = 0.35;
    const g2 = ctx.createGain();
    g2.gain.value = 0.02;
    vent.connect(bp).connect(g2).connect(this.bus);
    // hall wash (distant crowd / space)
    const hall = this.loopSrc(this.pink, 0.7);
    const bp2 = ctx.createBiquadFilter();
    bp2.type = "bandpass";
    bp2.frequency.value = 520;
    bp2.Q.value = 0.6;
    const g3 = ctx.createGain();
    g3.gain.value = 0.07;
    hall.connect(bp2).connect(g3);
    g3.connect(this.bus);
    g3.connect(this.revSend);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const lg = ctx.createGain();
    lg.gain.value = 0.025;
    lfo.connect(lg).connect(g3.gain);
    lfo.start();
    // fluorescent hum
    this.humGain = ctx.createGain();
    this.humGain.gain.value = 0.0;
    for (const f of [100, 200, 300]) {
      const o = ctx.createOscillator();
      o.type = f === 100 ? "sawtooth" : "sine";
      o.frequency.value = f + 0.2;
      const og = ctx.createGain();
      og.gain.value = f === 100 ? 0.3 : 0.12;
      o.connect(og).connect(this.humGain);
      o.start();
    }
    const humLp = ctx.createBiquadFilter();
    humLp.type = "lowpass";
    humLp.frequency.value = 700;
    this.humGain.connect(humLp).connect(this.bus);
  }

  setHum(v: number, ramp = 1) {
    if (!this.ready) return;
    this.humGain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.humGain.gain.linearRampToValueAtTime(v * 0.022, this.ctx.currentTime + ramp);
  }

  setMuffle(freq: number, ramp = 1) {
    if (!this.ready) return;
    this.muffle.frequency.cancelScheduledValues(this.ctx.currentTime);
    this.muffle.frequency.setTargetAtTime(freq, this.ctx.currentTime, ramp / 3);
  }

  setMaster(v: number, ramp = 0.5) {
    if (!this.ready) return;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.linearRampToValueAtTime(v, this.ctx.currentTime + ramp);
  }

  /* ----------------------------- spatial ---------------------------- */
  setListener(pos: THREE.Vector3, fwd: THREE.Vector3, up: THREE.Vector3) {
    if (!this.ready) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(pos.x, t);
      l.positionY.setValueAtTime(pos.y, t);
      l.positionZ.setValueAtTime(pos.z, t);
      l.forwardX.setValueAtTime(fwd.x, t);
      l.forwardY.setValueAtTime(fwd.y, t);
      l.forwardZ.setValueAtTime(fwd.z, t);
      l.upX.setValueAtTime(up.x, t);
      l.upY.setValueAtTime(up.y, t);
      l.upZ.setValueAtTime(up.z, t);
    }
  }

  private panner(x: number, y: number, z: number, ref = 2, roll = 1.1): PannerNode {
    const p = this.ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = ref;
    p.rolloffFactor = roll;
    p.maxDistance = 200;
    if (p.positionX) {
      p.positionX.value = x;
      p.positionY.value = y;
      p.positionZ.value = z;
    }
    p.connect(this.bus);
    return p;
  }

  private spatialDest(pos: THREE.Vector3 | null, reverb = 0.25, ref = 2): Dest {
    if (!pos) {
      const g = this.ctx.createGain();
      g.connect(this.bus);
      if (reverb > 0) {
        const s = this.ctx.createGain();
        s.gain.value = reverb;
        g.connect(s).connect(this.revSend);
      }
      return g;
    }
    const p = this.panner(pos.x, pos.y, pos.z, ref);
    if (reverb > 0) {
      const s = this.ctx.createGain();
      s.gain.value = reverb;
      p.connect(s).connect(this.revSend);
    }
    return p;
  }

  /* ------------------------------ sounds ---------------------------- */
  private burst(dest: Dest, t: number, o: { dur: number; f: number; q?: number; type?: BiquadFilterType; gain: number; attack?: number; buf?: AudioBuffer; sweep?: number }) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource();
    s.buffer = o.buf ?? this.white;
    const f = ctx.createBiquadFilter();
    f.type = o.type ?? "bandpass";
    f.frequency.setValueAtTime(o.f, t);
    if (o.sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.sweep), t + o.dur);
    f.Q.value = o.q ?? 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.gain, t + (o.attack ?? 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    s.connect(f).connect(g).connect(dest);
    s.start(t, Math.random() * 2, o.dur + 0.05);
  }

  private tone(dest: Dest, t: number, f0: number, f1: number, dur: number, gain: number, type: OscillatorType = "sine") {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  footstep(pos: THREE.Vector3 | null, hard = 1, boots = false) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    if (t - this.lastStepTime < 0.012) return;
    this.lastStepTime = t;
    const d = this.spatialDest(pos, 0.45, 2.5);
    const v = (0.16 + Math.random() * 0.05) * hard;
    this.burst(d, t, { dur: 0.09, f: boots ? 1400 : 900, q: 0.7, type: "lowpass", gain: v, buf: this.pink });
    this.burst(d, t, { dur: 0.03, f: boots ? 3200 : 2200, q: 1.2, type: "bandpass", gain: v * 0.5 });
    this.tone(d, t, 95, 45, 0.12, v * 1.6);
  }

  keys(pos: THREE.Vector3 | null, loud = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.35, 2);
    const n = 5 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const tt = t + Math.random() * 0.22;
      const f = 2400 + Math.random() * 3600;
      this.tone(d, tt, f, f * 0.96, 0.1 + Math.random() * 0.12, 0.028 * loud, "triangle");
      this.tone(d, tt, f * 1.51, f * 1.5, 0.07, 0.012 * loud, "sine");
      this.burst(d, tt, { dur: 0.03, f: 6000, q: 2, gain: 0.03 * loud });
    }
  }

  lockUnlock(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.5, 2);
    // key in lock + bolt
    this.burst(d, t, { dur: 0.05, f: 4200, q: 3, gain: 0.25 });
    this.burst(d, t + 0.16, { dur: 0.05, f: 3000, q: 3, gain: 0.2 });
    this.tone(d, t + 0.34, 180, 70, 0.22, 0.6);
    this.burst(d, t + 0.34, { dur: 0.12, f: 1800, q: 1.4, gain: 0.5 });
    this.tone(d, t + 0.36, 900, 600, 0.2, 0.08, "square");
  }

  doorOpen(pos: THREE.Vector3 | null, dur = 1.5) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.55, 2);
    // hinge squeal
    const o = this.ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(520, t);
    o.frequency.linearRampToValueAtTime(760, t + dur * 0.6);
    o.frequency.linearRampToValueAtTime(610, t + dur);
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1500;
    bp.Q.value = 7;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.07, t + dur * 0.3);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(bp).connect(g).connect(d);
    o.start(t);
    o.stop(t + dur + 0.1);
    this.burst(d, t, { dur: dur, f: 300, q: 0.5, gain: 0.12, type: "lowpass", buf: this.brown });
    // end clang
    this.clang(pos, 0.55, t + dur);
  }

  clang(pos: THREE.Vector3 | null, vol = 1, at?: number) {
    if (!this.ready) return;
    const t = at ?? this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.7, 3);
    this.burst(d, t, { dur: 0.35, f: 2600, q: 0.6, type: "lowpass", gain: 0.9 * vol });
    this.tone(d, t, 85, 60, 0.5, 0.9 * vol);
    const partials = [140, 263, 391, 587, 812, 1143];
    partials.forEach((f, i) => this.tone(d, t, f * (1 + Math.random() * 0.02), f * 0.99, 1.4 - i * 0.12, (0.26 / (i + 1)) * vol, "sine"));
    this.burst(d, t, { dur: 0.08, f: 5200, q: 1, gain: 0.5 * vol });
  }

  slam(pos: THREE.Vector3 | null) {
    this.clang(pos, 1.3);
    if (!this.ready) return;
    const t = this.ctx.currentTime + 0.12;
    this.clang(pos, 0.5, t);
  }

  /* ------------------------- digging / demolition ----------------------- */
  /** knuckles and shards tearing at concrete */
  dig(pos: THREE.Vector3 | null, hard = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.5, 2.2);
    const v = (0.085 + Math.random() * 0.05) * hard;
    this.burst(d, t, { dur: 0.13 + Math.random() * 0.06, f: 2200 + Math.random() * 1400, q: 0.7, type: "bandpass", gain: v });
    this.burst(d, t, { dur: 0.1, f: 520 + Math.random() * 240, q: 0.5, type: "lowpass", gain: v * 1.5, buf: this.pink });
    this.tone(d, t, 128, 58, 0.1, v * 1.1);
  }

  /** grit and crumbs dribbling out of the hole between swings */
  grinde(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.4, 1.8);
    this.burst(d, t, { dur: 0.09 + Math.random() * 0.1, f: 3400 + Math.random() * 1500, q: 1.1, type: "bandpass", gain: 0.028 });
  }

  /** a piece of wall lands on the deck — pitch follows the size */
  debris(pos: THREE.Vector3 | null, size = 1, tile = false) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.35, 1.6);
    const k = Math.min(1.6, Math.max(0.3, size / 0.09));
    const v = 0.03 + 0.05 * k;
    this.burst(d, t, { dur: 0.05 + 0.05 * k, f: 2400 / k + 500, q: 1.4, type: "bandpass", gain: v });
    this.burst(d, t, { dur: 0.09 + 0.1 * k, f: 340 / k + 90, q: 0.8, type: "lowpass", gain: v * 1.6, buf: this.brown });
    if (tile) this.tone(d, t, 2600 + Math.random() * 900, 1900, 0.07, v * 0.5, "triangle");
  }

  /** the wall lets go all at once */
  crumble(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.9, 3);
    this.burst(d, t, { dur: 1.5, f: 900, q: 0.5, type: "lowpass", gain: 0.16, buf: this.brown, sweep: 160 });
    this.burst(d, t + 0.1, { dur: 0.9, f: 220, q: 0.6, type: "lowpass", gain: 0.13, buf: this.pink });
    this.tone(d, t, 70, 34, 1.1, 0.16);
    for (let i = 0; i < 7; i++) this.debris(pos, 0.12, i % 3 === 0);
  }

  /** the wall at the end of the hall lets go all at once */
  explosion(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const d = this.spatialDest(pos, 1.2, 14);
    // the crack of it
    this.burst(d, t, { dur: 0.14, f: 7000, q: 0.4, type: "highpass", gain: 0.42 });
    this.burst(d, t, { dur: 0.5, f: 3200, q: 0.7, type: "bandpass", gain: 0.24, sweep: 900 });
    // the body: brown noise falling away
    this.burst(d, t, { dur: 2.1, f: 1700, q: 0.35, type: "lowpass", gain: 0.5, buf: this.brown, sweep: 70 });
    this.burst(d, t + 0.03, { dur: 1.1, f: 480, q: 0.6, type: "lowpass", gain: 0.4, buf: this.pink, sweep: 55 });
    // sub
    this.tone(d, t, 96, 23, 2.4, 0.4);
    this.tone(d, t + 0.05, 54, 18, 3.2, 0.32);
    this.tone(d, t + 0.02, 210, 40, 0.7, 0.16, "sawtooth");
    // masonry raining down, then the long tail of it
    for (let i = 0; i < 16; i++) this.debris(pos, 0.12 + Math.random() * 0.6, i % 2 === 0);
    this.burst(d, t + 0.6, { dur: 3.4, f: 520, q: 0.4, type: "lowpass", gain: 0.14, buf: this.brown, sweep: 90 });

    // tinnitus: a thin tone left hanging in his ears
    const e = ctx.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.linearRampToValueAtTime(0.045, t + 0.35);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 13);
    e.connect(this.bus);
    for (const f of [3100, 4700, 6900]) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = f * (0.995 + Math.random() * 0.01);
      const g = ctx.createGain();
      g.gain.value = f > 6000 ? 0.25 : 0.5;
      o.connect(g).connect(e);
      o.start(t);
      o.stop(t + 13.2);
    }
  }

  /** hand struck the wall: a dull thud with grit on top */
  thud(pos: THREE.Vector3 | null, hard = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.3, 1.6);
    const v = 0.1 * hard;
    this.tone(d, t, 96, 42, 0.14, v);
    this.burst(d, t, { dur: 0.08, f: 600, q: 0.6, type: "lowpass", gain: v * 1.2, buf: this.pink });
    this.burst(d, t, { dur: 0.16, f: 3000, q: 0.9, type: "bandpass", gain: v * 0.5 });
  }

  /** a steel bathroom door pulled shut */
  doorShut(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    this.clang(pos, 0.7);
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.5, 2.5);
    this.tone(d, t, 150, 70, 0.16, 0.1);
    this.burst(d, t, { dur: 0.2, f: 1800, q: 1.1, type: "bandpass", gain: 0.055 });
  }

  /* ------------------------------ dread -------------------------------- */
  /** red-out sting when the guards clock him */
  sting() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(null, 0.9, 2);
    // tight cluster of detuned tones, like a chord sliding up
    for (const [f, g] of [[58, 0.16], [87, 0.1], [116, 0.07], [174, 0.05]] as [number, number][]) {
      this.tone(d, t, f, f * 2.02, 2.6, g, "sawtooth");
    }
    this.burst(d, t, { dur: 2.4, f: 220, q: 0.4, type: "lowpass", gain: 0.14, buf: this.brown });
    this.burst(d, t, { dur: 0.5, f: 5200, q: 0.5, type: "highpass", gain: 0.05 });
  }

  /** boots arriving, one after another, close and getting closer */
  bootrush(n = 8, gap = 0.16) {
    if (!this.ready) return;
    for (let i = 0; i < n; i++) {
      const t = this.ctx.currentTime + i * gap;
      const d = this.spatialDest(null, 0.35, 2);
      this.burst(d, t, { dur: 0.11, f: 1500, q: 0.7, type: "lowpass", gain: 0.1 + i * 0.012, buf: this.pink });
      this.tone(d, t, 88, 44, 0.13, 0.13 + i * 0.014);
    }
  }

  /** the jumpscare */
  scream() {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const d = this.spatialDest(null, 0.5, 2);
    // white blast
    this.burst(d, t, { dur: 0.09, f: 6000, q: 0.4, type: "highpass", gain: 0.34 });
    this.burst(d, t, { dur: 0.7, f: 1400, q: 0.7, type: "lowpass", gain: 0.3, buf: this.brown });
    // distorted human roar: two saws with hard vibrato through a screamy band
    for (const [f0, f1, g] of [[210, 92, 0.2], [318, 140, 0.14], [470, 210, 0.08]] as [number, number, number][]) {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(f0 * (0.9 + Math.random() * 0.2), t);
      o.frequency.exponentialRampToValueAtTime(f1, t + 0.9);
      const lfo = ctx.createOscillator();
      lfo.type = "square";
      lfo.frequency.value = 22 + Math.random() * 10;
      const lg = ctx.createGain();
      lg.gain.value = f0 * 0.16;
      lfo.connect(lg).connect(o.frequency);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1100;
      bp.Q.value = 1.2;
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, t);
      gn.gain.linearRampToValueAtTime(g, t + 0.012);
      gn.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      o.connect(bp).connect(gn).connect(d);
      o.start(t);
      lfo.start(t);
      o.stop(t + 1.5);
      lfo.stop(t + 1.5);
    }
    this.tone(d, t, 60, 26, 1.6, 0.22);
  }

  murmur(pos: THREE.Vector3 | null, dur = 2.2, base = 110, gain = 0.05) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const d = this.spatialDest(pos, 0.6, 3);
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(base, t);
    const f1 = ctx.createBiquadFilter();
    const f2 = ctx.createBiquadFilter();
    f1.type = f2.type = "bandpass";
    f1.Q.value = 5;
    f2.Q.value = 8;
    const g = ctx.createGain();
    g.gain.value = 0;
    const vowels = [[700, 1200], [400, 2000], [300, 2300], [500, 900], [600, 1700], [450, 1100]];
    let tt = t;
    while (tt < t + dur) {
      const v = vowels[Math.floor(Math.random() * vowels.length)];
      f1.frequency.setTargetAtTime(v[0], tt, 0.03);
      f2.frequency.setTargetAtTime(v[1], tt, 0.03);
      o.frequency.setTargetAtTime(base * (0.85 + Math.random() * 0.35), tt, 0.05);
      const sylLen = 0.12 + Math.random() * 0.12;
      g.gain.setTargetAtTime(gain * (0.5 + Math.random() * 0.6), tt, 0.015);
      g.gain.setTargetAtTime(gain * 0.05, tt + sylLen * 0.7, 0.02);
      tt += sylLen + (Math.random() < 0.15 ? 0.25 : 0.02);
    }
    g.gain.setTargetAtTime(0, tt, 0.05);
    const mix = ctx.createGain();
    o.connect(f1).connect(mix);
    o.connect(f2).connect(mix);
    mix.connect(g).connect(d);
    o.start(t);
    o.stop(tt + 0.4);
  }

  shout(pos: THREE.Vector3 | null) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const d = this.spatialDest(pos, 0.9, 4);
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    const base = 120 + Math.random() * 40;
    o.frequency.setValueAtTime(base, t);
    o.frequency.linearRampToValueAtTime(base * 1.35, t + 0.25);
    o.frequency.linearRampToValueAtTime(base * 0.9, t + 0.8);
    const f1 = ctx.createBiquadFilter();
    f1.type = "bandpass";
    f1.frequency.value = 800;
    f1.Q.value = 4;
    const f2 = ctx.createBiquadFilter();
    f2.type = "bandpass";
    f2.frequency.value = 1300;
    f2.Q.value = 6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.1, t + 0.08);
    g.gain.linearRampToValueAtTime(0.0, t + 0.85);
    const mix = ctx.createGain();
    o.connect(f1).connect(mix);
    o.connect(f2).connect(mix);
    mix.connect(g).connect(d);
    o.start(t);
    o.stop(t + 1);
  }

  heartbeat(on: boolean, bpm = 58, gain = 0.5) {
    if (!this.ready) return;
    this.heartOn = on;
    this.heartPeriod = 60 / bpm;
    this.heartGain = gain;
    if (on) this.heartNext = this.ctx.currentTime + 0.1;
  }

  lastBeat = 0;

  private beat(t: number) {
    this.lastBeat = t;
    const d = this.ctx.createGain();
    d.gain.value = this.heartGain;
    d.connect(this.master);
    this.tone(d, t, 62, 38, 0.2, 0.9);
    this.tone(d, t + 0.3, 54, 34, 0.18, 0.55);
  }

  water(on: boolean) {
    if (!this.ready) return;
    const ctx = this.ctx;
    if (on && !this.waterSrc) {
      const s = this.loopSrc(this.white);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 3400;
      bp.Q.value = 0.45;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1200;
      const g = ctx.createGain();
      g.gain.value = 0;
      g.gain.linearRampToValueAtTime(0.1, ctx.currentTime + 0.25);
      s.connect(bp).connect(hp).connect(g);
      g.connect(this.bus);
      const rv = ctx.createGain();
      rv.gain.value = 0.15;
      g.connect(rv).connect(this.revSend);
      this.waterSrc = s;
      this.waterGain = g;
    } else if (!on && this.waterSrc && this.waterGain) {
      const s = this.waterSrc;
      this.waterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.waterGain.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
      window.setTimeout(() => s.stop(), 500);
      this.waterSrc = null;
      this.waterGain = null;
    }
  }

  flush() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(null, 0.35);
    this.burst(d, t, { dur: 4.2, f: 500, sweep: 1500, q: 0.7, gain: 0.35, attack: 0.3, buf: this.pink });
    this.burst(d, t + 0.3, { dur: 3.4, f: 2600, q: 0.5, gain: 0.08, attack: 0.5 });
    this.tone(d, t + 3.6, 280, 120, 0.5, 0.05);
  }

  click(pos: THREE.Vector3 | null = null) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(pos, 0.1);
    this.burst(d, t, { dur: 0.03, f: 2800, q: 2, gain: 0.3 });
    this.tone(d, t, 1200, 600, 0.04, 0.1, "square");
  }

  rattle() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const d = this.spatialDest(null, 0.5);
    for (let i = 0; i < 4; i++) {
      this.burst(d, t + i * 0.07, { dur: 0.12, f: 1200 + Math.random() * 900, q: 1.5, gain: 0.35 });
      this.tone(d, t + i * 0.07, 220 + Math.random() * 60, 120, 0.2, 0.25);
    }
  }

  drone(dur: number, gain = 0.07) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + dur * 0.4);
    g.gain.linearRampToValueAtTime(0, t + dur);
    g.connect(this.master);
    const rv = ctx.createGain();
    rv.gain.value = 0.5;
    g.connect(rv).connect(this.revSend);
    for (const f of [55, 82.4, 110.3, 164.9]) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = f < 100 ? 0.6 : 0.2;
      o.connect(og).connect(g);
      o.start(t);
      o.stop(t + dur + 0.1);
    }
  }

  /* ------------------------------ events ---------------------------- */
  private tick() {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    if (this.heartOn) {
      while (this.heartNext < now + 0.15) {
        this.beat(Math.max(now, this.heartNext));
        this.heartNext += this.heartPeriod;
      }
    }
    this.eventTimer -= 0.05;
    if (this.eventTimer <= 0 && this.hallLevel > 0) {
      this.eventTimer = 3 + Math.random() * 7;
      const r = Math.random();
      const rx = (Math.random() - 0.5) * 36;
      const rz = 4 + Math.random() * 12;
      const p = new THREE.Vector3(rx, 1.6, rz);
      const lvl = this.hallLevel;
      if (r < 0.4) this.murmur(p, 1.5 + Math.random() * 2.5, 95 + Math.random() * 40, 0.05 * lvl);
      else if (r < 0.55) this.shout(new THREE.Vector3(rx, 3, 17));
      else if (r < 0.7) this.clang(new THREE.Vector3(rx, 2, 18), 0.22 * lvl);
      else if (r < 0.82) this.keys(new THREE.Vector3(rx, 1, rz), 0.5 * lvl);
      else if (r < 0.9) this.footstep(new THREE.Vector3(rx, 0, rz), 0.5 * lvl);
      else this.murmur(p, 3, 130, 0.045 * lvl);
    }
  }

  /* ------------------------------- voice ---------------------------- */
  private pickVoice() {
    if (!("speechSynthesis" in window)) return;
    const vs = window.speechSynthesis.getVoices();
    if (!vs.length) return;
    const en = vs.filter((v) => v.lang.toLowerCase().startsWith("en"));
    const prefer = ["Daniel", "Google UK English Male", "Microsoft Mark", "Microsoft David", "Alex", "Fred", "Microsoft Guy", "Male", "David", "Mark", "George"];
    for (const p of prefer) {
      const v = en.find((x) => x.name.includes(p));
      if (v) {
        this.voice = v;
        return;
      }
    }
    this.voice = en[0] ?? null;
  }

  speak(text: string) {
    if (!("speechSynthesis" in window)) return;
    window.setTimeout(() => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        if (this.voice) u.voice = this.voice;
        u.lang = this.voice?.lang ?? "en-US";
        u.pitch = 0.45;
        u.rate = 0.86;
        u.volume = 1;
        window.speechSynthesis.speak(u);
      } catch {
        /* ignore */
      }
    }, 90);
  }

  stopSpeech() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }
}
