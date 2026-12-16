import {
  ASSISTANT_CITATION_CONTEXT_LENGTH,
  ThreadFlag,
  ThreadWorkspaceError,
  THREAD_FLAG_COPY_MAX_LENGTH,
  THREAD_FLAGS_LIMIT,
  type IsoDateTime,
  type MessageId,
  type RunId,
  type SideChatAnchor,
  type ThreadUpdateFlagInput,
} from "@weave/contracts";
import * as Schema from "effect/Schema";

/**
 * A flag as its thread's workspace stores it. A written passage keeps `copy`, the passage as the
 * agent wrote it, so the flag still reads when the card that shows it never arrives. Only the
 * flag's source read returns the copy; {@link withoutCopy} is the flag every other response gets.
 */
export const StoredThreadFlag = Schema.Struct({
  ...ThreadFlag.fields,
  copy: Schema.optional(Schema.String.check(Schema.isMaxLength(THREAD_FLAG_COPY_MAX_LENGTH))),
});
export type StoredThreadFlag = typeof StoredThreadFlag.Type;

export const withoutCopy = ({ copy: _copy, ...flag }: StoredThreadFlag): ThreadFlag => flag;

const invalidFlag = (message: string) => new ThreadWorkspaceError({ code: "invalid", message });

export const missingFlag = (id: string) =>
  new ThreadWorkspaceError({ code: "not_found", message: `${id} does not exist in this thread.` });

export const missingFlagSource = (id: string) =>
  new ThreadWorkspaceError({
    code: "not_found",
    message: `The passage ${id} points to is no longer in this thread.`,
  });

/**
 * The one place `quote` occurs in `text`, as a citation anchor of `messageId`. Fails rather than
 * guess when the quote is missing or occurs more than once.
 */
export function quoteAnchor(
  messageId: MessageId,
  text: string,
  quote: string,
): SideChatAnchor | ThreadWorkspaceError {
  if (quote.trim().length === 0) return invalidFlag("Give a nonempty quote.");
  const start = text.indexOf(quote);
  if (start === -1)
    return invalidFlag(
      "That message does not contain the quote. Copy the passage exactly as the message has it.",
    );
  if (text.indexOf(quote, start + 1) !== -1)
    return invalidFlag(
      "The quote occurs more than once in that message. Quote enough to name one place.",
    );
  const end = start + quote.length;
  return {
    messageId,
    text: quote,
    start,
    end,
    prefix: text.slice(Math.max(0, start - ASSISTANT_CITATION_CONTEXT_LENGTH), start),
    suffix: text.slice(end, end + ASSISTANT_CITATION_CONTEXT_LENGTH),
  };
}

const sameSource = (a: ThreadFlag["source"], b: ThreadFlag["source"]) =>
  a.kind === "message" &&
  b.kind === "message" &&
  a.messageId === b.messageId &&
  a.anchor?.start === b.anchor?.start &&
  a.anchor?.end === b.anchor?.end;

/**
 * An existing flag a new one would repeat while the user has not dismissed it: the same message
 * or exact passage, or a written passage whose copy is `text`. A passage flag stored without a
 * copy repeats it only when `isRetry` recognizes it.
 */
export function repeatedFlag(
  flags: ReadonlyArray<StoredThreadFlag>,
  source: ThreadFlag["source"],
  text: string | undefined,
  isRetry: (flag: StoredThreadFlag) => boolean,
): StoredThreadFlag | undefined {
  return flags.find(
    (flag) =>
      flag.dismissedAt === undefined &&
      (source.kind === "passage"
        ? flag.source.kind === "passage" &&
          (flag.copy === undefined ? isRetry(flag) : flag.copy === text)
        : sameSource(flag.source, source)),
  );
}

export function addFlag<
  W extends {
    readonly flags?: ReadonlyArray<StoredThreadFlag> | undefined;
    readonly lastFlagRef?: number | undefined;
  },
>(
  workspace: W,
  input: Omit<StoredThreadFlag, "id">,
): { readonly flag: StoredThreadFlag; readonly workspace: W } | ThreadWorkspaceError {
  const flags = workspace.flags ?? [];
  if (flags.length >= THREAD_FLAGS_LIMIT)
    return invalidFlag(
      `This thread already holds ${THREAD_FLAGS_LIMIT} flags, the most one thread keeps, and dismissed flags still count. Leave this passage in your reply without a flag.`,
    );
  const lastFlagRef = (workspace.lastFlagRef ?? 0) + 1;
  const flag: StoredThreadFlag = { id: `F${lastFlagRef}`, ...input };
  return { flag, workspace: { ...workspace, lastFlagRef, flags: [...flags, flag] } };
}

/** The flag after the user's action; the same flag when the action changes nothing. */
export function updateFlag(
  flag: StoredThreadFlag,
  action: ThreadUpdateFlagInput["action"],
  at: IsoDateTime,
): StoredThreadFlag {
  const { receivedAt: _received, dismissedAt: _dismissed, ...rest } = flag;
  switch (action) {
    case "receive":
      return flag.receivedAt === undefined ? { ...flag, receivedAt: at } : flag;
    case "dismiss":
      return flag.dismissedAt === undefined ? { ...flag, dismissedAt: at } : flag;
    case "unreceive":
      if (flag.receivedAt === undefined) return flag;
      return flag.dismissedAt === undefined ? rest : { ...rest, dismissedAt: flag.dismissedAt };
    case "restore":
      if (flag.dismissedAt === undefined) return flag;
      return flag.receivedAt === undefined ? rest : { ...rest, receivedAt: flag.receivedAt };
  }
}

/**
 * The flags left once `runId` is rolled back: those it made go with the passages it wrote, and
 * with them every copy it kept.
 */
export function rollBackFlags(
  flags: ReadonlyArray<StoredThreadFlag>,
  runId: RunId,
): ReadonlyArray<StoredThreadFlag> {
  return flags.some((flag) => flag.runId === runId)
    ? flags.filter((flag) => flag.runId !== runId)
    : flags;
}
