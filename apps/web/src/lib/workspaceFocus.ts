import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { isDropdownTerminalThreadId } from "@weave/contracts";

import { dismissContextMenu } from "../contextMenuFallback";
import { useRightPanelStore } from "../rightPanelStore";
import {
  dropdownHoldsFocus,
  focusDropdown,
  focusedDropdown,
  releaseDropdownFocus,
} from "./dropdownFocus";

const AREA_SELECTOR = "[data-workspace-area]";
const FOCUS_BOUNDARY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], [data-slot$="-popup"]:not([data-slot="tooltip-popup"]):not([role="tooltip"])';
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable="true"], [tabindex]';

/** Props that make an element one stop in the F6 cycle; `order` sets its place in the cycle. */
export function workspaceAreaProps(name: string, order: number, label?: string) {
  return {
    "data-workspace-area": name,
    "data-workspace-order": order,
    ...(label ? { "aria-label": label, role: "region" } : {}),
    tabIndex: -1,
  } as const;
}

export interface WorkspaceFocusTarget {
  /** `document` finds `selector` anywhere, for surfaces such as tiles that sit in no area. */
  area: string;
  selector?: string;
  restore?: boolean;
  reveal?: "center";
}

function workspaceArea(element: Element): HTMLElement | null {
  const owner = element.closest<HTMLElement>("[data-workspace-focus-owner]");
  if (owner?.dataset.workspaceFocusOwner) {
    const source = element.ownerDocument.getElementById(owner.dataset.workspaceFocusOwner);
    if (source) return workspaceArea(source);
  }
  const area = element.closest<HTMLElement>(AREA_SELECTOR);
  if (area) return area;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? workspaceArea(root.host) : null;
}

function areaElements(area: HTMLElement, selector: string): HTMLElement[] {
  const portals = Array.from(
    area.ownerDocument.querySelectorAll<HTMLElement>("[data-workspace-focus-owner]"),
  ).filter((portal) => workspaceArea(portal) === area);
  return [area, ...portals].flatMap((root) =>
    Array.from(root.querySelectorAll<HTMLElement>(selector)),
  );
}

function isWorkspaceElementVisible(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.closest(
      '[hidden], [inert], [data-closed], [aria-hidden="true"], [data-chat-column-maximized-away="true"], [data-slot="sidebar"][data-state="collapsed"], [data-workspace-unavailable="true"]',
    )
  )
    return false;
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const root = element.getRootNode();
  if (
    root instanceof ShadowRoot &&
    root.host instanceof HTMLElement &&
    !isWorkspaceElementVisible(root.host)
  )
    return false;
  return Array.from(element.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0);
}

function scrollingAncestors(target: HTMLElement) {
  const scrollers: HTMLElement[] = [];
  for (let element = target.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight
    )
      scrollers.push(element);
  }
  return scrollers;
}

function isInScrollView(target: HTMLElement) {
  const rect = target.getBoundingClientRect();
  return scrollingAncestors(target).every((scroller) => {
    const box = scroller.getBoundingClientRect();
    return rect.bottom > box.top && rect.top < box.bottom;
  });
}

/**
 * Brings a restored control into view, innermost scrolling list first.
 * scrollIntoView would also scroll overflow-hidden layout containers out of place.
 */
function revealInScrollers(target: HTMLElement, align?: "center") {
  for (const scroller of scrollingAncestors(target)) {
    const box = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (align === "center")
      scroller.scrollTop += (rect.top + rect.bottom - box.top - box.bottom) / 2;
    else if (rect.top < box.top) scroller.scrollTop -= box.top - rect.top;
    else if (rect.bottom > box.bottom) scroller.scrollTop += rect.bottom - box.bottom;
  }
}

