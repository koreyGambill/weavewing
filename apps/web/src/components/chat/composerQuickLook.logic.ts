/** The shortest a quick look's content gets, so a row or two always shows. */
export const QUICK_LOOK_MIN_HEIGHT = 96;
/** How far one arrow key moves the quick look's top edge. */
export const QUICK_LOOK_KEY_STEP = 32;
/** Chat kept visible above a quick look the user resizes, so the conversation stays readable. */
const CHAT_RESERVE = 160;
/** Chat kept visible above a quick look expanded over the composer. */
const EXPANDED_CHAT_RESERVE = 48;
/** A quick look never takes more of the chat's height than this, so typing room stays. */
const MAX_CHAT_SHARE = 0.6;
/** Until the user resizes it, a quick look fits its content up to this, or this share of the chat. */
const DEFAULT_MAX_HEIGHT = 384;
const DEFAULT_CHAT_SHARE = 0.4;
/** In a chat too short for the minimum, the content still keeps a line, and the header stays on screen. */
const CRAMPED_MIN_HEIGHT = 32;

export interface QuickLookHeightBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The heights the quick look's content can take: from a couple of rows up to what leaves the chat
 * readable above it. `chatTop` and `chatHeight` measure the chat's own area in its pane, below any
 * header, so a short tile or a tall draft bounds it as the window would. `contentBottom` is where
 * its content ends, which moves up as the draft grows.
 */
export function quickLookHeightBounds(input: {
  readonly chatHeight: number;
  readonly chatTop: number;
  readonly contentBottom: number;
  /** The header and grip above the content. */
  readonly chrome: number;
}): QuickLookHeightBounds {
  const room = input.contentBottom - input.chrome - input.chatTop - CHAT_RESERVE;
  const max = Math.round(Math.min(input.chatHeight * MAX_CHAT_SHARE, room));
  const bounded = Math.max(CRAMPED_MIN_HEIGHT, max);
  return { min: Math.min(QUICK_LOOK_MIN_HEIGHT, bounded), max: bounded };
}

/** The content's height: the user's, or its own up to the default cap, always within `bounds`. */
export function quickLookContentMaxHeight(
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
