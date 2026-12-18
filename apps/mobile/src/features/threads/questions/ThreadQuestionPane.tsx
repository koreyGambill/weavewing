import { threadDesignGroup } from "@weave/contracts";

import { AppText as Text } from "../../../components/ui/AppText";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { DesignGroupCard } from "./DesignGroupCard";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

/**
 * One agent question's card, as opened from a waiting row, or its design group's card for a
 * choice of one, or why it has none. `onDone` runs once Answer all puts a group's answers in the
 * composer; a single question's Add to message stays on the card.
 */
export function ThreadQuestionPane(props: {
  readonly threadRef: QuestionThreadRef;
  readonly questionId: string;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  readonly onDone: () => void;
}) {
  const enabled = useWaitingCardsEnabled(props.threadRef.environmentId);
  const { workspace, error } = useThreadQuestionsWorkspace(props.threadRef);
  const question = workspace?.questions.find((entry) => entry.id === props.questionId);
  const note =
    enabled === false
      ? "Waiting cards are off for this environment."
      : error !== null
        ? `Could not load the question: ${error}`
        : workspace == null
          ? "Loading…"
          : question !== undefined
            ? null
            : "This question is no longer in the thread.";
  if (note !== null || workspace == null)
    return <Text className="px-1 font-sans text-sm text-foreground-secondary">{note}</Text>;
  // A group unknown here, as after a handoff, or a choice that left it shows as a plain question.
  const design =
    question?.design === undefined
      ? undefined
      : threadDesignGroup(workspace, question.design.groupId);
  if (design !== undefined && design.questions.some((entry) => entry.id === props.questionId))
    return (
      <DesignGroupCard
        threadRef={props.threadRef}
        workspace={workspace}
        group={design.group}
        questions={design.questions}
        workspaceRoot={props.workspaceRoot}
        composerActionsDisabled={props.composerActionsDisabled}
        onAddedToComposer={props.onDone}
        onRevealCorrectionSource={props.onDone}
      />
    );
  return (
    <ThreadQuestionCard
      threadRef={props.threadRef}
      questionId={props.questionId}
      onRevealCorrectionSource={props.onDone}
      workspaceRoot={props.workspaceRoot}
      composerActionsDisabled={props.composerActionsDisabled}
    />
  );
}
