import type { ThreadQuestionSnoozeWake } from "@weave/contracts";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { threadQuestionSnoozeLabel } from "@weave/client-runtime/state/thread-question-card";

import { useNowMinute } from "../../hooks/useNowMinute";

/** A snoozed question's wake line, re-read each minute so a distant timed wake shows its date. */
export function QuestionSnoozeLabel(props: {
  readonly wake: ThreadQuestionSnoozeWake | undefined;
  readonly turnsLeft?: number | null;
}) {
  const now = minuteTickMs(useNowMinute());
  return threadQuestionSnoozeLabel(props.wake, props.turnsLeft ?? null, now);
}
