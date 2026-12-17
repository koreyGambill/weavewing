/** The shortest a quick look's content gets, so a row or two always shows. */
export const QUICK_LOOK_MIN_HEIGHT = 96;
/** How far one arrow key moves the quick look's top edge. */
const QUICK_LOOK_KEY_STEP = 32;
/** Chat kept visible above a quick look the user resizes, so the conversation stays readable. */
const CHAT_RESERVE = 160;
/** Chat kept visible above a quick look expanded over the composer. */
const EXPANDED_CHAT_RESERVE = 48;
/** A quick look never takes more of the chat's height than this, so typing room stays. */
const MAX_CHAT_SHARE = 0.6;
/** Until the user resizes it, a quick look takes this, or this share of the chat, whichever is less. */
const DEFAULT_MAX_HEIGHT = 384;
const DEFAULT_CHAT_SHARE = 0.4;
/** In a chat too short for the minimum, the content still keeps a line, and the header stays on screen. */
const CRAMPED_MIN_HEIGHT = 32;

export interface QuickLookHeightBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The heights the quick look's content can take, up to what leaves the chat's own area readable
 * above it. No input depends on the content's height, so applying the bounds never moves them,
 * whether the composer sits at the chat's bottom or flows under the messages.
 */
export function quickLookHeightBounds(input: {
  readonly chatHeight: number;
  /** The header and grip above the content. */
  readonly chrome: number;
  /** What sits under the content in the composer stack, such as the draft and its controls. */
  readonly below: number;
}): QuickLookHeightBounds {
  const room = input.chatHeight - input.below - input.chrome - CHAT_RESERVE;
  const max = Math.round(Math.min(input.chatHeight * MAX_CHAT_SHARE, room));
  const bounded = Math.max(CRAMPED_MIN_HEIGHT, max);
  return { min: Math.min(QUICK_LOOK_MIN_HEIGHT, bounded), max: bounded };
}

/**
 * The content's height, or the most an untabbed quick look's content fits within: the user's, or
 * the default share of the chat, always within `bounds`.
 */
export function quickLookContentHeight(
  stored: number | null,
  chatHeight: number,
  bounds: QuickLookHeightBounds,
): number {
  if (stored !== null) return clampQuickLookHeight(stored, bounds);
  const fit = Math.min(DEFAULT_MAX_HEIGHT, Math.round(chatHeight * DEFAULT_CHAT_SHARE));
  return clampQuickLookHeight(fit, bounds);
}

export function clampQuickLookHeight(height: number, bounds: QuickLookHeightBounds): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(height)));
}

/** The height a key on the resize grip moves to, or null for a key the grip leaves alone. */
export function quickLookHeightForKey(
  key: string,
  height: number,
  bounds: QuickLookHeightBounds,
): number | null {
  switch (key) {
    case "ArrowUp":
      return clampQuickLookHeight(height + QUICK_LOOK_KEY_STEP, bounds);
    case "ArrowDown":
      return clampQuickLookHeight(height - QUICK_LOOK_KEY_STEP, bounds);
    case "PageUp":
      return clampQuickLookHeight(height + QUICK_LOOK_KEY_STEP * 4, bounds);
    case "PageDown":
      return clampQuickLookHeight(height - QUICK_LOOK_KEY_STEP * 4, bounds);
    case "Home":
      return bounds.min;
    case "End":
      return bounds.max;
    default:
      return null;
  }
}

/**
 * The whole quick look's height when expanded over the composer: from its bottom to near the top
 * of the chat's area, never past that top however short the pane.
 */
export function quickLookExpandedHeight(input: {
  readonly chatTop: number;
  readonly bottom: number;
}): number {
  const room = Math.max(0, Math.round(input.bottom - input.chatTop));
  return Math.min(room, Math.max(QUICK_LOOK_MIN_HEIGHT * 2, room - EXPANDED_CHAT_RESERVE));
}
