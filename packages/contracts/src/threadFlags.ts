import * as Schema from "effect/Schema";

import { SideChatAnchor } from "./assistantCitations.ts";
import { IsoDateTime, MessageId, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GroupId } from "./groups.ts";

export const ThreadFlagId = Schema.String.check(Schema.isPattern(/^F[1-9]\d{0,8}$/));
const THREAD_FLAG_REASON_MAX_LENGTH = 200;
export const ThreadFlagReason = TrimmedNonEmptyString.check(
  Schema.isMaxLength(THREAD_FLAG_REASON_MAX_LENGTH),
  Schema.isPattern(/^[^\r\n]+$/),
);
/** The most flags one thread keeps, so its workspace and mirror stay small. */
export const THREAD_FLAGS_LIMIT = 100;
/** The longest written passage a flag keeps a copy of, as long as `send_to_user` shows. */
export const THREAD_FLAG_COPY_MAX_LENGTH = 4_000;

/**
 * Where a flagged passage lives. `passage` is text the agent wrote with the flag, shown as that
 * tool call's card. `message` is an assistant message already in the thread, all of it or the one
 * exact passage in `anchor`.
 */
export const ThreadFlagSource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("passage") }),
  Schema.Struct({
    kind: Schema.Literal("message"),
    messageId: MessageId,
    anchor: Schema.optional(SideChatAnchor),
  }),
]);
export type ThreadFlagSource = typeof ThreadFlagSource.Type;

/**
 * A passage an agent flagged for the user to come back to, such as a reply ready to forward. It
 * asks nothing of the user: receiving it starts no turn, and only the user changes its state.
 */
export const ThreadFlag = Schema.Struct({
  id: ThreadFlagId,
  reason: ThreadFlagReason,
  source: ThreadFlagSource,
  /** The goal or initiative the agent said this falls under; checked when set. */
  targetGroupId: Schema.optional(GroupId),
  createdAt: IsoDateTime,
  /** The run that flagged it; rolling that run back removes the flag. */
  runId: Schema.NullOr(RunId),
  /** When the user chose Got it. */
  receivedAt: Schema.optional(IsoDateTime),
  /** When the user dismissed it; restoring clears it. */
  dismissedAt: Schema.optional(IsoDateTime),
});
export type ThreadFlag = typeof ThreadFlag.Type;

const threadFlagState = (
  flag: Pick<ThreadFlag, "receivedAt" | "dismissedAt">,
): ThreadFlagWaitingRow["state"] =>
  flag.dismissedAt !== undefined
    ? "dismissed"
    : flag.receivedAt !== undefined
      ? "received"
      : "open";

/** A flag as the thread's mirror lists it, so Collaboration needs no read of the workspace. */
export const ThreadFlagWaitingRow = Schema.Struct({
  ref: ThreadFlagId,
  reason: Schema.String,
  state: Schema.Literals(["open", "received", "dismissed"]),
  since: IsoDateTime,
  targetGroupId: Schema.optional(GroupId),
});
export type ThreadFlagWaitingRow = typeof ThreadFlagWaitingRow.Type;

export const ThreadUpdateFlagInput = Schema.Struct({
  threadId: ThreadId,
  id: ThreadFlagId,
  action: Schema.Literals(["receive", "unreceive", "dismiss", "restore"]),
});
export type ThreadUpdateFlagInput = typeof ThreadUpdateFlagInput.Type;

export const ThreadFlagSourceInput = Schema.Struct({
  threadId: ThreadId,
  id: ThreadFlagId,
  /**
   * The client can show a written passage from the copy kept when it was flagged, for when the
   * card that shows it is not in the thread. Without it such a flag reads as `not_found`.
   */
  acceptCopy: Schema.optional(Schema.Boolean),
});
export type ThreadFlagSourceInput = typeof ThreadFlagSourceInput.Type;

/**
 * A flag with where its passage is now: `messageId` names the assistant message or, for a
 * written passage, the tool call that shows it, which citations and bookmarks both accept.
 */
export const ThreadFlagSourceFound = Schema.Struct({
  flag: ThreadFlag,
  messageId: MessageId,
  text: Schema.String,
  anchor: Schema.optional(SideChatAnchor),
});
export type ThreadFlagSourceFound = typeof ThreadFlagSourceFound.Type;

/**
 * A written passage read from the copy kept when it was flagged, because the card that shows it
 * is not in the thread: its call was cut short, has not finished, or its provider records no
 * card. It has no place in the thread to open or mark.
 */
const ThreadFlagSourceCopy = Schema.Struct({
  flag: ThreadFlag,
  text: Schema.String,
  fromCopy: Schema.Literal(true),
});

export const ThreadFlagSourceResult = Schema.Union([ThreadFlagSourceFound, ThreadFlagSourceCopy]);
export type ThreadFlagSourceResult = typeof ThreadFlagSourceResult.Type;

/** The most flags a thread's mirror lists; open ones come first. */
export const THREAD_FLAG_ROWS_LIMIT = 30;

/** One flag as its mirror row. */
export const threadFlagWaitingRow = (flag: ThreadFlag): ThreadFlagWaitingRow => ({
  ref: flag.id,
  reason: flag.reason,
  state: threadFlagState(flag),
  since: flag.createdAt,
  ...(flag.targetGroupId === undefined ? {} : { targetGroupId: flag.targetGroupId }),
});

/** A thread's flags as mirror rows: open ones first, then the newest, capped. */
export const threadFlagWaitingRows = (
  flags: ReadonlyArray<ThreadFlag>,
): ReadonlyArray<ThreadFlagWaitingRow> =>
  flags
    .map(threadFlagWaitingRow)
    .reverse()
    .sort((a, b) => Number(b.state === "open") - Number(a.state === "open"))
    .slice(0, THREAD_FLAG_ROWS_LIMIT);

export const sameWaitingFlags = (
  a: ReadonlyArray<ThreadFlagWaitingRow>,
  b: ReadonlyArray<ThreadFlagWaitingRow>,
): boolean =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index];
    return (
      row.ref === other?.ref &&
      row.reason === other.reason &&
      row.state === other.state &&
      row.since === other.since &&
      row.targetGroupId === other.targetGroupId
    );
  });
