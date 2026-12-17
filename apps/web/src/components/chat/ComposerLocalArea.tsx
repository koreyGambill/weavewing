import { Tabs } from "@base-ui/react/tabs";
import type { ScopedThreadRef } from "@weave/contracts";
import {
  Maximize2Icon,
  Minimize2Icon,
  PanelRightOpenIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "../../views/viewTabs";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerBanner } from "./ComposerBanner";
import {
  setComposerQuickLookExpanded,
  setComposerQuickLookHeight,
  setComposerQuickLookPinned,
  setComposerQuickLookTab,
  useComposerLocalArea,
  useComposerQuickLookHeight,
  useComposerQuickLookState,
} from "./composerLocalAreaState";
import {
  clampQuickLookHeight,
  QUICK_LOOK_MIN_HEIGHT,
  quickLookContentHeight,
  quickLookExpandedHeight,
  quickLookHeightBounds,
  quickLookHeightForKey,
  type QuickLookHeightBounds,
} from "./composerQuickLook.logic";

// Popups and dialogs portal outside the quick look; using one is not a click outside it.
const LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-context-menu], [data-composer-row]';

export interface ComposerQuickLookTabs {
  /** The tab list's accessible name. */
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly value: string; readonly label: ReactNode }>;
  readonly value: string;
  /** Search and filters for the selected tab, kept on the tab line just above its results. */
  readonly trailing?: ReactNode;
}

/**
 * The one quick look above a thread's composer, framed like a detached composer notice: the
 * selected kind's name and note, its tabs and actions, and the same header controls for every
 * kind: pin, expand over the composer, open in the side panel and close. Its top edge resizes it
 * by pointer or keyboard within bounds that keep room for the chat and the draft.
 */
