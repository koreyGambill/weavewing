import type {
  MessageId,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  TurnOrigin,
} from "@weave/contracts";

export type MessageReaction = "ack";

/** Reads a leading reaction line or trailing tag, ignoring unsupported reaction kinds. */
export function parseAssistantReactions(text: string, knownIndexes?: ReadonlySet<number>) {
  const unchanged = () => ({ reactions: new Map<number, MessageReaction>(), body: text });
  if (text.trim() === "[quiet]") return { reactions: new Map<number, MessageReaction>(), body: "" };
  if (!text.includes("[react")) return unchanged();
  const matches = [...text.matchAll(/\[react[ \t]+([^\]\r\n]+)\]/g)];
  const match = matches[0];
  if (!match || matches.length !== 1) return unchanged();
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  const leadingLine = before.trim() === "" && /^[ \t]*(?:\r?\n|$)/.test(after);
  const trailingTag = after.trim() === "" && (before === "" || /\s$/.test(before));
  if (!leadingLine && !trailingTag) return unchanged();
  const reactions = new Map<number, MessageReaction>();
  const seen = new Set<number>();
  for (const token of match[1]!.trim().split(/[ \t]+/)) {
    const entry = /^(\d+):([a-z]+)$/.exec(token);
    if (!entry) return unchanged();
    const index = Number(entry[1]);
    if (!Number.isSafeInteger(index) || seen.has(index)) return unchanged();
    seen.add(index);
    if (
      entry[2] === "ack" &&
      index > 0 &&
      (knownIndexes === undefined || knownIndexes.has(index))
    ) {
      reactions.set(index, "ack");
    }
  }
  return {
    reactions,
    body: `${before}${after}`.trim(),
  };
}

/** Whether an assistant message contains only reactions, including an unfinished streaming tag. */
export function isReactionOnlyAssistantText(text: string, streaming = false): boolean {
  if (streaming && /^\s*\[(?:r|re|rea|reac|react(?:[ \t]+[^\]\r\n]*)?)?$/.test(text)) return true;
  const parsed = parseAssistantReactions(text);
  return text.trim().length > 0 && parsed.body.length === 0;
}

/** The run whose turn this run goes on with, after a context rewind or a restart of Weavewing. */
export const continuedRunId = (
  run: Pick<OrchestrationV2Run, "contextRewindOfRunId" | "restartContinuationOfRunId">,
) => run.contextRewindOfRunId ?? run.restartContinuationOfRunId;

/**
 * The messages a turn has read, in delivery order. Where a turn goes on in another run, the
 * messages of the runs before keep their numbers. Undefined when one of those runs is missing,
 * since a number could then name another message than the one the agent read.
 */
export function turnInputMessageIds<
  Run extends Pick<
    OrchestrationV2Run,
    | "id"
    | "userMessageId"
    | "inputMessageIds"
    | "contextRewindOfRunId"
    | "restartContinuationOfRunId"
  >,
>(run: Run, runs: ReadonlyArray<Run>): ReadonlyArray<MessageId> | undefined {
  const chain = [run];
  for (let source = continuedRunId(run); source !== undefined;) {
    const previous = runs.find(({ id }) => id === source);
    if (previous === undefined || chain.includes(previous)) return undefined;
    chain.unshift(previous);
    source = continuedRunId(previous);
  }
  return chain.flatMap(({ inputMessageIds, userMessageId }) =>
    inputMessageIds?.length ? inputMessageIds : [userMessageId],
  );
}

/**
 * Whether a numbered message joined the run while it worked and is not in the run's list. Older
 * versions dropped such messages from a finished run, although its agent had read them. One without
 * a number, such as the user's note on a declined request, shifts nothing.
 */
export const lacksSteeredMessage = (
  run: Pick<OrchestrationV2Run, "id" | "userMessageId" | "inputMessageIds">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
) =>
  items.some(
    (item) =>
      item.type === "user_message" &&
      item.runId === run.id &&
      (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer") &&
      item.messageId !== run.userMessageId &&
      !run.inputMessageIds?.includes(item.messageId) &&
      numberedTurnOrigins([item]).length > 0,
  );

/** The messages in order, or undefined when one is missing, which would shift later numbers. */
export function everyMessage<T>(
  ids: ReadonlyArray<MessageId>,
  read: (id: MessageId) => T | undefined,
): ReadonlyArray<T> | undefined {
  const messages = ids.flatMap((id) => read(id) ?? []);
  return messages.length === ids.length ? messages : undefined;
}

/**
 * The notice that a restart cut the turn. It has no number: nothing in it can be answered, and a
 * provider that resumes the turn by itself never receives it.
 */
export const isRestartNotice = (origin: TurnOrigin | null | undefined) =>
  origin?.kind === "system" && origin.event === "restart continuation";

/** Assigns rendered origins their turn-local indexes in delivery order. */
export function numberedTurnOrigins<
  T extends { readonly origin?: TurnOrigin | null | undefined; readonly text: string },
>(messages: readonly T[]) {
  return messages
    .filter(
      ({ origin, text }) =>
        origin != null &&
        origin.kind !== "user" &&
        !isRestartNotice(origin) &&
        !(
          origin.kind === "system" &&
          (origin.event === "command" || origin.event === "idle compaction") &&
          text.trim().toLowerCase() === "/compact"
        ),
    )
    .map((message, offset) => ({ message, index: offset + 1 }));
}
