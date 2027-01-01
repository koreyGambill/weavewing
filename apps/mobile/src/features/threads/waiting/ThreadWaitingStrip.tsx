import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { earlierThreadFlags, threadFlagRowsCapped } from "@weave/client-runtime/state/thread-flags";
import {
  threadQuestionTitle,
  userTurnAgeLabel,
  type ScopedThreadRef,
  type ThreadFlagWaitingRow,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { useBarOverlap } from "../../../components/ui/useBarInset";
import { cn } from "../../../lib/cn";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useThreadShell } from "../../../state/entities";
import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
} from "../../../state/thread-questions";
import { useTrackedAnswers } from "../../../state/tracked-answers";
import { useThreadUserTurnAges } from "../../../state/user-turn-ages";
import { CHECKLIST_TITLE, ThreadChecklistBody } from "../checklist/ThreadChecklistSheet";
import { ThreadTaskHistory, WaitingTaskCard } from "../tasks/ThreadTaskCard";
import { MobileGoalsSheet, useMobileThreadGoals } from "./MobileGoalsContent";
import { ThreadFollowUpsSheet, useActiveThreadFollowUps } from "../ThreadFollowUps";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { AnswerArtifact } from "./AnswerArtifact";
import { FlagCard } from "./FlagCard";
import { TrackedAnswerCard } from "./TrackedAnswerCard";
import { WaitingThreadRows } from "./WaitingThreadsSheet";
import {
  ANSWER_STATE_LABEL,
  closedAnswers,
  waitingAnswerRows,
  withReturnedAsks,
} from "./trackedAnswers.logic";
import { turnAgeOf } from "./turnAges.logic";
import {
  WAITING_KIND_HEADING,
  actionableWaitingGroups,
  groupWaitingRows,
  listedActionableCount,
  localControlTabs,
  openFlagCount,
  trackedAnswerCountLabel,
  waitingRowNote,
  waitingSummary,
  withQuestionRows,
  type LocalControlKind,
  type LocalControlTab,
  type WaitingSummary,
} from "./waitingStrip.logic";

export const WAITING_KIND_SYMBOL: Record<WaitingItemKind, AppSymbolName> = {
  question: "questionmark.bubble",
  task: "list.number",
};
const ANSWER_SYMBOL: AppSymbolName = "text.bubble";
const FLAG_SYMBOL: AppSymbolName = "flag";
const FLAG_STATE_LABEL: Record<ThreadFlagWaitingRow["state"], string | null> = {
  open: null,
  received: "Got it",
  dismissed: "Dismissed",
};

const LOCAL_CONTROL_SYMBOL: Record<LocalControlKind, AppSymbolName> = {
  questions: WAITING_KIND_SYMBOL.question,
  answers: ANSWER_SYMBOL,
  tasks: WAITING_KIND_SYMBOL.task,
  marks: "bookmark",
  flags: "flag",
  goals: "target",
};

/**
 * What a sheet shows: one kind from its control, or everything from Collaboration below the
 * composer or the header's menu. Marks and Goals open their own sheets.
 */
type WaitingSheetView = Exclude<LocalControlKind, "marks" | "goals"> | "all";

const SHEET_TITLE: Record<WaitingSheetView, string> = {
  all: "Collaboration",
  flags: "Flags",
  questions: "Questions",
  answers: "Answers",
  tasks: "Tasks",
};

interface WaitingSheetProps {
  readonly threadRef: ScopedThreadRef;
  /** Every open and deferred question the client has loaded, listed in place of the capped rows'. */
  readonly questionRows?: ReadonlyArray<WaitingItemSummary>;
  /**
   * A question's card, or its design group's for a choice of one, shown in the sheet in place of
   * the list; `onDone` closes the sheet. Without it a question row only shows its full title.
   */
  readonly renderQuestion?: (questionId: string, onDone: () => void) => ReactNode;
  /**
   * The open questions to answer one after another from `questionId`, filling a full-height sheet
   * in place of the list; a question outside a design group opens it in place of `renderQuestion`.
   */
  readonly renderQuestionQueue?: (
    questionId: string,
    controls: {
      readonly onDone: () => void;
    },
  ) => ReactNode;
  /** The thread's answered questions, listed first under History. */
  readonly questionHistory?: ReactNode;
  /** Resolves relative file links in tracked answers. */
  readonly workspaceRoot: string | null;
}