/** Keeps area focus local, like VS Code's layout service focusPart/visible-neighbour actions. */
export function createWorkspaceFocusController(doc: Document) {
  const lastFocused = new Map<string, HTMLElement>();
  let lastArea: string | undefined;
  // An area that took focus itself from the keyboard, or the non-tabbable default (the
  // conversation's scroller) standing in for it. Chromium's :focus-visible also matches a
  // clicked area after any later key press, so the ring and window return read this mark.
  let keyboardArea: HTMLElement | undefined;
  let previousTarget: EventTarget | null = null;
  const unmarkKeyboardArea = () => {
    keyboardArea?.removeAttribute("data-workspace-keyboard-focus");
    keyboardArea = undefined;
  };
  const standsInFor = (element: HTMLElement, area: HTMLElement) =>
    element === area ||
    (element.tabIndex < 0 && element.hasAttribute("data-workspace-focus-default"));
  const markKeyboardArea = (target: HTMLElement) => {
    if (!target.matches(":focus-visible")) return;
    keyboardArea = target;
    target.setAttribute("data-workspace-keyboard-focus", "");
  };
  const remember = (event: FocusEvent) => {
    if (event.target !== keyboardArea) unmarkKeyboardArea();
    // Window activation refocuses the same element; only focus arriving from elsewhere counts.
    const arrived = event.target !== previousTarget;
    previousTarget = event.target;
    if (!(event.target instanceof HTMLElement)) return;
    const area = workspaceArea(event.target);
    if (!area?.dataset.workspaceArea) return;
    if (arrived && standsInFor(event.target, area)) markKeyboardArea(event.target);
    lastArea = area.dataset.workspaceArea;
    const key = area.dataset.workspaceFocusKey ?? lastArea;
    lastFocused.delete(key);
    // Custom file trees retarget focusin to their nonfocusable shadow host.
    const target = event.composedPath().find((element) => element instanceof HTMLElement);
    lastFocused.set(key, target instanceof HTMLElement ? target : event.target);
    // Surface history must not retain an unbounded number of detached panel trees.
    if (lastFocused.size > 64) lastFocused.delete(lastFocused.keys().next().value!);
  };
  doc.addEventListener("focusin", remember);

  const focusArea = (area: HTMLElement, restore = true, nested = true) => {
    const key = area.dataset.workspaceFocusKey ?? area.dataset.workspaceArea!;
    const previous = restore ? lastFocused.get(key) : undefined;
    const usable = (element: HTMLElement) =>
      isWorkspaceElementVisible(element) && !element.matches(":disabled");
    const belongs = (element: HTMLElement) => workspaceArea(element) === area && usable(element);
    // A side chat's message input sits in its own area inside the panel. Opening the
    // panel focuses it, but F6 visits that area on its own, so it moves past it here.
    // A nested timeline stands in only for its own area, never ahead of that input.
    const preferred = areaElements(
      area,
      '[data-workspace-focus-default], [data-sidebar-row][aria-current="page"], [data-settings-section][aria-current="page"], .xterm-helper-textarea, [contenteditable="true"]',
    ).find((element) =>
      nested && !standsInFor(element, area) ? usable(element) : belongs(element),
    );
    const fallback = areaElements(area, FOCUSABLE_SELECTOR).find(
      (element) => element.tabIndex >= 0 && belongs(element),
    );
    // Panel surfaces may unmount when hidden. Recover the same named control when
    // it mounts again, without sharing focus history between different surface tabs.
    const restored =
      previous && !previous.isConnected
        ? areaElements(area, FOCUSABLE_SELECTOR).find(
            (element) =>
              belongs(element) &&
              element.tagName === previous.tagName &&
              ((previous.id && element.id === previous.id) ||
                (previous.getAttribute("aria-label") &&
                  element.getAttribute("aria-label") === previous.getAttribute("aria-label")) ||
                (previous.matches("button") &&
                  previous.textContent?.trim() &&
                  element.textContent === previous.textContent)),
          )
        : undefined;
    const surface = area.querySelector<HTMLElement>("[data-right-panel-surface-content]");
    const surfaceControl = surface
      ? Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
          (element) => belongs(element) && element.tabIndex >= 0,
        )
      : undefined;
    // Moving the timeline to an old control would also stop it following a running turn,
    // so the conversation reuses a control only while it is still in view. A remembered
    // area is only the fallback it was then, so controls mounted since take precedence.
    const isConversation = area.dataset.workspaceArea === "conversation";
    const targets = new Set([
      previous &&
      previous !== area &&
      belongs(previous) &&
      (!isConversation || isInScrollView(previous))
        ? previous
        : undefined,
      isConversation ? undefined : restored,
      preferred,
      surfaceControl,
      isConversation ? undefined : fallback,
      area,
    ]);
    for (const target of targets) {
      if (!target) continue;
      target.focus({ preventScroll: true });
      const root = target.getRootNode();
      const active = root instanceof ShadowRoot ? root.activeElement : doc.activeElement;
      if (active === target || (active && target.contains(active))) {
        if (target !== area && !isConversation) revealInScrollers(target);
        // Focusing the already focused area fires no focusin, as when F6 has nowhere else to go.
        if (standsInFor(target, area)) markKeyboardArea(target);
        return true;
      }
    }
    return false;
  };
  const focus = (name: string, restore = true, selector?: string, reveal?: "center") => {
    if (name === "document" && selector) {
      // The same file can also be open in a hidden tab.
      const target = Array.from(doc.querySelectorAll<HTMLElement>(selector)).find(
        isWorkspaceElementVisible,
      );
      if (!target) return false;
      if (reveal) revealInScrollers(target, reveal);
      target.focus({ preventScroll: true });
      return doc.activeElement === target;
    }
    const areas = Array.from(doc.querySelectorAll<HTMLElement>(AREA_SELECTOR)).filter(
      isWorkspaceElementVisible,
    );
    const area =
      name === "content"
        ? (areas.find((element) => element.dataset.workspaceArea === "composer") ??
          areas.find((element) => element.matches("main")) ??
          areas.find((element) => element.dataset.workspaceArea === "conversation") ??
          areas.find((element) => element.dataset.workspaceArea === "panel"))
        : areas.find((element) => element.dataset.workspaceArea === name);
    if (!area) return false;
    const surface = area.querySelector("[data-right-panel-surface-content]");
    // A lazy surface's Suspense fallback is empty. Wait for its content instead
    // of claiming focus on the tab strip before the useful controls mount.
    if (surface && !surface.hasChildNodes()) return false;
    if (!selector && surface?.contains(doc.activeElement)) return true;
    if (selector) {
      const target = areaElements(area, selector)[0];
      if (!target || !isWorkspaceElementVisible(target)) return false;
      target.focus({ preventScroll: true });
      return doc.activeElement === target;
    }
    return focusArea(area, restore);
  };
  const move = (direction: 1 | -1, fromArea?: string, closingPalette = false) => {
    // HTML context menus close on blur, unlike modal dialogs and Base UI popups.
    dismissContextMenu(false);
    // A palette closes before running its command. Other popups keep their focus boundary.
    // Inline listboxes (such as Settings search) belong to their workspace area, while
    // portalled listboxes and menus can also supply a boundary without a popup data-slot.
    const activePopup = doc.activeElement?.closest<HTMLElement>('[role="menu"], [role="listbox"]');
    // Settings opens as a route modal with its own areas; navigation stays inside it.
    const appModal = Array.from(doc.querySelectorAll<HTMLElement>("[data-app-modal]")).find(
      isWorkspaceElementVisible,
    );
    const boundaries = Array.from(
      doc.querySelectorAll<HTMLElement>(FOCUS_BOUNDARY_SELECTOR),
    ).filter((boundary) => boundary !== appModal);
    if (activePopup && !activePopup.closest(AREA_SELECTOR)) boundaries.push(activePopup);
    // A modal keeps focus wherever it is; any other popup only while it holds focus,
    // so hover popups and notifications never swallow the key.
    if (
      boundaries.some(
        (boundary) =>
          !(closingPalette && boundary.closest("[data-command-palette]")) &&
          (boundary.matches('[aria-modal="true"]') || boundary.contains(doc.activeElement)) &&
          isWorkspaceElementVisible(boundary),
      )
    )
      return false;
    const areas = Array.from((appModal ?? doc).querySelectorAll<HTMLElement>(AREA_SELECTOR))
      .filter(isWorkspaceElementVisible)
      .sort(
        (left, right) => Number(left.dataset.workspaceOrder) - Number(right.dataset.workspaceOrder),
      );
    if (areas.length === 0) return false;
    const activeArea = doc.activeElement ? workspaceArea(doc.activeElement) : null;
    const currentId = fromArea ?? activeArea?.dataset.workspaceArea ?? lastArea;
    // A side chat nests areas with the main chat's names, so prefer the focused element.
    const activeIndex = fromArea || !activeArea ? -1 : areas.indexOf(activeArea);
    const current =
      activeIndex === -1
        ? areas.findIndex((area) => area.dataset.workspaceArea === currentId)
        : activeIndex;
    const index =
      current === -1
        ? direction === 1
          ? 0
          : areas.length - 1
        : (current + direction + areas.length) % areas.length;
    const area = areas[index]!;
    return focusArea(area, true, false);
  };

  // Focus that drops to the body because its element was hidden, made inert, disabled, or removed
  // returns to a remounted control, else its area, or the composer for a finished timeline prompt.
  const recover = (event: FocusEvent) => {
    const path = event.composedPath();
    const lost = path[0];
    if (!(lost instanceof HTMLElement) || event.relatedTarget) return;
    const areaName = workspaceArea(lost)?.dataset.workspaceArea;
    const recoveryArea = areaName === "conversation" ? "composer" : areaName;
    const tile = areaName
      ? undefined
      : path.find(
          (element): element is HTMLElement =>
            element instanceof HTMLElement &&
            element.matches("[data-tile-content], [data-tile-group]"),
        );
    // A menu sits outside the panel that opened it, so what holds the keyboard is its button's.
    let origin: Element = lost;
    for (let menu = lost.closest('[role="menu"]'); menu !== null;) {
      const opener = doc.getElementById(menu.getAttribute("aria-labelledby") ?? "");
      if (opener === null) break;
      origin = opener;
      menu = opener.closest('[role="menu"]');
    }
    const sideArea = origin.closest<HTMLElement>("[data-side-area]");
    // The chat behind the open drop-down has tiles and controls of the same names.
    const dropdown = sideArea ? null : focusedDropdown();
    const scope = dropdown ?? doc;
    // Read now, because what holds it may be gone by the next frame.
    const holders: HTMLElement[] = [];
    for (let at = origin.parentElement; sideArea?.contains(at); at = at!.parentElement)
      if (at!.matches("[tabindex]")) holders.push(at!);
    const label = lost.getAttribute("aria-label");
    const lostContent = path.find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element.matches("[data-tile-content]"),
    );
    // A page that comes back takes only the keyboard its tile had, not one for its address.
    const isPageBack = lost === lostContent && lost.querySelector("[data-waiting-page]") !== null;
    requestAnimationFrame(() => {
      if (
        doc.activeElement !== doc.body ||
        !doc.hasFocus() ||
        (isWorkspaceElementVisible(lost) && !lost.matches(":disabled"))
      )
        return;
      const usable = (element: HTMLElement) =>
        isWorkspaceElementVisible(element) && !element.matches(":disabled");
      // A tile's area chooser sits in its group, beside the content that replaces it. A tab that
      // opens over another, such as a diff over its chat, takes the focus the covered one had.
      const group =
        lostContent && !isWorkspaceElementVisible(lostContent)
          ? lostContent.dataset.tileHoverId
          : tile?.dataset.tileGroup;
      const visibleTile =
        group === undefined
          ? tile && isWorkspaceElementVisible(tile)
            ? tile
            : undefined
          : Array.from(
              scope.querySelectorAll<HTMLElement>(
                `[data-tile-content][data-tile-hover-id="${CSS.escape(group)}"]`,
              ),
            ).find(isWorkspaceElementVisible);
      // Another tile has controls of the same names, such as Close tile, which are not this one's.
      const isOtherTiles = (element: HTMLElement) => {
        if (group === undefined) return false;
        const its = element.closest<HTMLElement>("[data-tile-content], [data-tile-group]")?.dataset;
        return its !== undefined && (its.tileGroup ?? its.tileHoverId) !== group;
      };
      // A group's tab bar controls remount outside its content.
      const panel = sideArea && isWorkspaceElementVisible(sideArea) ? sideArea : undefined;
      const remounted = Array.from(
        (
          panel ?? (group === undefined ? (visibleTile ?? scope) : scope)
        ).querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).find(
        (element) =>
          element.tagName === lost.tagName &&
          ((lost.id && element.id === lost.id) ||
            (label && element.getAttribute("aria-label") === label)) &&
          !isOtherTiles(element) &&
          usable(element),
      );
      // The side panel is no area of the page. When a control goes, such as Snooze with its card,
      // the keyboard stays with what held it there and never moves to the message box.
      const holder = panel && holders.find(usable);
      if (remounted) remounted.focus({ preventScroll: true });
      else if (holder) holder.focus({ preventScroll: true });
      else if (visibleTile) {
        // A chat tile's own controls sit outside its areas, so its composer comes first.
        // An inline side chat's composer precedes the tile's own, which is last.
        const composer = Array.from(
          visibleTile.querySelectorAll<HTMLElement>('[data-workspace-area="composer"]'),
        ).findLast(isWorkspaceElementVisible);
        if (composer && focusArea(composer)) return;
        const preferred = Array.from(
          visibleTile.querySelectorAll<HTMLElement>("[data-workspace-focus-default]"),
        ).find((element) => !isPageBack && usable(element));
        preferred?.focus({ preventScroll: true });
        if (!preferred || doc.activeElement !== preferred)
          visibleTile.focus({ preventScroll: true });
      } else if (dropdown) focusDropdown();
      else if (!recoveryArea || !focus(recoveryArea)) focus("content");
    });
  };
  doc.addEventListener("focusout", recover);

  // A request names a destination React has not committed yet, so it retries as the
  // DOM changes. User input cancels it, and it gives up after two seconds.
  let pending: WorkspaceFocusTarget | undefined;
  let frame = 0;
  let deadline = 0;
  let cancelOnInput = false;
  const observer = new MutationObserver(() => schedule());
  const cancelRequest = () => {
    pending = undefined;
    cancelOnInput = false;
    observer.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(deadline);
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (pending && focus(pending.area, pending.restore, pending.selector, pending.reveal))
        cancelRequest();
    });
  };
  const request = (target: WorkspaceFocusTarget) => {
    cancelRequest();
    pending = target;
    // The key or click that made the request may still be propagating.
    queueMicrotask(() => {
      if (pending === target) cancelOnInput = true;
    });
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "aria-hidden", "data-workspace-unavailable"],
    });
    deadline = window.setTimeout(cancelRequest, 2000);
    schedule();
  };
  const onUserInput = () => {
    if (cancelOnInput) cancelRequest();
  };
  const onPointerDown = () => {
    unmarkKeyboardArea();
    onUserInput();
  };
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onUserInput, true);

  return {
    move: (direction: 1 | -1, fromArea?: string, closingPalette = false) => {
      cancelRequest();
      releaseDropdownFocus();
      return move(direction, fromArea, closingPalette);
    },
    focus,
    request,
    dispose: () => {
      cancelRequest();
      unmarkKeyboardArea();
      doc.removeEventListener("focusin", remember);
      doc.removeEventListener("focusout", recover);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onUserInput, true);
    },
  };
}

