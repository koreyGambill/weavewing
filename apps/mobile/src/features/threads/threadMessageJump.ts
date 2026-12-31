import type { MessageId } from "@weave/contracts";

// A palette message result opens its thread at that message. The thread
// screen reads the request while it shows that thread, and finishes it once
// the feed is there or the message cannot be found. A request whose thread
// never showed lapses, so a later plain open does not jump, as on web.
const PENDING_JUMP_MS = 30_000;
let pending: {
  readonly threadKey: string;
  readonly messageId: MessageId;
  readonly at: number | null;
} | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function requestThreadMessageJump(threadKey: string, messageId: MessageId): void {
  pending = { threadKey, messageId, at: Date.now() };
  notify();
}

/** The message this thread should open at, if a palette pick asked for one. */
export function pendingThreadMessageJump(threadKey: string): MessageId | null {
  return pending?.threadKey === threadKey &&
    (pending.at === null || Date.now() - pending.at < PENDING_JUMP_MS)
    ? pending.messageId
    : null;
}

export function retainThreadMessageJump(threadKey: string): void {
  if (pending?.threadKey === threadKey) pending = { ...pending, at: null };
}

/** Ends the jump, or only the one to `landedId`, as another can have been asked for meanwhile. */
export function finishThreadMessageJump(threadKey: string, landedId?: MessageId | null): void {
  if (pending?.threadKey !== threadKey) return;
  if (landedId != null && pending.messageId !== landedId) return;
  pending = null;
  notify();
}

export function subscribeThreadMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
