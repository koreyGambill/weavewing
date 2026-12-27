import { LegendList } from "@legendapp/list/react-native";
import {
  currentThreadQuestions,
  sectionThreadQuestions,
  THREAD_QUESTION_SECTIONS,
  type ThreadQuestionSection,
} from "@weave/client-runtime/state/thread-questions";
import { AuthOrchestrationReadScope } from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useEnvironmentScopeDenied } from "../../../state/session";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { ThreadQuestionQueue } from "./ThreadQuestionQueue";

const SECTION_LABELS: Record<ThreadQuestionSection, string> = {
  waiting: "Waiting",
  deferred: "Deferred",
  closed: "Closed",
};

type QuestionRow =
  | { readonly kind: "heading"; readonly section: ThreadQuestionSection }
  | { readonly kind: "question"; readonly questionId: string };

/**
 * The thread's questions at full height: the open ones as a queue to answer one after another,
 * and behind it every question, waiting, deferred and closed, each as its card. `onClose` also
 * runs once the queue sent its answers.
 */
export function ThreadQuestionsSheet(props: {
  readonly threadRef: QuestionThreadRef;
  readonly threadTitle: string;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  /** The question the queue opens on; its first open question otherwise. */
  readonly startQuestionId?: string;
  /** Sends the message draft as the composer would; resolves why it did not, or null once sent. */
  readonly onSend: () => Promise<string | null>;
  readonly onClose: () => void;
  /** Closes the sheet to show something in the chat behind it. */
  readonly onShowChat: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  // Sent answers dismiss the sheet first, since `onClose` may leave the thread or open another sheet.
  const [sent, setSent] = useState(false);
  const insets = useSafeAreaInsets();
  const enabled = useWaitingCardsEnabled(props.threadRef.environmentId);
  const readDenied = useEnvironmentScopeDenied(
    props.threadRef.environmentId,
    AuthOrchestrationReadScope,
  );
  const { workspace, error, refresh } = useThreadQuestionsWorkspace(props.threadRef);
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
  if (!showAll && note === null && error === null && workspace != null)
    return (
      <Sheet title="Questions" fullHeight open={!sent} onClose={props.onClose}>
        <ThreadQuestionQueue
          threadRef={props.threadRef}
          threadTitle={props.threadTitle}
          workspaceRoot={props.workspaceRoot}
          composerActionsDisabled={props.composerActionsDisabled}
          {...(props.startQuestionId === undefined
            ? {}
            : { startQuestionId: props.startQuestionId })}
          onSend={props.onSend}
          onSent={() => setSent(true)}
          onRevealCorrectionSource={props.onShowChat}
          onShowOthers={() => setShowAll(true)}
        />
      </Sheet>
    );
  const sections = sectionThreadQuestions(
    note === null && error === null ? currentThreadQuestions(workspace?.questions ?? []) : [],
  );
  const rows = THREAD_QUESTION_SECTIONS.flatMap<QuestionRow>((section) =>
    sections[section].length === 0
      ? []
      : [
          { kind: "heading", section },
          ...sections[section].map((question) => ({
            kind: "question" as const,
            questionId: question.id,
          })),
        ],
  );
  const backToQueue = () => setShowAll(false);
  return (
    <Sheet
      title={showAll ? "All questions" : "Questions"}
      fullHeight
      open={!sent}
      onClose={props.onClose}
      {...(showAll ? { onBack: backToQueue, backLabel: "Back to open questions" } : {})}
    >
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        extraData={props}
        keyExtractor={(row) => (row.kind === "heading" ? `heading-${row.section}` : row.questionId)}
        getItemType={(row) => row.kind}
        estimatedItemSize={78}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="interactive"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
        ListEmptyComponent={
          note !== null ? (
            <Text className="px-1 font-sans text-sm text-foreground-secondary">{note}</Text>
          ) : error !== null ? (
            <View className="items-start gap-2 px-1">
              <Text selectable className="font-sans text-sm text-danger-foreground">
                Could not load questions: {error}
              </Text>
              <Button label="Try again" size="compact" onPress={refresh} />
            </View>
          ) : null
        }
        renderItem={({ item }) =>
          item.kind === "heading" ? (
            <Text
              accessibilityRole="header"
              className="px-1 pb-2 pt-1 font-weave-bold text-xs text-foreground-muted"
            >
              {SECTION_LABELS[item.section]}
            </Text>
          ) : (
            <View className="pb-2">
              <ThreadQuestionCard
                threadRef={props.threadRef}
                questionId={item.questionId}
                workspaceRoot={props.workspaceRoot}
                onRevealCorrectionSource={props.onShowChat}
                composerActionsDisabled={props.composerActionsDisabled}
              />
            </View>
          )
        }
      />
    </Sheet>
  );
}
