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
import { useTrackedAnswers } from "../../../state/tracked-answers";
import { AnswerArtifact } from "./AnswerArtifact";
import { TrackedAnswerCard } from "./TrackedAnswerCard";
import {
  ANSWER_STATE_LABEL,
  closedAnswers,
  waitingAnswerRows,
  withReturnedAsks,
} from "./trackedAnswers.logic";
import {
  WAITING_KIND_HEADING,
  WAITING_KIND_LABEL,
  groupWaitingRows,
  trackedAnswerCountLabel,
  waitingRowNote,
  waitingSummary,
  withQuestionRows,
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
 * The compact "Waiting on you" row above the composer, shown only while something waits, with
 * per-kind counts from the thread's exact counts. It and the header's "Waiting and history"
 * entry open the same sheet, whose open state the thread screen owns.
 */
export function ThreadWaitingStrip(
  props: WaitingSheetProps & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const shell = useThreadShell(props.threadRef);
  const rows = withQuestionRows(shell?.waiting, props.questionRows);
  const summary = waitingSummary(rows, shell?.waitingCounts);
  const spoken =
    summary === null
      ? ""
      : [
          ...summary.counts.map(
            ({ kind, count }) =>
              `${count} ${count === 1 ? WAITING_KIND_LABEL[kind].one : WAITING_KIND_LABEL[kind].many}`,
          ),
          ...(summary.answersToRead
            ? [trackedAnswerCountLabel(summary.answersToRead, "to read")]
            : []),
          ...(summary.owedAnswers ? [trackedAnswerCountLabel(summary.owedAnswers, "owed")] : []),
          ...(summary.discussing > 0 ? [`${summary.discussing} discussing`] : []),
        ].join(", ");
  return (
    <>
      {summary === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Waiting on you: ${spoken}`}
          accessibilityHint="Lists what is waiting and what you answered"
          onPress={() => props.onOpenChange(true)}
          className={cn(
            "min-h-11 flex-row items-center gap-2 px-4 py-2 active:opacity-70",
            Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
          )}
        >
          <SymbolView name="person.badge.clock" size={13} tintColorClassName="accent-foreground" />
          <Text className="font-weave-medium text-xs text-foreground">Waiting on you</Text>
          {summary.counts.map(({ kind, count }) => (
            <View key={kind} className="flex-row items-center gap-0.5">
              <SymbolView
                name={WAITING_KIND_SYMBOL[kind]}
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="text-xs tabular-nums text-foreground-muted">{count}</Text>
            </View>
          ))}
          {summary.answersToRead ? (
            <View className="flex-row items-center gap-0.5">
              <SymbolView
                name={ANSWER_SYMBOL}
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="text-xs tabular-nums text-foreground-muted">
                {summary.answersToRead}
              </Text>
            </View>
          ) : null}
          {summary.owedAnswers ? (
            <Text className="shrink text-xs text-foreground-muted" numberOfLines={1}>
              · {summary.owedAnswers} owed
            </Text>
          ) : null}
          {summary.discussing > 0 ? (
            <Text className="shrink text-xs text-foreground-muted" numberOfLines={1}>
              · {summary.discussing} discussing
            </Text>
          ) : null}
          <View className="flex-1" />
          <SymbolView name="chevron.up" size={11} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      )}
      {props.open ? (
        <WaitingSheet
          {...props}
          rows={rows}
          counts={shell?.waitingCounts}
          answerRows={shell?.waitingAnswers}
          onClose={() => props.onOpenChange(false)}
        />
      ) : null}
    </>
  );
}

/** Mounted only while open, so its answers read ends when it closes or the thread changes. */
function WaitingSheet(
  props: WaitingSheetProps & {
    readonly rows: ReadonlyArray<WaitingItemSummary> | undefined;
    readonly counts: WaitingCounts | undefined;
    readonly answerRows: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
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
  const groups = groupWaitingRows(props.rows);
  const toggle = (id: string) => setExpanded(expanded === id ? null : id);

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
        {groups.length === 0 && answers.length === 0 ? (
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
