import { waitingRowKey } from "@weave/client-runtime/design-groups";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

import { setPanelThreadScope, usePanelThreadScopes } from "../../panelThreadScope";
import { readThreadShell } from "../../state/entities";
import { stackedThreadToast } from "../ui/toastHelpers";
import { toastManager } from "../ui/toast";
import { openThreadQuestions } from "./openThreadQuestions";
import { onAnswersSent } from "./sentAnswers";

/**
 * Says that a message was refused because another one, often from the user's other window, already
 * carries these answers. `restLeft` when the message held more, which is still to be sent.
 */
export function noticeAnswersAlreadySent(
  thread: ScopedThreadRef,
  questionIds: ReadonlyArray<string>,
  restLeft: boolean,
) {
  const shell = readThreadShell(thread);
  const refs = questionIds.map(
    (id) =>
      shell?.waiting?.find((entry) => entry.kind === "question" && entry.key === id)?.ref ?? id,
  );
  toastManager.add(
    stackedThreadToast({
      type: restLeft ? "warning" : "info",
      title: `${refs.length === 1 ? "Your answer" : "Your answers"} to ${refs.join(", ")} ${refs.length === 1 ? "is" : "are"} already in another message`,
      description: `${shell?.title ?? "Its thread"}: maybe you sent ${refs.length === 1 ? "it" : "them"} from another window.${restLeft ? " The rest of your message was not sent. It is still here for you to send." : ""}`,
      ...(restLeft ? { timeout: 0 } : {}),
    }),
  );
}

/**
 * Says that a message with answers did not go out, wherever the user is by now: the panel has
 * opened the next question by then, often in another thread. It stays until the user closes it or
 * sends one of the answers, and leads back to the first.
 */
export function noticeAnswersNotSent(
  thread: ScopedThreadRef,
  questionIds: ReadonlySet<string>,
  reason: string,
  goToThread: () => void,
) {
  const [first] = questionIds;
  if (first === undefined) return;
  const shell = readThreadShell(thread);
  const item = shell?.waiting?.find((entry) => entry.kind === "question" && entry.key === first);
  const stop = onAnswersSent((sentIn, sent) => {
    if (
      scopedThreadKey(sentIn) === scopedThreadKey(thread) &&
      [...questionIds].some((id) => sent.has(id))
    )
      toastManager.close(toastId);
  });
  const toastId = toastManager.add({
    ...stackedThreadToast({
      type: "error",
      title:
        questionIds.size === 1
          ? `Your answer to ${item?.ref ?? first} was not sent`
          : `Your ${questionIds.size} answers were not sent`,
      description: `${shell?.title ?? "Its thread"}: ${reason}`,
      timeout: 0,
      actionProps: {
        children: questionIds.size === 1 ? "Show answer" : "Show answers",
        onClick: () => {
          const listed = usePanelThreadScopes.getState().questions;
          goToThread();
          openThreadQuestions(thread, true, {
            tab: "questions",
            key: waitingRowKey(scopedThreadKey(thread), "questions", item ?? { key: first }),
            questionId: first,
          });
          // A user working through every thread's questions keeps that list, and the place in it.
          if (listed.kind === "all") setPanelThreadScope("questions", listed);
          toastManager.close(toastId);
        },
      },
    }),
    onClose: stop,
  });
}
