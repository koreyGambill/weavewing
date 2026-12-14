import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import {
  threadQuestionTitle,
  type ScopedThreadRef,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
  type WaitingCounts,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { cn } from "../../../lib/cn";
import { useThreadShell } from "../../../state/entities";
import { useWaitingCardsEnabled } from "../../../state/thread-questions";
import { offlineEnvironmentsAtom, waitingScopeTotalsAtom } from "../../../state/waiting-scopes";
import { useTrackedAnswers } from "../../../state/tracked-answers";
import { AnswerArtifact } from "./AnswerArtifact";
import { TrackedAnswerCard } from "./TrackedAnswerCard";
import { WaitingDecisions } from "./WaitingDecisions";
import {
  ANSWER_STATE_LABEL,
  closedAnswers,
  waitingAnswerRows,
  withReturnedAsks,
} from "./trackedAnswers.logic";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { WaitingThreadsList } from "./WaitingThreadsSheet";
import {
  WAITING_KIND_HEADING,
  groupWaitingRows,
  waitingRowNote,
  waitingScopeStrip,
  waitingSummary,
  withQuestionRows,
  type WaitingScopeLabel,
} from "./waitingStrip.logic";

export const WAITING_KIND_SYMBOL: Record<WaitingItemKind, AppSymbolName> = {
  question: "questionmark.bubble",
  task: "list.number",
};
const ANSWER_SYMBOL: AppSymbolName = "text.bubble";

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
    controls: { readonly onDone: () => void; readonly onBack: () => void },
  ) => ReactNode;
  /** The thread's answered questions, listed first under History. */
  readonly questionHistory?: ReactNode;
  /** Resolves relative file links in tracked answers. */
  readonly workspaceRoot: string | null;
}

/**
 * The Waiting strip above the composer. This thread opens the sheet the thread screen owns, which
 * the header also opens; All threads opens every waiting thread. All threads includes this thread,
 * so This thread reads 0 while only others wait.
 */
export function ThreadWaitingStrip(
  props: WaitingSheetProps & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const shell = useThreadShell(props.threadRef);
  // Questions, tasks and answers are waiting cards; with cards off only decisions and drafts show.
  const cardsOn = useWaitingCardsEnabled(props.threadRef.environmentId) === true;
  const rows = cardsOn ? withQuestionRows(shell?.waiting, props.questionRows) : undefined;
  const counts = cardsOn ? shell?.waitingCounts : undefined;
  const answerRows = cardsOn ? shell?.waitingAnswers : undefined;
  const summary = waitingSummary(rows, counts);
  const totals = useAtomValue(waitingScopeTotalsAtom(scopedThreadKey(props.threadRef)));
  const offline = useAtomValue(offlineEnvironmentsAtom);
  const [allOpen, setAllOpen] = useState(false);
  const thisThread = threadWaitingAttention(shell ?? {}, cardsOn);
  const strip = waitingScopeStrip({
    thisThread,
    allThreads: totals.allThreads,
    threads: totals.threads,
    offline,
    summary,
  });
  return (
    <>
      {strip === null ? null : (
        <View
          className={cn(
            "min-h-11 flex-row items-center gap-1 px-2",
            Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
          )}
        >
          <ScopeButton
            title="This thread"
            scope={strip.thisThread}
            active={thisThread.total > 0}
            hint="Lists what waits in this thread, with its decisions and instructions"
            onPress={() => props.onOpenChange(true)}
          />
          <ScopeButton
            title="All threads"
            scope={strip.allThreads}
            stale={strip.stale !== null}
            active={totals.allThreads > 0 || thisThread.total > 0}
            hint="Lists every thread with something waiting on you"
            onPress={() => setAllOpen(true)}
          />
          {strip.notes.length === 0 ? null : (
            <Text
              className="min-w-0 flex-1 text-right text-xs text-foreground-muted"
              numberOfLines={1}
            >
              {strip.notes.join(" · ")}
            </Text>
          )}
        </View>
      )}
      {props.open || allOpen ? (
        <WaitingSheet
          {...props}
          startAll={allOpen}
          rows={rows}
          counts={counts}
          answerRows={answerRows}
          cardsOn={cardsOn}
          recordDrafts={shell?.recordDraftCount ?? 0}
          pendingDecisions={shell?.pendingDecisionCount ?? 0}
          onClose={() => {
            setAllOpen(false);
            props.onOpenChange(false);
          }}
        />
      ) : null}
    </>
  );
}

