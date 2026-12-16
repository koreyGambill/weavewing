import {
  ASSISTANT_CITATION_CONTEXT_LENGTH,
  ThreadWorkspaceError,
  THREAD_FLAGS_LIMIT,
  threadFlagState,
  type IsoDateTime,
  type MessageId,
  type RunId,
  type SideChatAnchor,
  type ThreadFlag,
  type ThreadUpdateFlagInput,
  type ThreadWorkspace,
} from "@weave/contracts";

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
 * An existing flag a new one would repeat: the same message or exact passage, or a written
 * passage `isRetry` recognizes, while the user has not dismissed it.
 */
export function repeatedFlag(
  flags: ReadonlyArray<ThreadFlag>,
  source: ThreadFlag["source"],
  isRetry: (flag: ThreadFlag) => boolean,
): ThreadFlag | undefined {
  return flags.find(
    (flag) =>
      flag.dismissedAt === undefined &&
      (source.kind === "passage"
        ? flag.source.kind === "passage" && isRetry(flag)
        : sameSource(flag.source, source)),
  );
}

export function addFlag(
  workspace: ThreadWorkspace,
  input: Omit<ThreadFlag, "id">,
): { readonly flag: ThreadFlag; readonly workspace: ThreadWorkspace } | ThreadWorkspaceError {
  const flags = workspace.flags ?? [];
  if (flags.length >= THREAD_FLAGS_LIMIT)
    return invalidFlag(
      `This thread already holds ${THREAD_FLAGS_LIMIT} flags, the most one thread keeps, and dismissed flags still count. Leave this passage in your reply without a flag.`,
    );
  const lastFlagRef = (workspace.lastFlagRef ?? 0) + 1;
  const flag: ThreadFlag = { id: `F${lastFlagRef}`, ...input };
  return { flag, workspace: { ...workspace, lastFlagRef, flags: [...flags, flag] } };
}

/** The flag after the user's action; the same flag when the action changes nothing. */
export function updateFlag(
  flag: ThreadFlag,
  action: ThreadUpdateFlagInput["action"],
  at: IsoDateTime,
): ThreadFlag {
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
 * The flags left once `runId` has ended: an open passage it flagged stays only when its call
 * finished and showed it, one of `shown`, because a call cut short showed the user nothing.
 */
export function settleRunFlags(
  flags: ReadonlyArray<ThreadFlag>,
  runId: RunId,
  shown: ReadonlySet<string>,
): ReadonlyArray<ThreadFlag> {
  const kept = flags.filter((flag) => !unshownPassage(flag, runId, shown));
  return kept.length === flags.length ? flags : kept;
}

/** Whether `runId` flagged an open passage that only its finished calls, `shown`, can confirm. */
export const unshownPassage = (
  flag: ThreadFlag,
  runId: RunId,
  shown: ReadonlySet<string> = new Set(),
) =>
  flag.runId === runId &&
  flag.source.kind === "passage" &&
  threadFlagState(flag) === "open" &&
  !shown.has(flag.id);

/** The flags left once `runId` is rolled back: those it made go with the passages it wrote. */
export function rollBackFlags(
  flags: ReadonlyArray<ThreadFlag>,
  runId: RunId,
): ReadonlyArray<ThreadFlag> {
  return flags.some((flag) => flag.runId === runId)
    ? flags.filter((flag) => flag.runId !== runId)
    : flags;
}
