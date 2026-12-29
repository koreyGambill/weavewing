import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import type { AnsweredApproval } from "@weave/contracts";

import { bringChatForward } from "../../lib/sideChatPane";
import { toastManager } from "../ui/toast";

/**
 * Reveals `target`, or starts loading earlier turns to find it. False when it can do neither;
 * `notFound` runs once when a search it started ends without the target. Without `search` it loads
 * nothing: a target that is not loaded is not found.
 */
type RevealListener = (target: string, notFound: () => void, search: boolean) => boolean;

interface RevealRequest {
  readonly target: string;
  readonly notFound: () => void;
  readonly search: boolean;
}

// Keyed by scoped thread key: the panel asks, the thread's timeline scrolls its list.
const listeners = new Map<string, Set<RevealListener>>();
// A request no mounted timeline could serve yet, such as one whose chat tab is just opening.
const pending = new Map<string, RevealRequest>();

/**
 * Asks the timeline of `threadKey` to scroll to `target`, loading earlier turns when it is not
 * loaded yet, and runs `notFound` once when no open timeline can find it. "pending" means no
 * timeline is open yet, so the next one to mount serves the request. Pass `search` false when
 * `notFound` shows the target at once, so nobody waits for the turns in between.
 */
export function requestQuestionReveal(
  threadKey: string,
  target: string,
  notFound: () => void,
  search = true,
): "handled" | "pending" {
  const threadRef = parseScopedThreadKey(threadKey);
  if (threadRef) bringChatForward(threadRef);
  const current = listeners.get(threadKey);
  if (current === undefined || current.size === 0) {
    pending.set(threadKey, { target, notFound, search });
    return "pending";
  }
  pending.delete(threadKey);
  let reported = false;
  const reportOnce = () => {
    if (reported) return;
    reported = true;
    notFound();
  };
  let handled = false;
  for (const listener of current) handled = listener(target, reportOnce, search) || handled;
  if (!handled && (approvalRevealId(target) ?? answeredApprovalReveal(target)) !== null) {
    // The chat only declines an approval whose card is still on its way.
    pending.set(threadKey, { target, notFound, search });
    return "pending";
  }
  if (!handled) reportOnce();
  return "handled";
}

/** Ends a request for `target` that no timeline has served, such as one whose chat cannot load. */
export function endPendingQuestionReveal(threadKey: string, target: string) {
  const request = pending.get(threadKey);
  if (request?.target !== target) return;
  pending.delete(threadKey);
  request.notFound();
}

/** Serves a request left pending for `threadKey`; true once a listener handled it. */
export function servePendingQuestionReveal(threadKey: string, listener: RevealListener): boolean {
  const request = pending.get(threadKey);
  if (request === undefined) return false;
  if (!listener(request.target, request.notFound, request.search)) {
    if (/^Q[1-9][0-9]*$/.test(request.target)) {
      pending.delete(threadKey);
      request.notFound();
    }
    return false;
  }
  pending.delete(threadKey);
  return true;
}

export function subscribeQuestionReveal(threadKey: string, listener: RevealListener) {
  const current = listeners.get(threadKey) ?? new Set();
  current.add(listener);
  listeners.set(threadKey, current);
  return () => {
    current.delete(listener);
    if (current.size === 0) listeners.delete(threadKey);
  };
}

export const threadQuestionElementId = (questionId: string) => `thread-question-${questionId}`;

/**
 * Scrolls the thread's chat to a question's card. When the chat cannot show the card (for example,
 * a question carried over by a thread handoff whose asking turn is not in the timeline), runs
 * `openQuestions` when provided instead of showing a toast; if no chat is open yet and
 * `openQuestions` is provided, opens Questions immediately and leaves no request behind.
 */
export function revealQuestionInChat(
  threadKey: string,
  questionId: string,
  openQuestions?: () => void,
  search = true,
) {
  const onNotFound =
    openQuestions ??
    (() =>
      toastManager.add({
        type: "info",
        title: `${questionId} is not in the loaded part of the chat`,
        description: "Select Load earlier at the top of the chat, then try again.",
      }));
  if (requestQuestionReveal(threadKey, questionId, onNotFound, search) !== "pending") return;
  if (openQuestions !== undefined) {
    pending.delete(threadKey);
    openQuestions();
  }
}