function ScopeButton(props: {
  readonly title: string;
  readonly scope: WaitingScopeLabel;
  /** Something waits on the user in this scope, so its count takes the accent. */
  readonly active: boolean;
  /** Some counts are an offline machine's last known numbers. */
  readonly stale?: boolean;
  readonly hint: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.scope.label}
      accessibilityHint={props.hint}
      onPress={props.onPress}
      className="min-h-11 shrink-0 flex-row items-center gap-1.5 rounded-xl px-2 active:bg-subtle"
    >
      <Text className="font-weave-medium text-xs text-foreground" numberOfLines={1}>
        {props.title}
      </Text>
      <Text
        className={cn(
          "font-weave-bold text-xs tabular-nums",
          props.active ? "text-primary-text" : "text-foreground-muted",
        )}
      >
        {props.scope.count}
      </Text>
      {props.stale ? (
        <SymbolView name="wifi.slash" size={11} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </Pressable>
  );
}

/** Mounted only while open, so its answers read ends when it closes or the thread changes. */
function WaitingSheet(
  props: WaitingSheetProps & {
    readonly startAll: boolean;
    readonly rows: ReadonlyArray<WaitingItemSummary> | undefined;
    readonly counts: WaitingCounts | undefined;
    readonly answerRows: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
    readonly cardsOn: boolean;
    readonly recordDrafts: number;
    readonly pendingDecisions: number;
    readonly onClose: () => void;
  },
) {
  const insets = useSafeAreaInsets();
  const [expanded, setExpanded] = useState<string | null>(null);
  // The asks Got it and Reopen returned, shown until the query catches up.
  const [returned, setReturned] = useState<ReadonlyMap<string, TrackedAsk>>(new Map());
  const answersRead = useTrackedAnswers(props.threadRef, (props.answerRows?.length ?? 0) > 0);
  const asks = withReturnedAsks(
    answersRead.data?.entries.map(({ ask }) => ask),
    returned,
  );
  const answers = waitingAnswerRows(props.answerRows, asks);
  const answered = closedAnswers(asks);
  const unlisted =
    waitingSummary(props.rows, props.counts, asks === undefined ? answers.length : null)
      ?.unlisted ?? 0;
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
  const navigation = useDismissThenOpenThread(props.onClose);
  const [showAll, setShowAll] = useState(props.startAll);
  const groups = groupWaitingRows(props.rows);
  const toggle = (id: string) => setExpanded(expanded === id ? null : id);

  // Keep one native sheet mounted when switching scopes. iOS can drop a second presentation
  // while the first sheet is still closing.
  if (showAll) {
    return (
      <Sheet title="All threads" open={navigation.open} onClose={navigation.onSheetClose}>
        <WaitingThreadsList
          threadRef={props.threadRef}
          onOpenThread={navigation.openThread}
          onShowThisThread={() => setShowAll(false)}
        />
      </Sheet>
    );
  }

  if (queueFrom !== null && props.renderQuestionQueue !== undefined) {
    const back = () => setQueueFrom(null);
    return (
      <Sheet title="Questions" fullHeight onClose={props.onClose} onBack={back}>
        {props.renderQuestionQueue(queueFrom, { onDone: props.onClose, onBack: back })}
      </Sheet>
    );
  }

  if (question !== null && props.renderQuestion !== undefined) {
    return (
      <Sheet title={question.ref} fullHeight onClose={props.onClose}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          <BackToList onPress={() => setQuestion(null)} />
          {props.renderQuestion(question.key, props.onClose)}
        </ScrollView>
      </Sheet>
    );
  }

  const hidden = artifactId !== null;
  const closeArtifact = () => setArtifactId(null);
  return (
    <Sheet
      title={hidden ? "Artifact" : "Waiting and history"}
      onClose={props.onClose}
      {...(hidden ? { onBack: closeArtifact } : {})}
    >
      <ScrollView
        style={hidden ? { display: "none" } : undefined}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 16,
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        <Text className="px-1 font-weave-bold text-base text-foreground">Waiting on you</Text>
        {groups.length === 0 &&
        answers.length === 0 &&
        props.recordDrafts === 0 &&
        props.pendingDecisions === 0 ? (
          <Text className="px-1 font-sans text-sm text-foreground-secondary">
            Nothing is waiting on you in this thread.
          </Text>
        ) : null}
        {groups.map((group) => (
          <View key={group.kind} className="gap-1">
            <Text className="px-1 font-weave-bold text-xs text-foreground-muted">
              {WAITING_KIND_HEADING[group.kind]}
            </Text>
            {group.items.map((row) => {
              const id = `${row.kind}:${row.key}`;
              const isOpen = expanded === id;
              return (
                <WaitingRow
                  key={id}
                  symbol={WAITING_KIND_SYMBOL[row.kind]}
                  refLabel={row.ref}
                  title={row.title}
                  note={waitingRowNote(row)}
                  noteWarns
                  highlighted={row.state === "open" && row.sent !== true}
                  expanded={isOpen}
                  onPress={() => {
                    if (
                      row.kind === "question" &&
                      row.group === undefined &&
                      props.renderQuestionQueue !== undefined
                    )
                      setQueueFrom(row.key);
                    else if (row.kind === "question" && props.renderQuestion !== undefined)
                      setQuestion({ key: row.key, ref: row.ref });
                    else toggle(id);
                  }}
                />
              );
            })}
          </View>
        ))}
        <WaitingDecisions
          threadRef={props.threadRef}
          recordDrafts={props.recordDrafts}
          pendingDecisions={props.pendingDecisions}
        />
        {answers.length === 0 && answersRead.error === null ? null : (
          <View className="gap-1">
            <Text className="px-1 font-weave-bold text-xs text-foreground-muted">Answers</Text>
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
        )}
        {unlisted > 0 ? (
          <Text className="px-1 font-sans text-xs text-foreground-muted">
            {unlisted} more not listed here. See them on web or desktop.
          </Text>
        ) : null}

        {props.cardsOn ? (
          <>
            <Text className="px-1 pt-2 font-weave-bold text-base text-foreground">History</Text>
            {props.questionHistory}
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
          </>
        ) : null}
      </ScrollView>
      {artifactId === null ? null : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            gap: 12,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(20, insets.bottom),
          }}
        >
          {Platform.OS === "android" ? null : <BackToList onPress={closeArtifact} />}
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

function BackToList(props: { readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Back to waiting and history"
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-1.5 self-start rounded-xl px-2 active:bg-subtle"
    >
      <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
      <Text className="font-weave-medium text-sm text-primary-text">Waiting and history</Text>
    </Pressable>
  );
}

function WaitingRow(props: {
  readonly symbol: AppSymbolName;
  readonly refLabel: string;
  readonly title: string;
  readonly note: string | null;
  readonly noteWarns: boolean;
  /** The row waits on the user, so its ref takes the accent. */
  readonly highlighted: boolean;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.refLabel}: ${props.title}${props.note === null ? "" : `, ${props.note}`}`}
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