let controller: ReturnType<typeof createWorkspaceFocusController> | undefined;
let focusRequestVersion = 0;
export const getWorkspaceFocusRequestVersion = () => focusRequestVersion;

/**
 * Starts workspace focus for the app: F6 area moves, focus requests, focus-loss recovery, and
 * focus into a panel the user opens.
 */
export function startWorkspaceFocus(): () => void {
  const active = createWorkspaceFocusController(document);
  controller = active;
  const stopPanels = useRightPanelStore.subscribe((state, previous) => {
    if (state.userActionRevisionByThreadKey === previous.userActionRevisionByThreadKey) return;
    for (const [threadKey, revision] of Object.entries(state.userActionRevisionByThreadKey)) {
      if (previous.userActionRevisionByThreadKey[threadKey] === revision) continue;
      // The drop-down's tiles take the focus themselves; the panel area is the chat's.
      if (isDropdownTerminalThreadId(parseScopedThreadKey(threadKey)?.threadId ?? "")) continue;
      const next = state.byThreadKey[threadKey];
      const before = previous.byThreadKey[threadKey];
      if (next?.isOpen && (!before?.isOpen || next.activeSurfaceId !== before.activeSurfaceId))
        requestWorkspaceFocus({ area: "panel" });
    }
  });
  return () => {
    stopPanels();
    active.dispose();
    if (controller === active) controller = undefined;
  };
}

