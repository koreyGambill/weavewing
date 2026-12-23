import {
  DECLINE_ANSWER_LABELS,
  type DeclineAnswer,
  type DeclineQuestion,
} from "@weave/client-runtime/state/approval-guard";
import { useEffect } from "react";
import { create } from "zustand";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

interface OpenQuestion {
  readonly question: DeclineQuestion;
  readonly resolve: (answer: DeclineAnswer) => void;
}

const useOpenQuestion = create<{ readonly open: OpenQuestion | null }>(() => ({ open: null }));

function finish(answer: DeclineAnswer) {
  const { open } = useOpenQuestion.getState();
  useOpenQuestion.setState({ open: null });
  open?.resolve(answer);
}

/** Asks before a message declines waiting tool calls. Dismissing it answers `answer`. */
export function askBeforeDeclining(question: DeclineQuestion): Promise<DeclineAnswer> {
  finish("answer");
  return new Promise((resolve) => useOpenQuestion.setState({ open: { question, resolve } }));
}

export function ApprovalDeclineDialogHost() {
  const open = useOpenQuestion((state) => state.open);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- answers a question still open when the host unmounts, so its send does not hang
  useEffect(() => () => finish("answer"), []);
  const question = open?.question;
  return (
    <AlertDialog
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) finish("answer");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{question?.title}</AlertDialogTitle>
          <AlertDialogDescription>{question?.message}</AlertDialogDescription>
          <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto text-left">
            {question?.calls.map((call) => (
              <li key={call.id} className="flex min-w-0 flex-col gap-1">
                {question.calls.length > 1 ? (
                  <span className="text-xs text-muted-foreground">{call.action}</span>
                ) : null}
                {call.detail ? (
                  <code
                    aria-label={call.action}
                    className="block max-h-32 min-w-0 overflow-auto rounded-md border bg-muted px-2 py-1 whitespace-pre-wrap font-mono text-xs leading-5 text-foreground wrap-anywhere"
                  >
                    {call.detail}
                  </code>
                ) : null}
              </li>
            ))}
          </ul>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="destructive-outline" onClick={() => finish("decline")}>
            {DECLINE_ANSWER_LABELS.decline}
          </Button>
          {question?.canQueue ? (
            <Button variant="outline" onClick={() => finish("queue")}>
              {DECLINE_ANSWER_LABELS.queue}
            </Button>
          ) : null}
          <AlertDialogAction onClick={() => finish("answer")}>
            {DECLINE_ANSWER_LABELS.answer}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
