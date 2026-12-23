import { type CSSProperties } from "react";

import { whileVisible } from "../lib/visibleAnimation";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";

// Half an orbit has to be a whole number of updates.
const ORBIT_MS = 2500;
// Redrawing the page costs the same for one ember as for all, so every ember moves on the same
// frames, and no more often than this whatever the display's refresh rate.
const UPDATES_PER_SECOND = 24;
const easing = `steps(${(ORBIT_MS / 2000) * UPDATES_PER_SECOND})`;
const ORBIT = [
  { transform: "rotate(0deg) scale(0.9)", opacity: 0.4, easing },
  { transform: "rotate(180deg) scale(1.1)", opacity: 1, easing },
  { transform: "rotate(360deg) scale(0.9)", opacity: 0.4 },
];

/**
 * A script starts the orbit because a CSS animation wakes the page each time it repeats. At rest
 * the embers stay beside the glyph.
 */
function orbitWhileVisible(glyph: HTMLElement | null) {
  if (glyph === null) return;
  let orbits: Animation[] = [];
  return whileVisible(
    glyph,
    (running) => {
      for (const orbit of orbits) orbit.cancel();
      orbits = running
        ? [...glyph.querySelectorAll(".thread-glyph-ember")].map((ember, index) => {
            const orbit = ember.animate(ORBIT, { duration: ORBIT_MS, iterations: Infinity });
            orbit.startTime = (index * ORBIT_MS) / -2;
            return orbit;
          })
        : [];
    },
    { restsWhenAway: true },
  );
}

export function ThreadGlyph({
  threadId,
  seed,
  className,
  working = false,
  attention = false,
  decorative = false,
  tight = false,
}: {
  threadId: string;
  seed?: number | undefined;
  className?: string | undefined;
  working?: boolean | undefined;
  attention?: boolean | undefined;
  /** Beside the thread's title: hidden from assistive technology and left out of the text. */
  decorative?: boolean | undefined;
  /** Among other glyphs: the embers stay inside the glyph's own space. */
  tight?: boolean | undefined;
}) {
  const glyph = resolveThreadGlyph(threadId, seed);
  const colors: CSSProperties & {
    "--thread-glyph-light": string;
    "--thread-glyph-dark": string;
    "--thread-glyph-trace-light": string;
    "--thread-glyph-trace-dark": string;
  } = {
    "--thread-glyph-light": glyph.lightColor,
    "--thread-glyph-dark": glyph.color,
    "--thread-glyph-trace-light": glyph.lightTraceColor,
    "--thread-glyph-trace-dark": glyph.traceColor,
    color: "light-dark(var(--thread-glyph-light), var(--thread-glyph-dark))",
  };
  const label = `${glyph.colorName} ${glyph.name}${working ? ", working" : ""}${attention ? ", needs attention" : ""}`;
  const shape = (
    <svg
      {...(decorative ? { "aria-hidden": true } : { role: "img" })}
      aria-label={label}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 overflow-visible ${working ? "size-full" : (className ?? "")}`}
      style={working ? undefined : colors}
    >
      {decorative ? null : <title>{label}</title>}
      {glyph.paths.map((path) => (
        <path key={path} d={path} />
      ))}
      {attention ? <circle className="thread-glyph-notification-dot" cx="20" cy="4" r="3" /> : null}
    </svg>
  );
  if (!working) return shape;
  return (
    <span
      ref={orbitWhileVisible}
      data-thread-glyph-working=""
      className={`relative inline-block shrink-0 ${className ?? ""}`}
      style={colors}
    >
      {shape}
      <span
        aria-hidden="true"
        className={`thread-glyph-orbit ${tight ? "thread-glyph-orbit-tight" : ""}`}
      >
        {["primary", "secondary"].map((ember) => (
          <svg
            key={ember}
            viewBox="-18 -18 60 60"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            className={`thread-glyph-ember thread-glyph-ember-${ember}`}
          >
            <path d="M-8.85 0A24 24 0 0 1 -4.95 -4.95" opacity="0.18" />
            <path d="M-4.95 -4.95A24 24 0 0 1 2.85 -10.2" opacity="0.42" />
            <path d="M2.85 -10.2A24 24 0 0 1 12 -12" opacity="0.8" />
            {/* The glow is drawn, since a filter would be worked out again on each frame. */}
            <circle cx="12" cy="-12" r="4" fill="currentColor" stroke="none" opacity="0.25" />
            <circle cx="12" cy="-12" r="2.25" fill="currentColor" stroke="none" />
          </svg>
        ))}
      </span>
    </span>
  );
}
