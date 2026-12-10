import {
  type EnvironmentId,
  type OrchestrationV2AppThread,
  THREAD_ORIGIN_PARENT_TITLE_MAX_LENGTH,
  type ThreadId,
  type ThreadTurnOrigin,
} from "@weave/contracts";
import * as Effect from "effect/Effect";

type SenderParent = NonNullable<(typeof ThreadTurnOrigin.Type)["parent"]>;

/** Shortens a title to what the origin schema accepts, without splitting a character. */
function boundedTitle(title: string): string {
  if (title.length <= THREAD_ORIGIN_PARENT_TITLE_MAX_LENGTH) return title;
  let bounded = "";
  for (const character of title) {
    if (bounded.length + character.length > THREAD_ORIGIN_PARENT_TITLE_MAX_LENGTH - 1) break;
    bounded += character;
  }
  return `${bounded}…`;
}

/**
 * The thread a subagent or delegated sender works for, so the receiver can tell it from a lead.
 * Nothing when the sender has no parent, or its parent is the receiver.
 */
export const senderParent = Effect.fn("senderParent")(function* <E, R>(input: {
  readonly sender: Pick<OrchestrationV2AppThread, "lineage" | "delegatedFrom">;
  /** Where the sender lives. */
  readonly environmentId: EnvironmentId;
  readonly receiver: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly titleOf: (threadId: ThreadId) => Effect.Effect<string | null, E, R>;
}) {
  const { sender, environmentId, receiver } = input;
  const isReceiver = (parent: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => parent.environmentId === receiver.environmentId && parent.threadId === receiver.threadId;
  if (sender.delegatedFrom != null) {
    const { threadId, environmentId: parentEnvironmentId, title } = sender.delegatedFrom;
    return isReceiver({ environmentId: parentEnvironmentId, threadId })
      ? undefined
      : ({
          threadId,
          environmentId: parentEnvironmentId,
          title: boundedTitle(title),
        } satisfies SenderParent);
  }
  const parentThreadId = sender.lineage.parentThreadId;
  if (sender.lineage.relationshipToParent !== "subagent" || parentThreadId === null)
    return undefined;
  if (isReceiver({ environmentId, threadId: parentThreadId })) return undefined;
  const title = yield* input.titleOf(parentThreadId);
  return title === null
    ? undefined
    : ({
        threadId: parentThreadId,
        environmentId,
        title: boundedTitle(title),
      } satisfies SenderParent);
});
