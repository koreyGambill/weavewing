import type { ScopedThreadRef } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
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
import { observeResize } from "../lib/observeResize";
import { cacheFightPlacement } from "./CacheFightOverlay.logic";
import { Button } from "./ui/button";

function isShown(element: Element) {
  if (
    element.closest(
      '[hidden], [inert], [aria-hidden="true"], [data-chat-column-maximized-away="true"]',
    )
  )
    return false;
  const box = element.getBoundingClientRect();
  let left = Math.max(box.left, 0);
  let top = Math.max(box.top, 0);
  let right = Math.min(box.right, window.innerWidth);
  let bottom = Math.min(box.bottom, window.innerHeight);
  // A pane scrolled out of its scroller, such as an inline side chat, still has a full-size rect.
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(ancestor);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const clip = ancestor.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return right > left && bottom > top;
}

function chatColumnFor(thread: ScopedThreadRef | undefined) {
  const panes =
    thread === undefined
      ? []
      : Array.from(
          document.querySelectorAll(
            `[data-chat-composer-thread="${CSS.escape(scopedThreadKey(thread))}"]`,
          ),
          (composer) => composer.closest("[data-chat-column]"),
        );
  const routes = Array.from(document.querySelectorAll('[data-chat-column="route"]'));
  return [...panes, ...routes].find((column) => column !== null && isShown(column)) ?? null;
}

function measurePlacement(thread: ScopedThreadRef | undefined, fight: HTMLElement) {
  const column = chatColumnFor(thread);
  if (column === null) return null;
  // The composer stack carries the column's readable max width.
  const content = Array.from(column.querySelectorAll("[data-chat-composer-stack]")).find(
    (stack) => stack.closest("[data-chat-column]") === column && isShown(stack),
  );
  if (content === undefined) return null;
  // The side panel and its view strip float over the column's edge without narrowing it.
  const obstacles = Array.from(
    document.querySelectorAll("[data-side-area], [data-side-area-strip]"),
    (element) => (isShown(element) ? element.getBoundingClientRect() : null),
  ).filter((box) => box !== null);
  return cacheFightPlacement({
    column: column.getBoundingClientRect(),
    content: content.getBoundingClientRect(),
    fight: { width: fight.offsetWidth, height: fight.offsetHeight },
    viewport: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
    obstacles,
  });
}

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
  const anchor = useRef<HTMLDivElement>(null);
  const round = useRef<HTMLDivElement>(null);
  const confirming = enabled && fight?.confirming === true;
  const sequence = fight?.sequence;
  const thread = fight?.thread;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Places the fight beside the chat content, measured before it paints and again when the window or the round resizes, such as when the confirmation opens.
  useLayoutEffect(() => {
    const box = anchor.current;
    const fighters = round.current;
    if (!enabled || sequence === undefined || box === null || fighters === null) return;
    const place = () => {
      const placement = measurePlacement(thread, fighters);
      if (placement === null) {
        for (const property of ["position", "left", "top", "translate"])
          box.style.removeProperty(property);
        return;
      }
      box.style.position = "absolute";
      box.style.left = `${placement.x}px`;
      box.style.top = `${placement.y}px`;
      box.style.translate = "-50% -50%";
    };
    place();
    window.addEventListener("resize", place);
    const stopObserving = observeResize(fighters, place);
    return () => {
      window.removeEventListener("resize", place);
      stopObserving();
    };
  }, [enabled, sequence, thread]);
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
      <div ref={anchor}>
        <div
          key={fight.sequence}
          ref={round}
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
          <div className="cache-fight-caption grid w-full justify-items-center rounded-lg border border-border bg-card p-3 text-center text-card-foreground">
            <div className="my-1 grid gap-0.5" role="status">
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
      </div>
    </div>,
    document.body,
  );
}
