import {
  DECLINE_ANSWER_LABELS,
  type DeclineAnswer,
  type DeclineQuestion,
} from "@weave/client-runtime/state/approval-guard";

import * as Dialog from "../../components/ui/Dialog";

// Native alerts do not scroll, so a long command would push the buttons off a small screen.
const DETAIL_LIMIT = 240;

/** Asks before a message declines waiting tool calls. Dismissing it answers `answer`. */
export function askBeforeDeclining(question: DeclineQuestion): Promise<DeclineAnswer> {
  const calls = question.calls.map(({ action, detail }) => {
    const text =
      detail !== undefined && detail.length > DETAIL_LIMIT
        ? `${detail.slice(0, DETAIL_LIMIT - 1)}…`
        : detail;
    if (question.calls.length === 1) return text ?? "";
    return text ? `${action}: ${text}` : action;
  });
  return new Promise((resolve) => {
    Dialog.alert(
      question.title,
      [question.message, ...calls].filter((line) => line !== "").join("\n\n"),
      [
        {
          text: DECLINE_ANSWER_LABELS.answer,
          style: "cancel",
          onPress: () => resolve("answer"),
        },
        ...(question.canQueue
          ? [{ text: DECLINE_ANSWER_LABELS.queue, onPress: () => resolve("queue") }]
          : []),
        {
          text: DECLINE_ANSWER_LABELS.decline,
          style: "destructive",
          onPress: () => resolve("decline"),
        },
      ],
      { cancelable: true, onDismiss: () => resolve("answer") },
    );
  });
}
