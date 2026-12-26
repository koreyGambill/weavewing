import type { MessageId, OrchestrationV2Run, TurnOrigin } from "@weave/contracts";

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

/**
 * The messages a turn has read, in delivery order. A turn goes on in a new run after its agent
 * rewinds its context, and the messages of the runs before keep their numbers there.
 */
export function turnInputMessageIds<
  Run extends Pick<
    OrchestrationV2Run,
    "id" | "userMessageId" | "inputMessageIds" | "contextRewindOfRunId"
  >,
>(run: Run, runs: ReadonlyArray<Run>): ReadonlyArray<MessageId> {
  const chain = [run];
  for (let source = run.contextRewindOfRunId; source !== undefined;) {
    const previous = runs.find(({ id }) => id === source);
    if (previous === undefined || chain.includes(previous)) break;
    chain.unshift(previous);
    source = previous.contextRewindOfRunId;
  }
  return chain.flatMap(({ inputMessageIds, userMessageId }) =>
    inputMessageIds?.length ? inputMessageIds : [userMessageId],
  );
}

/** Assigns rendered origins their turn-local indexes in delivery order. */
export function numberedTurnOrigins<
  T extends { readonly origin?: TurnOrigin | null | undefined; readonly text: string },
>(messages: readonly T[]) {
  return messages
    .filter(
      ({ origin, text }) =>
        origin != null &&
        origin.kind !== "user" &&
        !(
          origin.kind === "system" &&
          (origin.event === "command" || origin.event === "idle compaction") &&
          text.trim().toLowerCase() === "/compact"
        ),
    )
    .map((message, offset) => ({ message, index: offset + 1 }));
}
