import { type CSSProperties, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import {
  closeCacheFight,
  confirmCacheFightDismissal,
  dismissCacheFight,
  keepCacheFight,
  readCacheFight,
  subscribeCacheFight,
} from "../cacheFight";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { Button } from "./ui/button";

function Fighter({
  figure,
  side,
  won,
}: {
  figure: NonNullable<ReturnType<typeof readCacheFight>>["fighters"][number];
  side: "user" | "provider";
  won: boolean;
}) {
  return (
    <g
      transform={side === "user" ? "translate(118 130)" : "translate(182 130) scale(-1 1)"}
      data-fighter={side}
      data-won={won}
      style={{ color: `light-dark(${figure.accent.light}, ${figure.accent.dark})` }}
    >
      <g className="cache-fight-approach">
        <g className="cache-fight-figure">
          <g transform="translate(-10.2 -64.2) scale(.85)">
            {figure.paths.map((path) => (
              <path key={path} d={path} strokeWidth="1.9" />
            ))}
          </g>
          <path d="M0 -43V-20L-8 0M0 -20L8 0" />
          <g transform="translate(0 -39)">
            <path className="cache-fight-arm cache-fight-arm-back" d="M0 0V15" />
            <path className="cache-fight-arm cache-fight-arm-front" d="M0 0V15" />
          </g>
        </g>
      </g>
    </g>
  );
}

/** Presents the latest cache fight above the application without blocking its controls. */
export function CacheFightOverlay() {
  const fight = useSyncExternalStore(subscribeCacheFight, readCacheFight);
  const enabled = useClientSettings((settings) => settings.cacheFightEnabled);
  const keepButton = useRef<HTMLButtonElement>(null);
  const confirming = enabled && fight?.confirming === true;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Keeps focus and Escape handling in sync with the inline confirmation.
  useEffect(() => {
    if (!confirming) return;
    keepButton.current?.focus();
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      keepCacheFight();
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [confirming]);
  if (!enabled || fight === null) return null;

  const turnOff = () => {
    dismissCacheFight();
    void updateClientSettings({ cacheFightEnabled: false });
  };
  const style: CSSProperties & {
    "--cache-fight-duration": string;
    "--cache-fight-finish": string;
    "--cache-fight-winner-x": string;
  } = {
    "--cache-fight-duration": `${fight.fightMs}ms`,
    "--cache-fight-finish": `${fight.finishMs}ms`,
    "--cache-fight-winner-x": fight.userWon ? "118px" : "182px",
  };
  return createPortal(
    <div className="cache-fight-overlay">
      <div
        key={fight.sequence}
        className="cache-fight-round grid w-[min(22rem,calc(100vw_-_2rem))] justify-items-center gap-1 text-foreground"
        style={style}
        data-confirming={confirming}
      >
        <button
          type="button"
          aria-label="Close"
          className="pointer-events-auto grid size-11 cursor-pointer place-items-center rounded-full text-destructive-foreground outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={closeCacheFight}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            strokeWidth="1.6"
            strokeLinecap="round"
            className="cache-fight-close-glyph size-6"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
        <svg className="cache-fight-scene" viewBox="40 10 220 140" aria-hidden="true">
          <g className="cache-fight-cylinder">
            <ellipse cx="0" cy="-4" rx="8" ry="3" />
            <path d="M-8 -4V4A8 3 0 0 0 8 4V-4M-8 0A8 3 0 0 0 8 0" />
          </g>
          <Fighter figure={fight.fighters[0]} side="user" won={fight.userWon} />
          <Fighter figure={fight.fighters[1]} side="provider" won={!fight.userWon} />
          <g className="cache-fight-sparks">
            <path
              className="cache-fight-star"
              d="M146 77L148 81L152 82L149 85L150 89L146 87L142 89L143 85L140 82L144 81Z"
            />
            <path className="cache-fight-bolt" d="M155 89L148 97H153L152 102L160 94H155Z" />
          </g>
          <text className="cache-fight-label" x="96" y="146">
            you
          </text>
          <text className="cache-fight-label" x="204" y="146">
            {fight.provider}
          </text>
        </svg>
        <div className="grid w-full justify-items-center rounded-lg border border-border bg-card p-3 text-center text-card-foreground">
          <div className="cache-fight-caption my-1 grid gap-0.5" role="status">
            <strong>{fight.title}</strong>
            <span className="text-xs text-muted-foreground">{fight.detail}</span>
          </div>
          {confirming ? (
            <div
              className="mt-1 grid gap-1 border-t border-border pt-2 text-sm"
              role="group"
              aria-label="Turn off cache fights?"
            >
              <p>Turn off cache fights?</p>
              <p className="text-xs text-muted-foreground">
                You can turn them back on in Settings → General → Notifications → Cache fights.
              </p>
              <div className="mt-1 flex justify-center gap-1 [&_button]:pointer-events-auto">
                <Button variant="outline" size="xs" onClick={turnOff}>
                  Turn off
                </Button>
                <Button variant="ghost" size="xs" ref={keepButton} onClick={keepCacheFight}>
                  Keep
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-1 flex justify-center gap-1 [&_button]:pointer-events-auto">
              <Button variant="ghost" size="xs" onClick={confirmCacheFightDismissal}>
                Turn off
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
