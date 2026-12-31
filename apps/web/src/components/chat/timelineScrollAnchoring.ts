import { scopedThreadKey } from "@weave/client-runtime/environment";
import { RunAttemptId, RunId, type MessageId, type ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface TimelineRunObservation {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly runId: RunId | null;
}

export function observeTimelineRun(
  previous: TimelineRunObservation | null,
  input: TimelineRunObservation & {
    readonly queued: boolean;
    readonly messageId: MessageId | null;
  },
): { observation: TimelineRunObservation; anchorMessageId: MessageId | null } {
  const observation = {
    threadKey: input.threadKey,
    hydrated: input.hydrated,
    runId: input.queued ? null : input.runId,
  };
  if (previous?.threadKey !== input.threadKey || !previous.hydrated) {
    return { observation, anchorMessageId: null };
  }
  if (
    !input.hydrated ||
    input.runId === null ||
    input.queued ||
    previous.runId === input.runId ||
    input.messageId === null
  ) {
    return { observation: previous, anchorMessageId: null };
  }
  return { observation, anchorMessageId: input.messageId };
}

// Match the titlebar fade inset so draft promotion preserves the first row's position.
export const CHAT_TIMELINE_ANCHOR_OFFSET = 24;

export type TimelineScrollMode = "following-end" | "anchoring-new-turn" | "free-scrolling";

interface TimelineListMeasurementState {
  readonly data: readonly unknown[];
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}

function getRowBottom(state: TimelineListMeasurementState, index: number): number | null {
  const top = state.positionAtIndex(index);
  const height = state.sizeAtIndex(index);
  if (
    typeof top !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(top) ||
    !Number.isFinite(height)
  ) {
    return null;
  }

  return top + Math.max(1, height);
}

/**
 * The list's own content length includes the composer inset spacer, so this
 * measures from the last row instead. Unknown row positions or an unmeasured
 * viewport counts as fitting.
 */
export function timelineContentOverflowsViewport(
  state: TimelineListMeasurementState | undefined,
  input: { readonly composerInset: number; readonly anchorOffset: number },
): boolean {
  if (!state || !state.data || state.data.length === 0) {
    return false;
  }
  const scrollLength = state.scrollLength;
  if (typeof scrollLength !== "number" || !Number.isFinite(scrollLength) || scrollLength <= 0) {
    return false;
  }
  const lastIndex = state.data.length - 1;
  // Overflow can use an unmeasured tail's lower bound.
  const lastTop = state.positionAtIndex(lastIndex);
  const lastBottom =
    getRowBottom(state, lastIndex) ??
    (typeof lastTop === "number" && Number.isFinite(lastTop) ? lastTop + 1 : null);
  if (lastBottom === null) {
    return false;
  }
  const visibleScrollLength = Math.max(0, scrollLength - input.composerInset - input.anchorOffset);
  return lastBottom > visibleScrollLength;
}

export function resolveDisclosureRevealScrollDelta({
  rowTop,
  rowBottom,
  viewportTop,
  viewportBottom,
  composerOverlayHeight,
  anchorOffset,
}: {
  readonly rowTop: number;
  readonly rowBottom: number;
  readonly viewportTop: number;
  readonly viewportBottom: number;
  readonly composerOverlayHeight: number;
  readonly anchorOffset: number;
}): number {
  const hiddenBelow = rowBottom - (viewportBottom - composerOverlayHeight);
  if (!(hiddenBelow > 0)) return 0;
  const roomAbove = rowTop - (viewportTop + anchorOffset);
  return Math.max(0, Math.min(hiddenBelow, roomAbove));
}

export interface RememberedTimelinePosition {
  readonly rowId: string;
  /** When the row was made, so a search for it knows how far back to load. */
  readonly rowCreatedAt?: string | undefined;
  /** The user message at or before the row; loading history through it brings the row along. */
  readonly throughEntryId?: string | undefined;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
  readonly atEnd: boolean;
  readonly disclosures?: {
    readonly runs: ReadonlySet<RunId>;
    readonly workGroups: ReadonlySet<string>;
    readonly attempts: ReadonlySet<RunAttemptId>;
    readonly workGroupState: {
      scrollPositions: Map<string, { readonly entryId: string; readonly offset: number }>;
      expandedEntries: Set<string>;
    };
  };
}

export function userMessageAtOrBefore(
  rows: ReadonlyArray<MessagesTimelineRow>,
  index: number,
): string | undefined {
  for (let at = index; at >= 0; at -= 1) {
    const row = rows[at];
    if (row?.kind === "message" && row.message.role === "user") return row.message.id;
  }
  return undefined;
}

const STORED_POSITIONS_KEY = "weave:timeline-positions:v1";
/** The places the reader left above the end; a thread left at its end opens there anyway. */
const StoredTimelinePositions = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      threadKey: Schema.String,
      rowId: Schema.String,
      rowCreatedAt: Schema.optional(Schema.String),
      throughEntryId: Schema.optional(Schema.String),
      offsetWithinRow: Schema.Finite,
      scrollOffset: Schema.Finite,
      runs: Schema.Array(RunId),
      workGroups: Schema.Array(Schema.String),
      attempts: Schema.Array(RunAttemptId),
      expandedEntries: Schema.Array(Schema.String),
    }),
  ),
);
const decodeStoredPositions = Schema.decodeUnknownOption(StoredTimelinePositions);
const encodeStoredPositions = Schema.encodeSync(StoredTimelinePositions);

