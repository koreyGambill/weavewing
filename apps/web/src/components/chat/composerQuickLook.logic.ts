/** The shortest a quick look's content gets, so a row or two always shows. */
export const QUICK_LOOK_MIN_HEIGHT = 96;
/** How far one arrow key moves the quick look's top edge. */
export const QUICK_LOOK_KEY_STEP = 32;
/** Chat kept visible above a quick look the user resizes, so the conversation stays readable. */
const CHAT_RESERVE = 160;
/** Chat kept visible above a quick look expanded over the composer. */
const EXPANDED_CHAT_RESERVE = 48;
/** A quick look never takes more of the window than this, so typing room stays. */
const MAX_VIEWPORT_SHARE = 0.6;

export interface QuickLookHeightBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The heights the quick look's content can take: from a couple of rows up to what leaves the chat
 * readable above it. `contentBottom` is where its content ends, which stays put as it grows;
 * `chatTop` is the top of the chat column.
 */
export function quickLookHeightBounds(input: {
  readonly viewportHeight: number;
  readonly chatTop: number;
  readonly contentBottom: number;
  /** The header and grip above the content. */
  readonly chrome: number;
}): QuickLookHeightBounds {
  const room = input.contentBottom - input.chrome - input.chatTop - CHAT_RESERVE;
  const max = Math.min(Math.round(input.viewportHeight * MAX_VIEWPORT_SHARE), Math.round(room));
  return { min: QUICK_LOOK_MIN_HEIGHT, max: Math.max(QUICK_LOOK_MIN_HEIGHT, max) };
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

/** The whole quick look's height when expanded over the composer, from its bottom to near the chat's top. */
export function quickLookExpandedHeight(input: {
  readonly chatTop: number;
  readonly bottom: number;
}): number {
  return Math.max(
    QUICK_LOOK_MIN_HEIGHT * 2,
    Math.round(input.bottom - input.chatTop - EXPANDED_CHAT_RESERVE),
  );
}