const TASK_REVEAL_PREFIX = "task:";

/** The task ref a reveal request asks for, or null for another kind's request. */
export const taskRevealRef = (target: string) =>
  target.startsWith(TASK_REVEAL_PREFIX) ? target.slice(TASK_REVEAL_PREFIX.length) : null;

export const threadTaskElementId = (ref: string) => `thread-task-${ref}`;

/**
 * Scrolls the thread's chat to a user task's card. A task whose card no open chat can show now,
 * such as one the user added in Checklist, opens Checklist instead, and leaves no request behind.
 */
export function revealTaskInChat(threadKey: string, ref: string, openChecklist: () => void) {
  if (requestQuestionReveal(threadKey, `${TASK_REVEAL_PREFIX}${ref}`, openChecklist) !== "pending")
    return;
  pending.delete(threadKey);
  openChecklist();
}

const APPROVAL_REVEAL_PREFIX = "approval:";

/** The request a reveal asks the chat to show as its approval card, or null for another kind. */
export const approvalRevealId = (target: string) =>
  target.startsWith(APPROVAL_REVEAL_PREFIX) ? target.slice(APPROVAL_REVEAL_PREFIX.length) : null;

export const pendingApprovalElementId = (requestId: string) => `pending-approval-${requestId}`;

/** Scrolls the thread's chat to one waiting approval, once the chat is open. */
export function revealApprovalInChat(threadKey: string, requestId: string) {
  requestQuestionReveal(threadKey, `${APPROVAL_REVEAL_PREFIX}${requestId}`, () =>
    toastManager.add({ type: "info", title: "This approval is no longer waiting" }),
  );
}

const ANSWERED_APPROVAL_REVEAL_PREFIX = "answered-approval:";

type AnsweredApprovalPlace = Pick<AnsweredApproval, "requestId" | "runId" | "itemId">;

/** The answered approval a reveal asks for, with its turn, or null for another kind. */
export const answeredApprovalReveal = (target: string) =>
  target.startsWith(ANSWERED_APPROVAL_REVEAL_PREFIX)
    ? (JSON.parse(target.slice(ANSWERED_APPROVAL_REVEAL_PREFIX.length)) as AnsweredApprovalPlace)
    : null;

/** Scrolls the thread's chat to an approval that no longer waits, opening its turn when folded. */
export function revealAnsweredApprovalInChat(
  threadKey: string,
  { requestId, runId, itemId }: AnsweredApprovalPlace,
) {
  const target = JSON.stringify({ requestId, runId, itemId });
  requestQuestionReveal(threadKey, `${ANSWERED_APPROVAL_REVEAL_PREFIX}${target}`, () =>
    toastManager.add({
      type: "info",
      title: "The chat does not show this approval",
      description: "Its turn may have been rewound, or tool calls are hidden in Settings.",
    }),
  );
}

export function parseAnswerReveal(target: string) {
  const page = /^page:(.+)$/s.exec(target);
  if (page) return { kind: "page", id: page[1]! } as const;
  const message = /^tracked-message:(.+)$/s.exec(target);
  if (message) return { kind: "message", id: message[1]! } as const;
  const answer = /^answer:(A[1-9][0-9]*):([1-9][0-9]*)$/.exec(target);
  return answer ? ({ kind: "answer", id: answer[1]!, n: Number(answer[2]) } as const) : null;
}

export function revealAnswerInChat(threadKey: string, id: string, revision: number) {
  requestQuestionReveal(threadKey, `answer:${id}:${revision}`, () =>
    toastManager.add({
      type: "info",
      title: `${id}'s answer is not in the loaded part of the chat`,
    }),
  );
}

export function revealTrackedMessageInChat(threadKey: string, messageId: string) {
  requestQuestionReveal(threadKey, `tracked-message:${messageId}`, () =>
    toastManager.add({ type: "info", title: "This message is not in the loaded part of the chat" }),
  );
}

/** Scrolls the thread's chat to the page shown with `html_render` whose attachment is `attachmentId`. */
export function revealPageInChat(threadKey: string, attachmentId: string, title: string) {
  requestQuestionReveal(threadKey, `page:${attachmentId}`, () =>
    toastManager.add({ type: "info", title: `${title} is not in the loaded part of the chat` }),
  );
}
