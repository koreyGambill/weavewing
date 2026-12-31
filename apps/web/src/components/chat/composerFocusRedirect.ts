import { isNamedThreadDrawn } from "../../threadHandoff";
import { dropdownHoldsFocus } from "~/lib/dropdownFocus";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { shouldHandleComposerAttachmentPaste } from "./composerAttachmentFiles";
import { splitTransferredFiles } from "./workspaceFileDrop";

export const TYPE_TO_FOCUS_EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");
export const TYPE_TO_FOCUS_INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="application"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");
// Closed popups can stay mounted; match only open or closing layers.
export const TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  '[data-slot="alert-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="command-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="sheet-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="sidebar"][data-mobile="true"]:is([data-open],[data-ending-style])',
  '[data-slot="menu-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="select-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="popover-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="combobox-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="autocomplete-popup"]:is([data-open],[data-ending-style])',
].join(",");

export function eventPathContainsSelector(event: Event, selector: string): boolean {
  const path = event.composedPath();
  if (path.length === 0) {
    return event.target instanceof Element && event.target.closest(selector) !== null;
  }
  let lastElement: Element | null = null;
  for (const target of path) {
    if (!(target instanceof Element)) continue;
    if (target.matches(selector)) return true;
    lastElement = target;
  }
  // Real browser paths end at the root element (`parentElement === null`); truncated mocks fall back to `closest`.
  return lastElement !== null && lastElement.parentElement !== null
    ? lastElement.closest(selector) !== null
    : false;
}

const SECRET_REQUEST_SELECTOR = '[data-v2-item-type="secret_request"]';
const SURFACE_LAUNCHER_KEYS_ATTRIBUTE = "data-surface-launcher-keys";

// The right-panel launcher registers its own window capture listener when it
// mounts. When the panel opens after page load that listener runs after ours,
// so we must leave its letters alone or the composer takes them first.
function isSurfaceLauncherKey(event: KeyboardEvent): boolean {
  const launcherKeys = document
    .querySelector(`[${SURFACE_LAUNCHER_KEYS_ATTRIBUTE}]`)
    ?.getAttribute(SURFACE_LAUNCHER_KEYS_ATTRIBUTE)
    ?.toLowerCase();
  const key = surfaceShortcutKey(event);
  return key !== null && (launcherKeys?.includes(key) ?? false);
}

function isKeyClaimedInPath(event: KeyboardEvent): boolean {
  if (event.shiftKey) return false;
  const key = event.key.toUpperCase();
  return event
    .composedPath()
    .some(
      (target) =>
        target instanceof Element &&
        (target.getAttribute("aria-keyshortcuts")?.split(/\s+/).includes(key) ?? false),
    );
}

// Typing and paste stay in a tile with no composer of its own, such as a file, diff, PDF or image.
function isInNonChatTile(event: Event): boolean {
  const tile = event
    .composedPath()
    .find(
      (target): target is Element =>
        target instanceof Element && target.hasAttribute("data-tile-content"),
    );
  if (eventPathContainsSelector(event, '[data-takes-typing="composer"]')) return false;
  return tile !== undefined && tile.querySelector('[data-workspace-area="composer"]') === null;
}

interface RedirectOptions {
  /** For the thread that is being opened. What stands around the last one says nothing about it. */
  readonly opening?: boolean;
}

export function shouldRedirectInputToComposer(
  event: Event,
  { opening = false }: RedirectOptions = {},
): boolean {
  if (event.defaultPrevented) return false;
  if (dropdownHoldsFocus() || eventPathContainsSelector(event, "[data-dropdown-terminal]"))
    return false;
  if (eventPathContainsSelector(event, "[data-file-find-scope]")) return false;
  if (isInNonChatTile(event)) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR)) return false;
  // Never persist or send secret-request typing through the composer.
  if (eventPathContainsSelector(event, SECRET_REQUEST_SELECTOR)) return false;
  if (
    !opening &&
    eventPathContainsSelector(event, TYPE_TO_FOCUS_INTERACTIVE_SELECTOR) &&
    // A click on a tab of a panel, or on a thread's row, leaves the keyboard there, where a letter
    // does nothing. It is for the thread chosen last, so never for one that is about to go.
    !(
      eventPathContainsSelector(
        event,
        '[data-takes-typing="composer"] button, [data-thread-item]',
      ) && isNamedThreadDrawn()
    )
  )
    return false;
  if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return false;
  if (!opening && document.querySelector('[data-chat-column-maximized-away="true"]')) return false;
  return true;
}

export function shouldTypeToFocusComposer(
  event: KeyboardEvent,
  options?: RedirectOptions,
): boolean {
  if (event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  // Space pages the chat, as it does on any page.
  if (event.key.length !== 1 || event.key === " ") return false;
  if (!shouldRedirectInputToComposer(event, options)) return false;
  if (isSurfaceLauncherKey(event)) return false;
  // The question open in the Collaboration panel takes the letters into its note.
  if (eventPathContainsSelector(event, '[data-takes-typing="note"]')) return false;
  if (isKeyClaimedInPath(event)) return false;

  return true;
}

/** Files and folders of a stray paste that the composer attaches, as when pasted into it. */
export function pasteFilesToFocusComposer(
  event: ClipboardEvent,
): { readonly files: File[]; readonly folders: File[] } | null {
  if (!event.clipboardData || !shouldRedirectInputToComposer(event)) return null;
  const { files, folders } = splitTransferredFiles(event.clipboardData);
  const plainText = event.clipboardData.getData("text/plain");
  return folders.length > 0 || shouldHandleComposerAttachmentPaste({ files, plainText })
    ? { files, folders }
    : null;
}

export function pasteTextToFocusComposer(event: ClipboardEvent): string | null {
  if (!event.clipboardData || !shouldRedirectInputToComposer(event)) return null;
  const text = event.clipboardData.getData("text/plain");
  return text.length > 0 ? text : null;
}