/** Moves to the next or previous visible area. `fromArea` overrides the focused area. */
export function moveWorkspaceFocus(direction: 1 | -1, fromArea?: string): boolean {
  return controller?.move(direction, fromArea) ?? false;
}

/** Explicit user actions request focus after React has committed the destination. */
export function requestWorkspaceFocus(target: WorkspaceFocusTarget) {
  // An area is part of the chat, which the drop-down covers.
  if (target.area !== "document" && dropdownHoldsFocus()) return;
  focusRequestVersion++;
  controller?.request(target);
}

export function requestWorkspaceContentFocus() {
  // Resolve after the layout commits: closing a maximized panel makes the
  // composer available again, while hiding a sidebar may leave only the panel.
  requestWorkspaceFocus({ area: "content" });
}

let pendingPaletteDirection: 1 | -1 | undefined;
export function queueWorkspaceFocusFromPalette(direction: 1 | -1) {
  pendingPaletteDirection = direction;
}

/** Runs at the palette's normal focus restoration milestone, after its focus trap closes. */
export function restoreWorkspaceFocusFromPalette(): boolean {
  if (pendingPaletteDirection === undefined) return false;
  const direction = pendingPaletteDirection;
  pendingPaletteDirection = undefined;
  window.requestAnimationFrame(() => controller?.move(direction, undefined, true));
  return true;
}
