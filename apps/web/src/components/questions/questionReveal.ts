import { toastManager } from "../ui/toast";

/**
 * Reveals `target`, or starts loading earlier turns to find it. False when it can do neither;
 * `notFound` runs once when a search it started ends without the target.
 */
type RevealListener = (target: string, notFound: () => void) => boolean;

interface RevealRequest {
  readonly target: string;
  readonly notFound: () => void;
}

// Keyed by scoped thread key: the panel asks, the thread's timeline scrolls its list.
const listeners = new Map<string, Set<RevealListener>>();
// A request no mounted timeline could serve yet, such as one whose chat tab is just opening.
const pending = new Map<string, RevealRequest>();

/**
 * Asks the timeline of `threadKey` to scroll to `target`, loading earlier turns when it is not
 * loaded yet, and runs `notFound` once when no open timeline can find it. "pending" means no
 * timeline is open yet, so the next one to mount serves the request.
 */
function requestQuestionReveal(
  threadKey: string,
  target: string,
  notFound: () => void,
): "handled" | "pending" {
  const current = listeners.get(threadKey);
  if (current === undefined || current.size === 0) {
    pending.set(threadKey, { target, notFound });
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
  for (const listener of current) handled = listener(target, reportOnce) || handled;
  if (!handled) reportOnce();
  return "handled";
}

/** Serves a request left pending for `threadKey`; true once a listener handled it. */
export function servePendingQuestionReveal(threadKey: string, listener: RevealListener): boolean {
  const request = pending.get(threadKey);
  if (request === undefined || !listener(request.target, request.notFound)) return false;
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
) {
  const onNotFound =
    openQuestions ??
    (() =>
      toastManager.add({
        type: "info",
        title: `${questionId} is not in the loaded part of the chat`,
        description: "Load earlier turns at the top of the chat, then try again.",
      }));
  if (requestQuestionReveal(threadKey, questionId, onNotFound) !== "pending") return;
  if (openQuestions !== undefined) {
    pending.delete(threadKey);
    openQuestions();
  }
}

const QA_REVEAL_PREFIX = "qa:";

/** The landing a reveal request asks for, or null for a question's request. */
export const qaRevealLandingId = (target: string) =>
  target.startsWith(QA_REVEAL_PREFIX) ? target.slice(QA_REVEAL_PREFIX.length) : null;

/** Scrolls the thread's chat to the landing holding a QA change's card. */
export function revealQaInChat(
  threadKey: string,
  item: { readonly ref: string; readonly key: string },
) {
  const landingId = item.key.slice(0, Math.max(0, item.key.indexOf("/")));
  requestQuestionReveal(threadKey, `${QA_REVEAL_PREFIX}${landingId}`, () =>
    toastManager.add({
      type: "info",
      title: `${item.ref} is not in the loaded part of the chat`,
      description: "Load earlier turns at the top of the chat, or open Evidence to find it.",
    }),
  );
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

export function parseAnswerReveal(target: string) {
  if (target.startsWith("tracked-message:"))
    return { kind: "message", id: target.slice("tracked-message:".length) } as const;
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
