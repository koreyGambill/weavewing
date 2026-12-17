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
  quickLookExpandedHeight,
  quickLookHeightBounds,
  quickLookHeightForKey,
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
  const [expandedHeight, setExpandedHeight] = useState<number | null>(null);
  const takesFocus = state?.focus ?? false;
  const dismiss = useStableCallback(() => select(null));

  // Opening from a control hands the area the keyboard, unless its content already took it.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves DOM focus into the quick look once it mounts, which a control outside it cannot do from its handler
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (takesFocus && area !== null && !area.contains(document.activeElement))
      area.focus({ preventScroll: true });
  }, [takesFocus]);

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

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- an expanded quick look covers the draft, so the draft leaves the tab order until it is restored; the draft stays mounted and keeps its text
  useLayoutEffect(() => {
    if (!expanded) return;
    const area = areaRef.current;
    const stack = area?.closest<HTMLElement>("[data-chat-composer-stack]");
    const composer = stack?.querySelector<HTMLElement>('[data-slot="composer-shell"]') ?? null;
    const measure = () => {
      if (!stack) return;
      setExpandedHeight(
        quickLookExpandedHeight({
          chatTop: area?.closest("[data-chat-column]")?.getBoundingClientRect().top ?? 0,
          bottom: stack.getBoundingClientRect().bottom,
        }),
      );
    };
    measure();
    window.addEventListener("resize", measure);
    const wasInert = composer?.inert ?? false;
    if (composer) composer.inert = true;
    return () => {
      window.removeEventListener("resize", measure);
      if (composer) composer.inert = wasInert;
    };
  }, [expanded]);

  const bounds = () => {
    const area = areaRef.current;
    const body = bodyRef.current;
    if (area === null || body === null) return { min: QUICK_LOOK_MIN_HEIGHT, max: 480 };
    const bodyRect = body.getBoundingClientRect();
    return quickLookHeightBounds({
      viewportHeight: window.innerHeight,
      chatTop: area.closest("[data-chat-column]")?.getBoundingClientRect().top ?? 0,
      contentBottom: bodyRect.bottom,
      chrome: bodyRect.top - area.getBoundingClientRect().top,
    });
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

  const heightBounded = !expanded && height !== null;
  const body = (
    <div
      ref={bodyRef}
      data-composer-quick-look-body
      className={cn(
        "min-h-0 overflow-y-auto overscroll-contain",
        expanded ? "flex-1" : height === null && "max-h-[min(24rem,40dvh)]",
      )}
      style={heightBounded ? { height, maxHeight: "60dvh" } : undefined}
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
      style={expanded && expandedHeight !== null ? { height: expandedHeight } : undefined}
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
            <HeaderButton
              label="Open in panel"
              hint="Open in panel"
              onClick={() => {
                onOpenInPanel();
                select(null);
              }}
            >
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