export function readStoredTimelinePositions(
  value: string | null,
): Map<string, RememberedTimelinePosition> {
  return new Map(
    Option.getOrElse(decodeStoredPositions(value), () => []).map((stored) => [
      stored.threadKey,
      {
        rowId: stored.rowId,
        rowCreatedAt: stored.rowCreatedAt,
        throughEntryId: stored.throughEntryId,
        offsetWithinRow: stored.offsetWithinRow,
        scrollOffset: stored.scrollOffset,
        atEnd: false,
        disclosures: {
          runs: new Set(stored.runs),
          workGroups: new Set(stored.workGroups),
          attempts: new Set(stored.attempts),
          workGroupState: {
            scrollPositions: new Map(),
            expandedEntries: new Set(stored.expandedEntries),
          },
        },
      },
    ]),
  );
}

export function writeStoredTimelinePositions(
  positions: ReadonlyMap<string, RememberedTimelinePosition>,
): string {
  return encodeStoredPositions(
    [...positions].flatMap(([threadKey, { atEnd, disclosures, ...position }]) =>
      atEnd
        ? []
        : [
            {
              threadKey,
              rowId: position.rowId,
              ...(position.rowCreatedAt === undefined
                ? {}
                : { rowCreatedAt: position.rowCreatedAt }),
              ...(position.throughEntryId === undefined
                ? {}
                : { throughEntryId: position.throughEntryId }),
              offsetWithinRow: position.offsetWithinRow,
              scrollOffset: position.scrollOffset,
              runs: [...(disclosures?.runs ?? [])],
              workGroups: [...(disclosures?.workGroups ?? [])],
              attempts: [...(disclosures?.attempts ?? [])],
              expandedEntries: [...(disclosures?.workGroupState.expandedEntries ?? [])],
            },
          ],
    ),
  );
}

function storedPositionsOfThisTab(): string | null {
  try {
    return window.sessionStorage.getItem(STORED_POSITIONS_KEY);
  } catch {
    return null;
  }
}

const rememberedTimelinePositions =
  typeof window === "undefined"
    ? new Map<string, RememberedTimelinePosition>()
    : readStoredTimelinePositions(storedPositionsOfThisTab());

// Session storage keeps the places through a reload, and each tab keeps its own.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    try {
      window.sessionStorage.setItem(
        STORED_POSITIONS_KEY,
        writeStoredTimelinePositions(rememberedTimelinePositions),
      );
    } catch {
      // Without storage a reload opens threads at their end, as before.
    }
  });
}

export function readTimelinePosition(threadKey: string) {
  return rememberedTimelinePositions.get(threadKey);
}

/** Where a thread beside another one keeps its place, apart from its own place in the main chat. */
export function besideTimelinePositionKey(workspace: ScopedThreadRef, threadKey: string) {
  return JSON.stringify([scopedThreadKey(workspace), threadKey]);
}

/** Forgets how far up the reader left a thread that opens anew. What they unfolded stays open. */
export function openTimelineAtEnd(positionKey: string) {
  const position = rememberedTimelinePositions.get(positionKey);
  if (position && !position.atEnd)
    rememberedTimelinePositions.set(positionKey, { ...position, atEnd: true });
}

export function rememberTimelinePosition(
  threadKey: string,
  position: RememberedTimelinePosition,
  liveFollowEnabled: boolean,
) {
  rememberedTimelinePositions.delete(threadKey);
  rememberedTimelinePositions.set(threadKey, {
    ...position,
    atEnd: liveFollowEnabled || position.atEnd,
  });
  if (rememberedTimelinePositions.size > 100) {
    const oldest = rememberedTimelinePositions.keys().next().value;
    if (oldest !== undefined) rememberedTimelinePositions.delete(oldest);
  }
}
