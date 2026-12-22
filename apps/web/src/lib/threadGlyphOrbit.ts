import { observeVisibleAnimation } from "./visibleAnimation";

const TURN_MS = 4_000;
const STEP_MS = 125;

interface Orbit {
  readonly embers: readonly SVGElement[];
  /** Turns ahead of the shared clock, so neighbouring glyphs do not move as one. */
  readonly offset: number;
}

const orbits = new Map<Element, Orbit>();
let timer: ReturnType<typeof setInterval> | undefined;

function step() {
  const now = performance.now() / TURN_MS;
  for (const { embers, offset } of orbits.values()) {
    embers.forEach((ember, index) => {
      const turn = (now + offset + index / embers.length) % 1;
      const nearness = 1 - Math.abs(2 * turn - 1);
      ember.style.transform = `rotate(${turn * 360}deg) scale(${0.9 + 0.2 * nearness})`;
      ember.style.opacity = String(0.4 + 0.6 * nearness);
    });
  }
}

/**
 * Turns a working glyph's embers while it is on screen. One slow timer moves every glyph, because
 * a CSS animation makes the browser draw a full-rate frame however few steps it takes.
 */
export function observeThreadGlyphOrbit(glyph: SVGSVGElement | null) {
  if (glyph === null) return;
  const embers = [...glyph.querySelectorAll<SVGElement>(".thread-glyph-ember")];
  const stop = () => {
    orbits.delete(glyph);
    if (orbits.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const release = observeVisibleAnimation(glyph, (running) => {
    if (!running) {
      stop();
      return;
    }
    if (!orbits.has(glyph)) orbits.set(glyph, { embers, offset: (orbits.size * 0.37) % 1 });
    timer ??= setInterval(step, STEP_MS);
  });
  return () => {
    release?.();
    stop();
  };
}
