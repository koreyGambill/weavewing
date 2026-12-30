import { LegendList } from "@legendapp/list/react-native";
import {
  currentThreadQuestions,
  sectionThreadQuestions,
  THREAD_QUESTION_SECTIONS,
  type ThreadQuestionSection,
} from "@weave/client-runtime/state/thread-questions";
import { AuthOrchestrationReadScope, type WaitingItemSummary } from "@weave/contracts";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { useBarOverlap } from "../../../components/ui/useBarInset";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useEnvironmentScopeDenied } from "../../../state/session";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { useQuestionsInComposer } from "./questionComposer";
import { knownWaitingQuestion, questionWaitsInQueue } from "./questionQueue.logic";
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

/** A question the thread list already has, where the queue shows it, until its options load. */
function KnownQuestion(props: {
  readonly threadTitle: string;
  readonly question: Pick<WaitingItemSummary, "ref" | "title">;
}) {
  const barOverlap = useBarOverlap();
  return (
    <ScrollView className="flex-1" contentInsetAdjustmentBehavior="never">
      <View className="border-b border-border bg-sheet" style={{ paddingTop: barOverlap }}>
        <View className="px-4 pt-1">
          <Text className="font-sans text-sm text-foreground-secondary" numberOfLines={2}>
            {props.threadTitle}
          </Text>
        </View>
        <View className="min-h-11" />
      </View>
      <View className="gap-3 px-4 pt-3">
        <Text className="font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{props.question.ref} </Text>
          {props.question.title}
        </Text>
        <Text className="font-sans text-sm text-foreground-secondary">Loading the options…</Text>
      </View>
    </ScrollView>
  );
}

/**
 * The thread's questions at full height: the open ones as a queue to answer one after another,
 * and behind it every question, waiting, deferred and closed, each as its card. `onClose` also
 * runs once the queue sent its answers.
 */
export function ThreadQuestionsSheet(props: {
  readonly threadRef: QuestionThreadRef;
  readonly threadTitle: string;
  /** The thread's waiting rows, whose question shows while the questions load. */
  readonly waiting?: ReadonlyArray<WaitingItemSummary> | undefined;
  readonly workspaceRoot: string | null;
  readonly composerActionsDisabled: boolean;
  /**
   * The question to open on: the queue at it while it waits, else its card alone. The queue's first
   * open question otherwise.
   */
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
  const inComposer = useQuestionsInComposer(props.threadRef);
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
  const known = knownWaitingQuestion(props.waiting, props.startQuestionId, inComposer);
  const settled = currentThreadQuestions(workspace?.questions ?? []).find(
    (question) => question.id === props.startQuestionId && !questionWaitsInQueue(question),
  );
  const settledAlone = !showAll && settled !== undefined;
  if (!showAll && !settledAlone && note === null && error === null && workspace != null) {
    // The one the list named, which may not be the first open one: the agent has a discussed one.
    const namedWaits = currentThreadQuestions(workspace.questions).some(
      (question) => question.id === known?.key && questionWaitsInQueue(question),
    );
    const startQuestionId = props.startQuestionId ?? (namedWaits ? known?.key : undefined);
    return (
      <Sheet title="Questions" fullHeight open={!sent} onClose={props.onClose}>
        <ThreadQuestionQueue
          threadRef={props.threadRef}
          threadTitle={props.threadTitle}
          workspaceRoot={props.workspaceRoot}
          composerActionsDisabled={props.composerActionsDisabled}
          {...(startQuestionId === undefined ? {} : { startQuestionId })}
          onSend={props.onSend}
          onSent={() => setSent(true)}
          onRevealCorrectionSource={props.onShowChat}
          onShowOthers={() => setShowAll(true)}
        />
      </Sheet>
    );
  }
  if (known !== null && !showAll && !readDenied && enabled !== false && !error && !workspace)
    return (
      <Sheet title="Questions" fullHeight open={!sent} onClose={props.onClose}>
        <KnownQuestion threadTitle={props.threadTitle} question={known} />
      </Sheet>
    );
  const sections = sectionThreadQuestions(
    note === null && error === null ? currentThreadQuestions(workspace?.questions ?? []) : [],
  );
  const rows = settledAlone
    ? [{ kind: "question" as const, questionId: settled.id }]
    : THREAD_QUESTION_SECTIONS.flatMap<QuestionRow>((section) =>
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
      {...(settledAlone
        ? { onBack: () => setShowAll(true), backLabel: "All questions" }
        : showAll && settled === undefined
          ? { onBack: backToQueue, backLabel: "Back to open questions" }
          : {})}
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
