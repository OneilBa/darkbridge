import { useCallback, useEffect, useRef, useState } from "react";
import { Game, UIState } from "./game/Game";
import { preloadActors } from "./game/actor";

const initial: UIState = {
  loading: true,
  started: false,
  phase: "title",
  subtitle: null,
  title: null,
  titleOn: false,
  hint: null,
  prompt: null,
  notice: null,
  card: false,
  locked: false,
  objective: null,
  dig: null,
  alarm: 0,
  jump: 0,
  caught: false,
  ending: false,
  promptHold: false,
};

/* ------------------------------------------------------------------ */
/*  Cutscene skip prompt – hold SPACE, Red Dead style                  */
/* ------------------------------------------------------------------ */

function SkipPrompt({ active, onComplete }: { active: boolean; onComplete: () => void }) {
  const [progress, setProgress] = useState(0);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(false);
  const st = useRef({ holding: false, start: 0, value: 0, raf: 0, fired: false });

  useEffect(() => {
    if (!active) {
      st.current.holding = false;
      st.current.value = 0;
      st.current.fired = false;
      setProgress(0);
      setDone(false);
      setShown(false);
      return;
    }
    // appear a moment after the cutscene starts, so it never fights the opening beat
    const showTimer = window.setTimeout(() => setShown(true), 1500);
    const HOLD_MS = 1150;

    const onDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      if (st.current.fired) return;
      st.current.holding = true;
      st.current.start = performance.now() - st.current.value * HOLD_MS;
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      st.current.holding = false;
    };
    const onBlur = () => {
      st.current.holding = false;
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);

    const tick = () => {
      const s = st.current;
      if (s.holding && !s.fired) {
        const p = Math.min(1, (performance.now() - s.start) / HOLD_MS);
        s.value = p;
        setProgress(p);
        if (p >= 1) {
          s.fired = true;
          s.holding = false;
          setDone(true);
          onComplete();
        }
      } else if (!s.holding && s.value > 0 && !s.fired) {
        s.value = Math.max(0, s.value - 0.07);
        setProgress(s.value);
      }
      s.raf = requestAnimationFrame(tick);
    };
    st.current.raf = requestAnimationFrame(tick);

    return () => {
      window.clearTimeout(showTimer);
      cancelAnimationFrame(st.current.raf);
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [active, onComplete]);

  if (!active) return null;

  const R = 19;
  const C = 2 * Math.PI * R;
  const holding = progress > 0.01;
  const opacity = done ? 1 : shown ? (holding ? 1 : 0.62) : 0;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 flex justify-center transition-opacity duration-700"
      style={{ bottom: "calc(7vh + 2.2vh)", opacity }}
    >
      <div className="flex flex-col items-center gap-2">
        <div className="relative h-[52px] w-[52px]">
          {/* soft backdrop so the gauge reads on any frame */}
          <div
            className="absolute -inset-3 rounded-full"
            style={{ background: "radial-gradient(circle, rgba(0,0,0,0.55), rgba(0,0,0,0) 70%)" }}
          />
          <svg viewBox="0 0 44 44" className="absolute inset-0" style={{ transform: "rotate(-90deg)" }}>
            <circle cx="22" cy="22" r={R} fill="rgba(0,0,0,0.35)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.6" />
            <circle
              cx="22"
              cy="22"
              r={R}
              fill="none"
              stroke="#c8202a"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - progress)}
              style={{
                filter: "drop-shadow(0 0 4px rgba(200,32,42,0.85))",
                transition: "stroke-dashoffset 60ms linear",
                opacity: progress > 0.005 ? 1 : 0,
              }}
            />
            {/* tick mark so the ring reads as a gauge */}
            <circle cx="22" cy="3" r="1.1" fill="rgba(255,255,255,0.55)" />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <span
              className="text-[8px] font-semibold text-white/90"
              style={{ letterSpacing: "0.14em", textShadow: "0 1px 2px rgba(0,0,0,0.9)" }}
            >
              {done ? "OK" : "SPACE"}
            </span>
          </div>
        </div>
        <div
          className="text-[9px] uppercase text-white/80"
          style={{ letterSpacing: "0.42em", textShadow: "0 1px 3px rgba(0,0,0,0.95)" }}
        >
          {done ? "Skipped" : holding ? "Keep holding" : "Hold to skip"}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Duty list – top right, quiet and typographic                       */
