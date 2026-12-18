import { threadQuestionReplaced } from "@weave/client-runtime/state/thread-questions";
import type { ScopedThreadRef } from "@weave/contracts";
import type { Ref } from "react";

import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { DesignGroupCard } from "./DesignGroupCard";
import { questionRowUnits } from "@weave/client-runtime/design-groups";
import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { threadQuestionElementId } from "./questionReveal";
import { useDockedToolClearanceRef } from "../dockedToolClearance";

/**
 * The cards of the questions one `question_ask` or `design_ask` call created, where the agent
 * asked them; a stored design group's choices share one card.
 */
export function ThreadQuestionsTimelineRow({
  ref,
  threadRef,
  questionIds,
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly threadRef: ScopedThreadRef;
  readonly questionIds: ReadonlyArray<string>;
}) {
  const { workspace, sentNotes, error } = useThreadQuestionsWorkspace(threadRef, true);
  const dockedToolClearanceRef = useDockedToolClearanceRef();
  const units = questionRowUnits(questionIds, workspace ?? null);
  if (units.length === 0) return null;
  return (
    <div ref={dockedToolClearanceRef} className="docked-tool-clearance docked-tool-gap">
      <div ref={ref} className="flex min-w-0 flex-col gap-2 rounded-lg px-1 py-0.5">
        {units.map((unit) =>
          unit.kind === "design" && workspace != null ? (
            <DesignGroupCard
              key={`group:${unit.id}`}
              threadRef={threadRef}
              workspace={workspace}
              group={unit.group}
              questions={unit.questions}
              sentNotes={sentNotes}
              inTimeline
            />
          ) : unit.kind === "question" ? (
            <ThreadQuestionCard
              key={unit.question.id}
              question={unit.question}
              threadRef={threadRef}
              correction={unit.correction}
              replaces={threadQuestionReplaced(workspace?.questions ?? [], unit.id)}
              sentNotes={sentNotes.filter((entry) => entry.questionId === unit.question.id)}
              inTimeline
            />
          ) : (
            <p
              key={unit.id}
              id={threadQuestionElementId(unit.id)}
              role="status"
              className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground"
            >
              {workspace == null
                ? (error ?? `Loading ${unit.id}…`)
                : `${unit.id} is no longer available.`}
            </p>
          ),
        )}
      </div>
    </div>
  );
}