/** Each shortcut opens one kind of item. Collaboration also shows history and deferred items. */
export function ThreadWaitingStrip(
  props: WaitingSheetProps & {
    readonly open: boolean;
    /** The task whose card the sheet opens on, in place of everything that waits. */
    readonly openTaskId?: string | null;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  return <LocalControls key={scopedThreadKey(props.threadRef)} {...props} />;
}

function LocalControls(
  props: WaitingSheetProps & {
    readonly open: boolean;
    /** The task whose card the sheet opens on, in place of everything that waits. */
    readonly openTaskId?: string | null;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const shell = useThreadShell(props.threadRef);
  // Marks and goals are independent of waiting cards.
  const cardsOn = useWaitingCardsEnabled(props.threadRef.environmentId) === true;
  const rows = cardsOn ? withQuestionRows(shell?.waiting, props.questionRows) : undefined;
  const counts = cardsOn ? shell?.waitingCounts : undefined;
  const answerRows = cardsOn ? shell?.waitingAnswers : undefined;
  const flagRows = useThreadFlagRows(props.threadRef, cardsOn ? shell?.waitingFlags : undefined);
  const marks = useActiveThreadFollowUps(props.threadRef.environmentId, props.threadRef.threadId);
  const goals = useMobileThreadGoals(props.threadRef);
  const tabs = localControlTabs({
    summary: waitingSummary(rows, counts),
    marks: marks.length,
    flags: openFlagCount(flagRows),
    goals: goals?.kind === "helping" ? 1 : (goals?.goals.length ?? 0),
  });
  const [selected, setSelected] = useState<LocalControlKind | null>(null);
  const { width, fontScale } = useWindowDimensions();
  const [rowWidth, setRowWidth] = useState<number>();
  const available = Math.min(width, rowWidth ?? width) - 16;
  // Allow for the icon, gaps and padding plus the longest label and a two-digit count.
  const compact = tabs.length * (50 + 76 * fontScale) > available;
  if (selected === "goals" && goals === null) setSelected(null);
  const openTaskId = props.openTaskId ?? null;
  const asked: WaitingSheetView = openTaskId === null ? "all" : "tasks";
  const view: WaitingSheetView | null = props.open
    ? asked
    : selected === "marks" || selected === "goals"
      ? null
      : selected;
  return (
    <>
      {tabs.length === 0 ? null : (
        <View
          accessibilityRole="toolbar"
          accessibilityLabel="This thread's items"
          onLayout={(event) => setRowWidth(event.nativeEvent.layout.width)}
          className={cn(
            "min-h-11 flex-row items-center gap-1 px-2",
            Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
          )}
        >
          {tabs.map((tab) => (
            <LocalControlButton
              key={tab.kind}
              tab={tab}
              compact={compact}
              onPress={() => setSelected(tab.kind)}
            />
          ))}
        </View>
      )}
      {selected === "goals" && goals && !props.open ? (
        <MobileGoalsSheet goals={goals} onClose={() => setSelected(null)} />
      ) : null}
      {selected === "marks" && !props.open ? (
        <ThreadFollowUpsSheet
          kind="todo"
          marks
          environmentId={props.threadRef.environmentId}
          threadId={props.threadRef.threadId}
          onClose={() => setSelected(null)}
        />
      ) : null}
      {view === null ? null : (
        <WaitingSheet
          {...props}
          key={openTaskId}
          view={view}
          openTaskId={props.open ? openTaskId : null}
          rows={rows}
          counts={counts}
          answerRows={answerRows}
          flagRows={flagRows}
          cardsOn={cardsOn}
          onClose={() => {
            setSelected(null);
            if (props.open) props.onOpenChange(false);
          }}
        />
      )}
    </>
  );
}

/**
 * The thread's flags: its shell's rows, and when they are full, the older ones its workspace
 * holds, which the open thread already reads, so Collaboration never loses one to the cap.
 */
function useThreadFlagRows(
  threadRef: ScopedThreadRef,
  rows: ReadonlyArray<ThreadFlagWaitingRow> | undefined,
): ReadonlyArray<ThreadFlagWaitingRow> | undefined {
  const { workspace } = useThreadQuestionsWorkspace(threadRef);
  if (rows === undefined || !threadFlagRowsCapped(rows) || workspace == null) return rows;
  return [...rows, ...earlierThreadFlags(rows, workspace.flags ?? [])];
}

function LocalControlButton(props: {
  readonly tab: LocalControlTab;
  /** Icon and count only, so every control fits one row. */
  readonly compact: boolean;
  readonly onPress: () => void;
}) {
  const { tab } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tab.spoken === "" ? tab.label : `${tab.label}: ${tab.spoken}`}
      accessibilityHint={`Shows this thread's ${tab.label.toLowerCase()}`}
      onPress={props.onPress}
      className={cn(
        "min-h-11 shrink-0 flex-row items-center justify-center gap-1.5 rounded-xl active:bg-subtle",
        props.compact ? "min-w-11 max-w-20 flex-1 gap-1" : "px-2.5",
      )}
    >
      <SymbolView
        name={LOCAL_CONTROL_SYMBOL[tab.kind]}
        size={14}
        tintColorClassName={tab.count > 0 ? "accent-primary-text" : "accent-foreground-muted"}
      />
      {props.compact ? null : (
        <Text className="font-weave-medium text-xs text-foreground" numberOfLines={1}>
          {tab.label}
        </Text>
      )}
      {tab.count > 0 ? (
        <Text
          className="shrink font-weave-bold text-xs tabular-nums text-primary-text"
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {tab.count}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Mounted only while open, so its answers read ends when it closes or the thread changes. */
function WaitingSheet(
  props: WaitingSheetProps & {
    readonly view: WaitingSheetView;
    readonly openTaskId: string | null;
    readonly rows: ReadonlyArray<WaitingItemSummary> | undefined;
    readonly counts: WaitingCounts | undefined;
    readonly answerRows: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
    readonly flagRows: ReadonlyArray<ThreadFlagWaitingRow> | undefined;
    readonly cardsOn: boolean;
    readonly onClose: () => void;
  },
) {
  const insets = useSafeAreaInsets();
  // Collaboration opens another thread only once its sheet has dismissed.
  const navigation = useDismissThenOpenThread(props.onClose);
  const { view } = props;
  const [personalTodosOpen, setPersonalTodosOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(
    props.openTaskId === null ? null : `task:${props.openTaskId}`,
  );
  // The asks Got it and Reopen returned, shown until the query catches up.
  const [returned, setReturned] = useState<ReadonlyMap<string, TrackedAsk>>(new Map());
  const readsAnswers = view === "all" || view === "answers";
  const answersRead = useTrackedAnswers(props.threadRef, (props.answerRows?.length ?? 0) > 0);
  const asks = readsAnswers
    ? withReturnedAsks(
        answersRead.data?.entries.map(({ ask }) => ask),
        returned,
      )
    : undefined;
  const waitingAnswers = readsAnswers ? waitingAnswerRows(props.answerRows, asks) : [];
  // Answers lists only replies ready to read; owed and queued asks stay in Collaboration.
  const answers =
    view === "answers" ? waitingAnswers.filter((row) => row.state === "answered") : waitingAnswers;
  const answered = closedAnswers(asks);
  // Received and dismissed flags stay in Collaboration history.
  const openFlags =
    view === "all" || view === "flags"
      ? (props.flagRows ?? []).filter((row) => row.state === "open")
      : [];
  const settledFlags =
    view === "all" ? (props.flagRows ?? []).filter((row) => row.state !== "open") : [];
  const summary = waitingSummary(
    props.rows,
    props.counts,
    asks === undefined ? waitingAnswers.length : null,
  );
  const rememberReturned = (ask: TrackedAsk) =>
    setReturned((current) => new Map(current).set(ask.id, ask));
  // The artifact an answer's More opened, shown over the list, which stays mounted beneath it
  // so Back returns to the same answer and scroll position.
  const [artifactId, setArtifactId] = useState<string | null>(null);
  const renderAnswer = (ask: TrackedAsk) => (
    <TrackedAnswerCard
      threadRef={props.threadRef}
      ask={ask}
      workspaceRoot={props.workspaceRoot}
      onChanged={rememberReturned}
      onOpenArtifact={setArtifactId}
    />
  );
  // The question whose card the sheet shows in place of the list, opened from its row; a design
  // group's row opens its first choice waiting on the user and titles the sheet with the group.
  const [question, setQuestion] = useState<{ readonly key: string; readonly ref: string } | null>(
    null,
  );
  const [queueFrom, setQueueFrom] = useState<string | null>(null);
  const questionsList = useRef<LegendListRef>(null);
  const [questionReturn, setQuestionReturn] = useState<{
    readonly key: string;
    readonly index: number;
    readonly viewOffset: number;
  } | null>(null);
  const kindGroups = groupWaitingRows(props.rows).filter(
    (group) =>
      view === "all" ||
      (view === "questions" && group.kind === "question") ||
      (view === "tasks" && group.kind === "task"),
  );
  // One kind's sheet lists only what waits on the user; Collaboration keeps every row.
  const groups = view === "all" ? kindGroups : actionableWaitingGroups(kindGroups);
  const questionItems = view === "questions" ? (groups[0]?.items ?? []) : [];
  const countOf = (kind: WaitingItemKind) =>
    summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;
  const unlisted =
    view === "all"
      ? (summary?.unlisted ?? 0)
      : view === "questions"
        ? Math.max(0, countOf("question") - listedActionableCount(groups))
        : view === "tasks"
          ? Math.max(0, countOf("task") - listedActionableCount(groups))
          : view === "answers" && asks === undefined
            ? Math.max(0, (summary?.answersToRead ?? 0) - answers.length)
            : 0;
  const turnAges = useThreadUserTurnAges(props.threadRef, [
    ...groups.flatMap((group) => group.items.map((item) => item.since)),
    ...answers.map((row) => row.since),
    ...openFlags.map((row) => row.since),
  ]);
  const toggle = (id: string) => setExpanded(expanded === id ? null : id);
  // The same id open or settled, so a flag the user just received stays open under History.
  const renderFlag = (row: ThreadFlagWaitingRow, age: string | null) => {
    const id = `flag:${row.ref}`;
    const isOpen = expanded === id;
    return (
      <View key={id} className="gap-2">
        <WaitingRow
          symbol={FLAG_SYMBOL}
          refLabel={row.ref}
          title={row.reason}
          note={FLAG_STATE_LABEL[row.state]}
          noteWarns={false}
          age={age}
          highlighted={row.state === "open"}
          expanded={isOpen}
          onPress={() => toggle(id)}
        />
        {isOpen ? (
          <FlagCard
            threadRef={props.threadRef}
            flag={row}
            workspaceRoot={props.workspaceRoot}
            onLeave={props.onClose}
          />
        ) : null}
      </View>
    );
  };
  const title = SHEET_TITLE[view];

  if (personalTodosOpen) {
    return (
      <Sheet
        title={CHECKLIST_TITLE}
        onClose={props.onClose}
        onBack={() => setPersonalTodosOpen(false)}
        backLabel={`Back to ${title}`}
      >
        <ThreadChecklistBody threadRef={props.threadRef} />
      </Sheet>
    );
  }

  if (queueFrom !== null && props.renderQuestionQueue !== undefined) {
    const back = () => setQueueFrom(null);
    return (
      <Sheet
        title="Questions"
        fullHeight
        onClose={props.onClose}
        onBack={back}
        backLabel={`Back to ${title}`}
      >
        {props.renderQuestionQueue(queueFrom, { onDone: props.onClose })}
      </Sheet>
    );
  }

  if (question !== null && props.renderQuestion !== undefined) {
    return (
      <Sheet title={question.ref} fullHeight onClose={props.onClose}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="interactive"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          <BackToList label={title} onPress={() => setQuestion(null)} />
          {props.renderQuestion(question.key, props.onClose)}
        </ScrollView>
      </Sheet>
    );
  }

  const hidden = artifactId !== null;
  const closeArtifact = () => setArtifactId(null);
  const note = sheetNote(view, kindGroups, summary);
  const showsAnswers =
    (view === "all" || view === "answers") && (answers.length > 0 || answersRead.error !== null);
  const empty =
    view === "all"
      ? groups.length === 0 && answers.length === 0 && openFlags.length === 0
      : view === "answers"
        ? answers.length === 0 && answersRead.error === null && !answersRead.isPending
        : view === "flags"
          ? openFlags.length === 0
          : groups.length === 0;
  const renderWaitingRow = (row: WaitingItemSummary) => {
    const id = `${row.kind}:${row.key}`;
    const isOpen = expanded === id;
    const rowView = (
      <WaitingRow
        key={id}
        symbol={WAITING_KIND_SYMBOL[row.kind]}
        refLabel={row.ref}
        title={row.title}
        note={waitingRowNote(row)}
        noteWarns
        age={userTurnAgeLabel(turnAgeOf(turnAges, row.since))}
        highlighted={row.state === "open" && row.sent !== true}
        expanded={isOpen}
        onPress={() => {
          const opensQueue =
            row.kind === "question" &&
            row.group === undefined &&
            props.renderQuestionQueue !== undefined;
          const opensCard = row.kind === "question" && props.renderQuestion !== undefined;
          if (view === "questions" && (opensQueue || opensCard)) {
            const anchor = questionsList.current?.anchorVisibleContent({
              key: row.key,
              hold: false,
            });
            setQuestionReturn({
              key: row.key,
              index: questionItems.findIndex((item) => item.key === row.key),
              viewOffset: -(anchor?.offset ?? 0),
            });
          }
          if (opensQueue) setQueueFrom(row.key);
          else if (opensCard) setQuestion({ key: row.key, ref: row.ref });
          else toggle(id);
        }}
      />
    );
    if (row.kind !== "task" || !isOpen) return rowView;
    return (
      <WaitingTaskCard
        key={id}
        threadRef={props.threadRef}
        taskRef={row.ref}
        workspaceRoot={props.workspaceRoot}
        row={rowView}
        onCollapse={() => toggle(id)}
        onLeave={props.onClose}
      />
    );
  };
  const contentInsets = {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: Math.max(20, insets.bottom),
  };
  const summaryNote =
    note === null ? null : (
      <Text className="px-1 font-sans text-xs text-foreground-muted">{note}</Text>
    );
  const unlistedNote =
    unlisted > 0 ? (
      <Text className="px-1 font-sans text-xs text-foreground-muted">
        {unlisted} more not listed here. See them on web or desktop.
      </Text>
    ) : null;
  if (view === "questions") {
    const returnIndex = questionReturn
      ? questionItems.findIndex((row) => row.key === questionReturn.key)
      : -1;
    let initialScrollIndex: number | { index: number; viewOffset: number } | undefined;
    if (questionReturn && questionItems.length > 0) {
      initialScrollIndex =
        returnIndex >= 0
          ? { index: returnIndex, viewOffset: questionReturn.viewOffset }
          : Math.max(0, Math.min(questionReturn.index, questionItems.length - 1));
    }
    return (
      <Sheet title={title} open={navigation.open} onClose={navigation.onSheetClose}>
        <QuestionsListViewport>
          <LegendList
            renderScrollComponent={NativeScrollView}
            ref={questionsList}
            data={questionItems}
            initialScrollIndex={initialScrollIndex}
            keyExtractor={(row) => row.key}
            renderItem={({ item }) => renderWaitingRow(item)}
            extraData={renderWaitingRow}
            estimatedItemSize={60}
            drawDistance={120}
            contentInsetAdjustmentBehavior="never"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={contentInsets}
            ListHeaderComponent={summaryNote}
            ListHeaderComponentStyle={{ marginBottom: note === null ? 0 : 16 }}
            ListEmptyComponent={
              <Text className="px-1 font-sans text-sm text-foreground-secondary">
                No questions in this thread right now.
              </Text>
            }
            ListFooterComponent={unlistedNote}
            ListFooterComponentStyle={{ marginTop: unlisted > 0 ? 16 : 0 }}
            ItemSeparatorComponent={WaitingRowSeparator}
          />
        </QuestionsListViewport>
      </Sheet>
    );
  }
  return (
    <Sheet
      title={hidden ? "Artifact" : title}
      open={navigation.open}
      onClose={navigation.onSheetClose}
      {...(hidden ? { onBack: closeArtifact } : {})}
    >
      <ScrollView
        style={hidden ? { display: "none" } : undefined}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        // "handled" spends the first tap on closing the keyboard, so a task card's button needs two.
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="interactive"
        contentContainerStyle={{
          gap: 16,
          ...contentInsets,
        }}
      >
        {view === "all" ? (
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="px-1 font-weave-bold text-base text-foreground">Waiting on you</Text>
            <Button
              label="Personal to-dos"
              icon="checkmark.circle"
              size="compact"
              onPress={() => setPersonalTodosOpen(true)}
            />
          </View>
        ) : null}
        {summaryNote}
        {empty ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">
            {view === "all"
              ? "Nothing is waiting on you in this thread."
              : `No ${title.toLowerCase()} in this thread right now.`}
          </Text>
        ) : null}
        {groups.map((group) => (
          <View key={group.kind} className="gap-1">
            {view === "all" ? (
              <Text className="px-1 font-weave-bold text-xs text-foreground-muted">
                {WAITING_KIND_HEADING[group.kind]}
              </Text>
            ) : null}
            {group.items.map(renderWaitingRow)}
          </View>
        ))}
        {showsAnswers ? (
          <View className="gap-1">
            {view === "all" ? (
              <Text className="px-1 font-weave-bold text-xs text-foreground-muted">Answers</Text>
            ) : null}
            {answersRead.error === null ? null : (
              <View className="items-start gap-2 px-1">
                <Text selectable className="text-sm text-danger-foreground">
                  Could not load answers. {answersRead.error}
                </Text>
                <Button label="Try again" size="compact" onPress={answersRead.refresh} />
              </View>
            )}
            {answers.map((row) => {
              // The same id under History, so an answer the user just closed stays open there.
              const id = `answer:${row.ref}`;
              const isOpen = expanded === id;
              return (
                <View key={id} className="gap-2">
                  <WaitingRow
                    symbol={ANSWER_SYMBOL}
                    refLabel={row.ref}
                    title={row.title}
                    note={ANSWER_STATE_LABEL[row.state]}
                    noteWarns={false}
                    age={userTurnAgeLabel(turnAgeOf(turnAges, row.since))}
                    highlighted={row.state === "answered"}
                    expanded={isOpen}
                    onPress={() => toggle(id)}
                  />
                  {isOpen && row.ask !== null ? renderAnswer(row.ask) : null}
                  {isOpen && row.ask === null && answersRead.error === null ? (
                    <SlotNote
                      text={
                        answersRead.isPending
                          ? "Loading…"
                          : "Answer details are unavailable right now."
                      }
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
        {openFlags.length === 0 ? null : (
          <View className="gap-1">
            <Text className="px-1 font-weave-bold text-xs text-foreground-muted">
              {`Flagged ${openFlags.length}`}
            </Text>
            {openFlags.map((row) =>
              renderFlag(row, userTurnAgeLabel(turnAgeOf(turnAges, row.since))),
            )}
          </View>
        )}
        {unlistedNote}

        {view === "all" && props.cardsOn ? (
          <>
            <Text className="px-1 pt-2 font-weave-bold text-base text-foreground">History</Text>
            {props.questionHistory}
            <ThreadTaskHistory
              threadRef={props.threadRef}
              workspaceRoot={props.workspaceRoot}
              onLeave={props.onClose}
            />
            {answered.length === 0 ? null : (
              <View className="gap-1">
                <Text className="px-1 font-weave-bold text-xs text-foreground-muted">Answers</Text>
                {answered.map((ask) => {
                  const id = `answer:${ask.id}`;
                  const isOpen = expanded === id;
                  return (
                    <View key={id} className="gap-2">
                      <WaitingRow
                        symbol={ANSWER_SYMBOL}
                        refLabel={ask.id}
                        title={threadQuestionTitle(ask.question)}
                        note={ANSWER_STATE_LABEL[ask.state]}
                        noteWarns={false}
                        age={null}
                        highlighted={false}
                        expanded={isOpen}
                        onPress={() => toggle(id)}
                      />
                      {isOpen ? renderAnswer(ask) : null}
                    </View>
                  );
                })}
              </View>
            )}
            {settledFlags.length === 0 ? null : (
              <View className="gap-1">
                <Text className="px-1 font-weave-bold text-xs text-foreground-muted">Flagged</Text>
                {settledFlags.map((row) => renderFlag(row, null))}
              </View>
            )}
          </>
        ) : null}
        {view === "all" ? (
          <WaitingThreadRows
            heading="Other threads"
            exclude={props.threadRef}
            onOpenThread={navigation.openThread}
          />
        ) : null}
      </ScrollView>
      {artifactId === null ? null : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="interactive"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          {Platform.OS === "android" ? null : <BackToList label={title} onPress={closeArtifact} />}
          <AnswerArtifact
            threadRef={props.threadRef}
            artifactId={artifactId}
            workspaceRoot={props.workspaceRoot}
          />
        </ScrollView>
      )}
    </Sheet>
  );
}

/** What one kind's sheet leaves to Collaboration: discussions, deferrals, owed answers. */
function sheetNote(
  view: WaitingSheetView,
  groups: ReturnType<typeof groupWaitingRows>,
  summary: WaitingSummary | null,
): string | null {
  if (view === "answers") {
    const owed = summary?.owedAnswers ?? 0;
    return owed > 0 ? `${trackedAnswerCountLabel(owed, "owed")} in Collaboration` : null;
  }
  if (view !== "questions" && view !== "tasks") return null;
  const items = groups[0]?.items ?? [];
  const discussing = items.filter((item) => item.state === "discussing").length;
  const deferred = items.filter((item) => item.state === "deferred").length;
  const parts = [
    discussing > 0 ? `${discussing} discussing` : null,
    deferred > 0 ? `${deferred} deferred` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : `${parts.join(", ")} in Collaboration`;
}

function BackToList(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Back to ${props.label.toLowerCase()}`}
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-1.5 self-start rounded-xl px-2 active:bg-subtle"
    >
      <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
      <Text className="font-weave-medium text-sm text-primary-text">{props.label}</Text>
    </Pressable>
  );
}

function WaitingRowSeparator() {
  return <View style={{ height: 4 }} />;
}

function WaitingRow(props: {
  readonly symbol: AppSymbolName;
  readonly refLabel: string;
  readonly title: string;
  readonly note: string | null;
  readonly noteWarns: boolean;
  /** How many of the user's turns ago it was asked or answered, such as "2 turns ago". */
  readonly age: string | null;
  /** The row waits on the user, so its ref takes the accent. */
  readonly highlighted: boolean;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[`${props.refLabel}: ${props.title}`, props.note, props.age]
        .filter((part) => part !== null)
        .join(", ")}
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onPress}
      className="min-h-11 flex-row items-start gap-2 rounded-xl px-2 py-2.5 active:bg-subtle"
    >
      <SymbolView name={props.symbol} size={14} tintColorClassName="accent-foreground-muted" />
      <Text
        className={cn(
          "shrink-0 font-weave-bold text-sm tabular-nums",
          props.highlighted ? "text-primary-text" : "text-foreground-muted",
        )}
      >
        {props.refLabel}
      </Text>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          selectable={props.expanded}
          className="font-sans text-sm text-foreground"
          numberOfLines={props.expanded ? undefined : 2}
        >
          {props.title}
        </Text>
        {props.note === null && props.age === null ? null : (
          <View className="flex-row flex-wrap gap-x-2">
            {props.note === null ? null : (
              <Text
                className={cn(
                  "font-sans text-xs",
                  props.noteWarns ? "text-warning-foreground" : "text-foreground-muted",
                )}
              >
                {props.note}
              </Text>
            )}
            {props.age === null ? null : (
              <Text className="font-sans text-xs tabular-nums text-foreground-muted">
                {props.age}
              </Text>
            )}
          </View>
        )}
      </View>
      <SymbolView
        name={props.expanded ? "chevron.up" : "chevron.down"}
        size={11}
        tintColorClassName="accent-foreground-muted"
      />
    </Pressable>
  );
}

function SlotNote(props: { readonly text: string }) {
  return <Text className="px-2 font-sans text-sm text-foreground-secondary">{props.text}</Text>;
}

function QuestionsListViewport({ children }: { readonly children: ReactNode }) {
  const barOverlap = useBarOverlap();
  return (
    <View className="flex-1" style={{ paddingTop: barOverlap }}>
      {children}
    </View>
  );
}