/* ------------------------------------------------------------------ */

function Objectives({ obj }: { obj: UIState["objective"] }) {
  if (!obj) return null;
  return (
    <div className="pointer-events-none absolute right-6 top-6 w-[290px] text-right md:right-9 md:top-8">
      <div className="text-[9px] uppercase text-white/35" style={{ letterSpacing: "0.5em" }}>
        Duty
      </div>
      <div className="mt-1.5 text-[13px] tracking-[0.2em] text-white/85" style={{ fontFamily: "Georgia, serif" }}>
        {obj.title}
      </div>
      <div className="my-2 ml-auto h-px w-16 bg-white/25" />
      <div className="flex flex-col items-end gap-1.5">
        {obj.steps.map((st, i) => (
          <div key={i} className="flex items-center justify-end gap-2">
            <span
              className="text-[12px] tracking-[0.12em] transition-all duration-500"
              style={{
                color: st.done ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.82)",
                textDecoration: st.done ? "line-through" : "none",
                textShadow: "0 1px 4px rgba(0,0,0,0.95)",
              }}
            >
              {st.text}
            </span>
            <span
              className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-all duration-500"
              style={{
                borderColor: st.done ? "rgba(232,178,90,0.75)" : "rgba(255,255,255,0.3)",
                background: st.done ? "rgba(232,178,90,0.16)" : "transparent",
              }}
            >
              {st.done && (
                <svg viewBox="0 0 10 10" className="h-2 w-2">
                  <path d="M1 5.4 L3.8 8 L9 2" fill="none" stroke="#e8b25a" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Dig HUD – progress + the noise you are making                      */
/* ------------------------------------------------------------------ */

function DigHud({ dig }: { dig: NonNullable<UIState["dig"]> }) {
  const noisy = dig.noise > 0.8;
  const segs = 14;
  return (
    <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ bottom: "calc(7vh + 3.4vh)" }}>
      <div className="w-[320px]">
        <div className="mb-1.5 flex items-end justify-between">
          <span className="text-[9px] uppercase text-white/45" style={{ letterSpacing: "0.42em" }}>
            The wall
          </span>
          <span className="text-[10px] tabular-nums text-white/60">{Math.round(dig.p * 100)}%</span>
        </div>
        <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/12">
          <div
            className="h-full rounded-full"
            style={{
              width: `${dig.p * 100}%`,
              background: "linear-gradient(90deg, rgba(214,196,160,0.75), rgba(255,240,208,0.95))",
              transition: "width 140ms linear",
              boxShadow: "0 0 8px rgba(255,230,190,0.45)",
            }}
          />
        </div>
        <div className="mt-2.5 flex items-center gap-2">
          <span
            className="text-[8px] uppercase transition-colors"
            style={{ letterSpacing: "0.4em", color: noisy ? "rgba(230,80,70,0.95)" : "rgba(255,255,255,0.35)" }}
          >
            Noise
          </span>
          <div className="flex flex-1 gap-[2px]">
            {Array.from({ length: segs }).map((_, i) => {
              const on = dig.noise * segs > i;
              const hot = i > segs * 0.62;
              return (
                <div
                  key={i}
                  className="h-[3px] flex-1 rounded-[1px] transition-colors duration-150"
                  style={{
                    background: on
                      ? hot
                        ? "rgba(214,64,54,0.95)"
                        : "rgba(226,206,168,0.8)"
                      : "rgba(255,255,255,0.1)",
                    boxShadow: on && hot ? "0 0 6px rgba(214,64,54,0.6)" : "none",
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Caught                                                             */
/* ------------------------------------------------------------------ */

function CaughtScreen() {
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-black">
      <div className="text-[10px] uppercase text-white/30" style={{ letterSpacing: "0.6em" }}>
        Blackridge Correctional
      </div>
      <h2
        className="mt-5 text-4xl text-red-700 md:text-6xl"
        style={{ fontFamily: "Georgia, serif", letterSpacing: "0.28em", textShadow: "0 0 40px rgba(150,20,20,0.55)" }}
      >
        CAUGHT
      </h2>
      <div className="mt-8 h-px w-24 bg-white/15" />
      <p className="mt-8 max-w-md px-8 text-center text-sm leading-relaxed tracking-[0.08em] text-white/45">
        They found the hole behind the tiles. Solitary, then a new cell with no bathroom.
      </p>
      <button
        onClick={() => window.location.reload()}
        className="mt-12 border border-white/35 px-12 py-3 text-[11px] tracking-[0.5em] text-white/85 transition hover:bg-white hover:text-black"
      >
        TRY AGAIN
      </button>
    </div>
  );
}

function ToBeContinued() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setOn(true), 300);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-black">
      <div
        className="text-[10px] uppercase text-white/25"
        style={{ letterSpacing: "0.6em", opacity: on ? 1 : 0, transition: "opacity 3.4s ease-in-out" }}
      >
        Blackridge Correctional
      </div>
      <h2
        className="mt-6 px-6 text-center text-2xl text-white/90 md:text-4xl"
        style={{
          fontFamily: "Georgia, serif",
          letterSpacing: "0.24em",
          opacity: on ? 1 : 0,
          transition: "opacity 3.6s ease-in-out",
          textShadow: "0 0 32px rgba(255,244,224,0.25)",
        }}
      >
        TO BE CONTINUED...
      </h2>
    </div>
  );
}

export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [ui, setUi] = useState<UIState>(initial);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!mount.current) return;
    let game: Game | null = null;
    let cancelled = false;
    preloadActors()
      .then(() => {
        if (cancelled || !mount.current) return;
        game = new Game(mount.current, (s) => setUi((prev) => ({ ...prev, ...s })));
        gameRef.current = game;
      })
      .catch((e) => {
        console.error(e);
        setUi((prev) => ({ ...prev, loading: false, error: true } as UIState));
      });
    return () => {
      cancelled = true;
      game?.dispose();
      gameRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (ui.locked) setDismissed(false);
  }, [ui.locked]);

  const begin = () => gameRef.current?.begin();
  const skipCutscene = useCallback(() => gameRef.current?.skipCutscene(), []);
  const failed = (ui as UIState & { error?: boolean }).error;
  const playing = ui.phase === "play";
  const cinematic = ui.started && !playing;

  return (
    <div className="fixed inset-0 overflow-hidden bg-black text-white select-none" style={{ fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif" }}>
      <div ref={mount} className="absolute inset-0" />

      {/* letterbox bars during cinematic */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 bg-black transition-all duration-1000"
        style={{ height: cinematic && ui.phase !== "timecard" ? "7vh" : "0vh" }}
      />
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 bg-black transition-all duration-1000"
        style={{ height: cinematic && ui.phase !== "timecard" ? "7vh" : "0vh" }}
      />

      {/* subtitles */}
      {ui.subtitle && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[9vh] flex justify-center px-6">
          <div className="max-w-3xl rounded-sm bg-black/55 px-6 py-3 text-center backdrop-blur-[2px]">
            <div className="mb-1 text-[11px] font-semibold tracking-[0.35em] text-amber-300/90">{ui.subtitle.who}</div>
            <div className="text-lg leading-snug text-white md:text-2xl" style={{ textShadow: "0 2px 6px rgba(0,0,0,0.9)" }}>
              {ui.subtitle.text}
            </div>
          </div>
        </div>
      )}

      {/* skip prompt */}
      <SkipPrompt active={cinematic && ui.phase !== "ending"} onComplete={skipCutscene} />

      {/* time card */}
      {ui.title && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black">
          <div
            className="text-3xl tracking-[0.18em] text-white md:text-5xl"
            style={{
              fontFamily: "Georgia, 'Times New Roman', serif",
              opacity: ui.titleOn ? 1 : 0,
              transition: "opacity 1.9s ease-in-out",
              textShadow: "0 0 24px rgba(255,255,255,0.35)",
            }}
          >
            {ui.title}
          </div>
        </div>
      )}

      {/* chapter card */}
      <div
        className="pointer-events-none absolute bottom-[12vh] left-[6vw] transition-opacity duration-[1800ms]"
        style={{ opacity: ui.card ? 1 : 0 }}
      >
        <div className="text-[11px] tracking-[0.5em] text-white/60">DAY 1 · 364 REMAINING</div>
        <div className="mt-2 text-2xl font-light tracking-[0.22em] text-white md:text-3xl" style={{ fontFamily: "Georgia, serif" }}>
          BLACKRIDGE CORRECTIONAL
        </div>
        <div className="mt-1 text-sm tracking-[0.3em] text-white/70">CELL BLOCK C · CELL 106</div>
      </div>

      {/* hint */}
      <div
        className="pointer-events-none absolute inset-x-0 top-[12vh] flex justify-center transition-opacity duration-700"
        style={{ opacity: ui.hint ? 1 : 0 }}
      >
        <div className="rounded-full bg-black/45 px-5 py-2 text-sm tracking-[0.12em] text-white/90 backdrop-blur-sm">{ui.hint}</div>
      </div>

      {/* crosshair + interaction prompt */}
      {playing && (
        <>
          <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <div
              className="rounded-full bg-white/80 transition-all duration-150"
              style={{ width: ui.prompt ? 8 : 4, height: ui.prompt ? 8 : 4, boxShadow: "0 0 4px rgba(0,0,0,0.8)" }}
            />
          </div>
          {ui.prompt && (
            <div className="pointer-events-none absolute left-1/2 top-[56%] -translate-x-1/2">
              <div className="flex items-center gap-3 rounded bg-black/55 px-4 py-2 text-sm backdrop-blur-sm">
                <span
                  className="flex h-6 items-center justify-center rounded border border-white/70 px-1.5 text-[10px] font-semibold tracking-[0.1em]"
                  style={{ minWidth: 24 }}
                >
                  {ui.promptHold ? "HOLD E" : "E"}
                </span>
                <span className="tracking-wide">{ui.prompt}</span>
              </div>
            </div>
          )}
          <Objectives obj={ui.objective} />
          {ui.dig && <DigHud dig={ui.dig} />}
          <div className="pointer-events-none absolute left-5 top-5 text-[11px] tracking-[0.35em] text-white/45">DAY 1 / 365</div>
        </>
      )}

      {ui.caught && <CaughtScreen />}
      {ui.ending && <ToBeContinued />}

      {/* notice */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-[16vh] flex justify-center px-6 transition-opacity duration-500"
        style={{ opacity: ui.notice ? 1 : 0 }}
      >
        <div className="max-w-xl rounded bg-black/60 px-5 py-3 text-center text-base text-white/95 backdrop-blur-sm">{ui.notice}</div>
      </div>

      {/* click to capture mouse (after intro) */}
      {playing && !ui.locked && !dismissed && (
        <div
          className="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/35 backdrop-blur-[1px]"
          onClick={() => {
            gameRef.current?.requestLock();
            setDismissed(true);
          }}
        >
          <div className="rounded border border-white/30 bg-black/60 px-8 py-5 text-center">
            <div className="text-lg tracking-[0.25em]">CLICK TO CONTINUE</div>
            <div className="mt-2 text-xs tracking-[0.2em] text-white/60">WASD move · Mouse look · E interact · Shift run</div>
          </div>
        </div>
      )}

      {/* title screen */}
      {!ui.started && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black">
          <div className="absolute inset-0 opacity-60" style={{ background: "radial-gradient(ellipse at 50% 40%, rgba(60,70,85,0.35), rgba(0,0,0,0) 60%)" }} />
          <div className="relative flex flex-col items-center px-6 text-center">
            <div className="mb-6 text-[11px] tracking-[0.6em] text-white/40">A FIRST-PERSON PRISON EXPERIENCE</div>
            <h1 className="text-3xl font-extralight tracking-[0.22em] sm:text-5xl sm:tracking-[0.35em] md:text-7xl" style={{ fontFamily: "Georgia, 'Times New Roman', serif", textShadow: "0 0 40px rgba(180,200,230,0.25)" }}>
              BLACKRIDGE
            </h1>
            <div className="mt-3 text-sm tracking-[0.55em] text-white/55">365 DAYS</div>
            <div className="mt-14 h-px w-40 bg-white/20" />
            <button
              onClick={begin}
              disabled={ui.loading || !!failed}
              className="mt-12 border border-white/40 px-14 py-3 text-sm tracking-[0.5em] text-white/90 transition hover:bg-white hover:text-black disabled:opacity-30"
            >
              {failed ? "WEBGL UNAVAILABLE" : ui.loading ? "LOADING" : "BEGIN"}
            </button>
            <div className="mt-10 max-w-md text-xs leading-relaxed tracking-wider text-white/35">
              Best experienced with headphones, in a dark room, in fullscreen.
              <br />
              Your mouse will be captured. Press ESC to release it.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
