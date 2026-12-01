import {
  sectionThreadQuestions,
  THREAD_QUESTION_SECTIONS,
  type ThreadQuestionSection,
} from "@t3tools/client-runtime/state/thread-questions";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { useEnvironmentScopeDenied } from "../../../state/session";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

const SECTION_LABELS: Record<ThreadQuestionSection, string> = {
  waiting: "Waiting",
  deferred: "Deferred",
  closed: "Closed",
};

/**
 * Every question of the thread, waiting, deferred and closed, each as its card, opened from the
 * thread's actions. `onClose` also runs once Answer or Discuss put a chip in the composer.
 */
export function ThreadQuestionsSheet(props: {
  readonly threadRef: QuestionThreadRef;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const enabled = useWaitingCardsEnabled(props.threadRef.environmentId);
  const readDenied = useEnvironmentScopeDenied(
    props.threadRef.environmentId,
    AuthOrchestrationReadScope,
  );
  const { workspace, error, refresh } = useThreadQuestionsWorkspace(props.threadRef);
  const sections = sectionThreadQuestions(workspace?.questions ?? []);
  const note = readDenied
    ? "This connection cannot read questions."
    : enabled === false
      ? "Waiting cards are off for this environment."
      : error !== null
        ? null
        : workspace == null
          ? "Loading…"
          : workspace.questions.length === 0
            ? "No questions yet. When an agent asks one, it shows here and in the chat."
            : null;
  return (
    <Sheet title="Questions" onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 16,
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {note !== null ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">{note}</Text>
        ) : error !== null ? (
          <View className="items-start gap-2 px-1">
            <Text selectable className="font-sans text-sm text-danger-foreground">
              Could not load questions: {error}
            </Text>
            <Button label="Try again" size="compact" onPress={refresh} />
          </View>
        ) : (
          THREAD_QUESTION_SECTIONS.map((section) =>
            sections[section].length === 0 ? null : (
              <View key={section} className="gap-2">
                <Text className="px-1 font-t3-bold text-xs text-foreground-muted">
                  {SECTION_LABELS[section]}
                </Text>
                {sections[section].map((question) => (
                  <ThreadQuestionCard
                    key={question.id}
                    threadRef={props.threadRef}
                    questionId={question.id}
                    workspaceRoot={props.workspaceRoot}
                    composerActionsDisabled={props.composerActionsDisabled}
                    onAddedToComposer={props.onClose}
                  />
                ))}
              </View>
            ),
          )
        )}
      </ScrollView>
    </Sheet>
  );
}