export function ComposerLocalArea({
  threadRef,
  id,
  label,
  regionLabel,
  icon,
  note,
  actions,
  tabs,
  onOpenInPanel,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly id: string;
  readonly label: string;
  readonly regionLabel: string;
  readonly icon: ReactNode;
  readonly note?: ReactNode;
  readonly actions?: ReactNode;
  readonly tabs?: ComposerQuickLookTabs;
  /** Opens the full tool on what the quick look shows; omitted where there is none. */
  readonly onOpenInPanel?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const state = useComposerQuickLookState(threadRef);
  const { select, close } = useComposerLocalArea(threadRef);
  const height = useComposerQuickLookHeight();
  const pinned = state?.pinned ?? false;
  const expanded = state?.expanded ?? false;
  const areaRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pointerInside = useRef<Event | null>(null);
  const [layout, setLayout] = useState<QuickLookLayout | null>(null);
  const focusRequest = state?.focusRequest ?? 0;
  const dismiss = useStableCallback(() => select(null));

  // Each open or retarget from a control hands the area the keyboard, unless its content already
  // took it, so switching kinds or tabs from outside never leaves focus on the control.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves DOM focus into the quick look when a control outside it opens or retargets it, which that control cannot do from its handler before the content mounts
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (focusRequest > 0 && area !== null && !area.contains(document.activeElement))
      area.focus({ preventScroll: true });
  }, [focusRequest]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a click in the chat outside an unpinned quick look closes it; the listener lives on the document, outside React
  useEffect(() => {
    if (pinned) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      // Set by the area's own capture handler, which also sees its portalled menus and popups.
      if (pointerInside.current === event) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest(LAYER_SELECTOR) !== null) return;
      // The draft and the controls around it keep the quick look open, so typing never loses it.
      if (areaRef.current?.closest("[data-chat-composer-stack]")?.contains(target)) return;
      dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [pinned, dismiss]);

  // The chat pane, the draft and the window all move the room the quick look has, so it is measured
  // whenever any of them resizes: a tile splitter, a terminal, a growing draft or the window. An
  // expanded quick look leaves the draft's flow, so it keeps the bounds measured beside the draft,
  // and restoring measures again before paint.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the bounds come from the laid-out chat pane and composer, which only DOM measurement and resize observers report
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (area === null) return;
    const measure = () => {
      const measured = readLayout(area, bodyRef.current);
      setLayout((previous) => {
        const next =
          expanded && previous !== null ? { ...measured, bounds: previous.bounds } : measured;
        return previous !== null && sameLayout(previous, next) ? previous : next;
      });
    };
    measure();
    const observed = [chatAreaOf(area), area.closest("[data-chat-composer-stack]")].filter(
      (element) => element !== null,
    );
    const stop = observeResize(observed, measure);
    window.addEventListener("resize", measure);
    return () => {
      stop();
      window.removeEventListener("resize", measure);
    };
  }, [expanded]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- an expanded quick look covers the draft and the controls beside it, so they leave the tab order until it is restored; the draft stays mounted and keeps its text
  useLayoutEffect(() => {
    if (!expanded) return;
    const area = areaRef.current;
    return area === null ? undefined : inertCoveredSiblings(area);
  }, [expanded]);

  const bounds = () => {
    const area = areaRef.current;
    if (area === null) return { min: QUICK_LOOK_MIN_HEIGHT, max: 480 };
    return readLayout(area, bodyRef.current).bounds;
  };
  const currentHeight = () =>
    bodyRef.current?.getBoundingClientRect().height ?? QUICK_LOOK_MIN_HEIGHT;

  const onGripKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = quickLookHeightForKey(event.key, currentHeight(), bounds());
    if (next === null) return;
    event.preventDefault();
    setComposerQuickLookHeight(next);
  };
  const onGripPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = currentHeight();
    const limits = bounds();
    const onMove = (move: globalThis.PointerEvent) =>
      setComposerQuickLookHeight(clampQuickLookHeight(startHeight + startY - move.clientY, limits));
    const onUp = () => {
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
      grip.removeEventListener("pointercancel", onUp);
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onUp);
  };

  // Menus and dialogs portal out of the area but bubble through it; their Escape is their own.
  // Escape first restores an expanded quick look, then closes it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    if (expanded) setComposerQuickLookExpanded(threadRef, false);
    else close();
  };

  // A stored height applies within today's bounds; the stored preference itself is left as it is,
  // so a taller pane gives the height back.
  const contentHeight =
    layout === null ? null : quickLookContentHeight(height, layout.chatHeight, layout.bounds);
  // Tabs hold one height, so switching between a short and a long tab never moves the header, the
  // tabs or the draft; a quick look without tabs fits its content up to that height.
  const fixedHeight = height !== null || tabs !== undefined;
  const body = (
    <div
      ref={bodyRef}
      data-composer-quick-look-body
      className={cn(
        "min-h-0 overflow-y-auto overscroll-contain",
        expanded
          ? "flex-1"
          : contentHeight === null &&
              (fixedHeight ? "h-[min(24rem,40dvh)]" : "max-h-[min(24rem,40dvh)]"),
      )}
      style={
        expanded || contentHeight === null
          ? undefined
          : fixedHeight
            ? { height: contentHeight }
            : { maxHeight: contentHeight }
      }
    >
      {tabs ? <Tabs.Panel value={tabs.value}>{children}</Tabs.Panel> : children}
    </div>
  );
  const frame = (
    <ComposerBanner.Root
      ref={areaRef}
      id={id}
      role="region"
      aria-label={regionLabel}
      detached
      density="comfortable"
      data-composer-local-area
      data-composer-quick-look
      data-expanded={expanded || undefined}
      data-pinned={pinned || undefined}
      tabIndex={-1}
      className={cn(
        "flex flex-col outline-none",
        expanded && "absolute inset-x-0 bottom-0 z-30 before:bg-popover",
      )}
      style={expanded && layout !== null ? { height: layout.expandedHeight } : undefined}
      onKeyDown={onKeyDown}
      onPointerDownCapture={(event) => {
        pointerInside.current = event.nativeEvent;
      }}
    >
      <ComposerBanner.Row layout="wrap-actions">
        <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start">
          {icon}
        </ComposerBanner.Icon>
        <ComposerBanner.Content className="flex-wrap items-baseline gap-x-1.5">
          <span className="font-medium leading-7 sm:leading-6">{label}</span>
          {note}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          {actions}
          <HeaderButton
            label={pinned ? "Unpin" : "Pin"}
            hint={pinned ? "Close when clicking elsewhere" : "Keep open when clicking elsewhere"}
            pressed={pinned}
            onClick={() => setComposerQuickLookPinned(threadRef, !pinned)}
          >
            {pinned ? <PinOffIcon /> : <PinIcon />}
          </HeaderButton>
          <HeaderButton
            label={expanded ? "Restore" : "Expand"}
            hint={expanded ? "Show the draft again" : "Expand over the draft"}
            pressed={expanded}
            onClick={() => setComposerQuickLookExpanded(threadRef, !expanded)}
          >
            {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
          </HeaderButton>
          {onOpenInPanel ? (
            // The quick look stays as it is; an unpinned one closes on the next click elsewhere,
            // the opened panel included.
            <HeaderButton label="Open in panel" hint="Open in panel" onClick={onOpenInPanel}>
              <PanelRightOpenIcon />
            </HeaderButton>
          ) : null}
          <HeaderButton label={`Close ${label}`} hint="Close" onClick={close}>
            <XIcon />
          </HeaderButton>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      {tabs ? (
        <div
          data-composer-quick-look-tabs
          className="relative mx-1 mb-1 flex min-w-0 items-center gap-1 border-b px-1 pb-1"
        >
          <Tabs.List aria-label={tabs.label} className={VIEW_TAB_LIST_CLASS}>
            {tabs.items.map((tab) => (
              <Tabs.Tab key={tab.value} value={tab.value} className={VIEW_TAB_CLASS}>
                {tab.label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {tabs.trailing}
        </div>
      ) : null}
      {body}
      {expanded ? null : (
        // Above the header, where dragging up grows the quick look toward the chat.
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={`Resize ${label}`}
          aria-valuemin={QUICK_LOOK_MIN_HEIGHT}
          aria-valuenow={Math.round(height ?? 0) || undefined}
          tabIndex={0}
          data-composer-quick-look-grip
          className="group/grip absolute inset-x-12 -top-1 flex h-2.5 cursor-ns-resize touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onKeyDown={onGripKeyDown}
          onPointerDown={onGripPointerDown}
        >
          <span className="h-1 w-10 rounded-full bg-border group-hover/grip:bg-muted-foreground/60 group-focus-visible/grip:bg-muted-foreground/60" />
        </div>
      )}
    </ComposerBanner.Root>
  );
  return tabs ? (
    <Tabs.Root
      value={tabs.value}
      onValueChange={(value) => setComposerQuickLookTab(threadRef, String(value))}
      render={<div className="contents" />}
    >
      {frame}
    </Tabs.Root>
  ) : (
    frame
  );
}

interface QuickLookLayout {
  readonly bounds: QuickLookHeightBounds;
  readonly chatHeight: number;
  /** The whole quick look's height while expanded over the composer. */
  readonly expandedHeight: number;
}

const sameLayout = (a: QuickLookLayout, b: QuickLookLayout) =>
  a.bounds.min === b.bounds.min &&
  a.bounds.max === b.bounds.max &&
  a.chatHeight === b.chatHeight &&
  a.expandedHeight === b.expandedHeight;

/** The chat's own area in its pane, below any header; the chat column where there is none. */
function chatAreaOf(area: HTMLElement): HTMLElement | null {
  return (
    area.closest<HTMLElement>("[data-chat-canvas]:not([data-inline-side-chat-canvas])") ??
    area.closest("[data-chat-column]")
  );
}

function readLayout(area: HTMLElement, body: HTMLElement | null): QuickLookLayout {
  const chat = chatAreaOf(area)?.getBoundingClientRect() ?? null;
  const chatTop = chat?.top ?? 0;
  const chatHeight = chat?.height ?? window.innerHeight;
  const areaRect = area.getBoundingClientRect();
  const bodyRect = body?.getBoundingClientRect() ?? null;
  const stack = area.closest("[data-chat-composer-stack]")?.getBoundingClientRect() ?? null;
  const bottom = stack?.bottom ?? areaRect.bottom;
  return {
    // Measured as sizes, never positions: where the content ends moves with its own height when
    // the composer flows under the messages, and bounding it by that position shrinks it each pass.
    bounds: quickLookHeightBounds({
      chatHeight,
      chrome: bodyRect === null ? 0 : bodyRect.top - areaRect.top,
      below: bodyRect === null ? 0 : bottom - bodyRect.bottom,
    }),
    chatHeight,
    expandedHeight: quickLookExpandedHeight({ chatTop, bottom }),
  };
}

/**
 * Takes what an expanded quick look covers out of the tab order: everything beside it, up to the
 * element it is positioned in, such as the draft, the buttons above it and approvals. Returns the
 * restore.
 */
function inertCoveredSiblings(area: HTMLElement): () => void {
  const container = area.offsetParent;
  const changed: Array<{ readonly element: HTMLElement; readonly was: boolean }> = [];
  for (
    let node: HTMLElement | null = area;
    node !== null && node !== container && node.parentElement !== null;
    node = node.parentElement
  ) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement)) continue;
      changed.push({ element: sibling, was: sibling.inert });
      sibling.inert = true;
    }
    if (node.parentElement === container) break;
  }
  return () => {
    for (const { element, was } of changed) element.inert = was;
  };
}

function HeaderButton({
  label,
  hint,
  pressed,
  onClick,
  children,
}: {
  readonly label: string;
  readonly hint: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            aria-pressed={pressed}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{hint}</TooltipPopup>
    </Tooltip>
  );
}
