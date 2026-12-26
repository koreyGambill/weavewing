import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { assignmentSections, assignmentStateLabel } from "@weave/client-runtime/goal-runtime";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  GOAL_ASK_ACTION,
  goalAsks,
  goalWorkStatus,
  goalWorkStatusText,
} from "@weave/client-runtime/goal-brief";
import { arcStop, type ArcStop } from "@weave/client-runtime/thread-activity";
import { assignmentWorkStatus, WORK_STATUS } from "@weave/client-runtime/work-status";
import {
  DECISION_WITHOUT_WORDS,
  goalNeed,
  goalReason,
  initiativeGoals,
  subgoalProgress,
  threadGoals,
  type InitiativeGoalRow,
  type ThreadGoalsView,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { goalFlagIndex, goalFlags, type GoalFlag } from "@weave/client-runtime/state/thread-flags";
import type {
  EnvironmentId,
  GoalDecision,
  GoalDecisionBasis,
  Group,
  GroupId,
  GroupProjection,
  GroupTrackerLink,
  ScopedThreadRef,
} from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Sheet } from "../../../components/ui/Sheet";
import { RelativeTime } from "../../../components/RelativeTime";
import { cn } from "../../../lib/cn";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useThreadShell, useThreadShells } from "../../../state/entities";
import {
  useGoalDecisionSources,
  useGroupProjection,
  useLiveShellEnvironments,
} from "../../../state/groups";
import { waitingCardsEnvironmentIdsAtom } from "../../../state/waiting-scopes";
import { DecisionMessage } from "./DecisionMessage";
import { requestThreadMessageJump } from "../threadMessageJump";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import { WORK_STATUS_TEXT_CLASS, WorkStatusMark } from "../WorkStatusMark";
import {
  goalAskTarget,
  MobileGoalAnswers,
  MobileGoalTimeline,
  type OpenGoalThread as OpenThread,
} from "./MobileGoalAnswers";
import {
  goalFlagLinks,
  goalLineDetail,
  goalSheetRows,
  goalSummaryParts,
  type GoalSummaryTone,
} from "./mobileGoals.logic";

/**
 * A thread's goals for its composer: the open initiatives it leads, or the one goal a helper works
 * on, with the projection they were read from.
 */
export type MobileThreadGoals = ThreadGoalsView & {
  readonly environmentId: EnvironmentId;
  readonly projection: GroupProjection;
};

/**
 * The goals `threadRef` shows beside its composer, or null when it leads no open initiative with
 * goals and helps with no open goal. Reads its environment's one shared group subscription.
 */
export function useMobileThreadGoals(threadRef: ScopedThreadRef): MobileThreadGoals | null {
  const projection = useGroupProjection(threadRef.environmentId);
  const thread = useThreadShell(projection ? threadRef : null);
  const view = projection && thread ? threadGoals(projection, threadRef, thread) : null;
  return projection && view
    ? { ...view, environmentId: threadRef.environmentId, projection }
    : null;
}

/** Past attempts shown before the rest fold away. */
const RECENT_LIMIT = 3;

const TONE_CLASS: Record<GoalSummaryTone, string> = {
  warning: WORK_STATUS_TEXT_CLASS.warning,
  danger: WORK_STATUS_TEXT_CLASS.error,
  primary: WORK_STATUS_TEXT_CLASS.info,
  muted: "text-foreground-muted",
};

/** The thread's Goals sheet; a session it opens opens only after the sheet has dismissed. */
export function MobileGoalsSheet(props: {
  readonly goals: MobileThreadGoals;
  readonly onClose: () => void;
}) {
  const navigation = useDismissThenOpenThread(props.onClose);
  return (
    <Sheet title="Goals" open={navigation.open} onClose={navigation.onSheetClose}>
      <MobileGoalsContent goals={props.goals} openThread={navigation.openThread} />
    </Sheet>
  );
}

/**
 * The Goals sheet body: what the thread's goals need and who works on them now, with each row
 * opening its three answers, with its note, decisions, history and threads under More. Scrolls on its own.
 */
function MobileGoalsContent(props: {
  readonly goals: MobileThreadGoals;
  readonly openThread: OpenThread;
}) {
  const { openThread } = props;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1"
      contentContainerClassName="gap-3 px-4 pb-6 pt-2"
      keyboardShouldPersistTaps="handled"
    >
      {props.goals.kind === "helping" ? (
        <HelpingGoal goals={props.goals} openThread={openThread} />
      ) : (
        <LeadGoals goals={props.goals} openThread={openThread} />
      )}
    </ScrollView>
  );
}

/** A goal's flags, read from the shells the sheet already holds. */
type FlagsFor = (groupId: string) => ReadonlyArray<GoalFlag>;
const NO_FLAGS: FlagsFor = () => [];

function HelpingGoal(props: {
  readonly goals: Extract<MobileThreadGoals, { kind: "helping" }>;
  readonly openThread: OpenThread;
}) {
  const { goal, initiative, lead } = props.goals;
  const leadShell = useThreadShell(lead);
  const reason = goalReason(goal);
  const need = goalNeed(goal);
  return (
    <View className="gap-2">
      <Text className="font-weave-medium text-xs text-foreground-muted">{initiative.name}</Text>
      <Text className="font-weave-bold text-base text-foreground">Helping: {goal.name}</Text>
      {reason ? (
        <Text className="text-sm text-foreground-secondary">
          {reason.label}: {reason.reason}
        </Text>
      ) : null}
      {need ? <Text className="text-sm text-warning-foreground">Needs you: {need}</Text> : null}
      <GoalNote
        goal={goal}
        environmentId={props.goals.environmentId}
        openThread={props.openThread}
      />
      <ThreadLinkRow
        label={`Lead: ${leadShell?.title ?? "lead thread"}`}
        onPress={() => props.openThread(lead)}
      />
    </View>
  );
}

function useGoalRequestScope(): GoalRequestScope {
  return {
    live: useLiveShellEnvironments(),
    questionsOn: useAtomValue(waitingCardsEnvironmentIdsAtom),
  };
}

function LeadGoals(props: {
  readonly goals: Extract<MobileThreadGoals, { kind: "lead" }>;
  readonly openThread: OpenThread;
}) {
  const { initiatives, projection, environmentId } = props.goals;
  const threads = useThreadShells();
  const scope = useGoalRequestScope();
  const sections = initiatives.map((initiative) => ({
    initiative,
    rows: initiativeGoals(projection, environmentId, initiative, threads, scope),
    stop: arcStop(projection, environmentId, initiative, threads, scope.live),
  }));
  const summary = goalSummaryParts(
    sections.flatMap(({ rows }) => rows),
    { threads, live: scope.live },
  );
  // Flags show where waiting cards do, as each thread's Collaboration lists them.
  const flagsFor: FlagsFor = scope.questionsOn.includes(environmentId)
    ? (groupId) => goalFlags(goalFlagIndex(threads), environmentId, groupId)
    : NO_FLAGS;
  return (
    <>
      <Text
        className="text-xs"
        accessibilityLabel={`Goals: ${summary.map((p) => p.text).join(", ")}`}
      >
        {summary.map((part, index) => (
          <Text key={part.text} className={TONE_CLASS[part.tone]}>
            {index > 0 ? " · " : ""}
            {part.text}
          </Text>
        ))}
      </Text>
      {sections.map(({ initiative, rows, stop }) => (
        <InitiativeSection
          key={initiative.id}
          environmentId={environmentId}
          initiative={initiative}
          rows={rows}
          stop={stop}
          threads={threads}
          flagsFor={flagsFor}
          openThread={props.openThread}
        />
      ))}
    </>
  );
}

function InitiativeSection(props: {
  readonly environmentId: EnvironmentId;
  readonly initiative: Group;
  readonly rows: readonly InitiativeGoalRow[];
  readonly stop: ArcStop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly flagsFor: FlagsFor;
  readonly openThread: OpenThread;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(false);
  const { rows, finished } = goalSheetRows(props.rows, showFinished);
  // A flag tagged with the initiative itself belongs to none of its goals, so it shows here once.
  const initiativeFlags = props.flagsFor(props.initiative.id);
  return (
    <View className="gap-1" accessibilityLabel={props.initiative.name}>
      <Text className="px-1 font-weave-bold text-xs text-foreground-muted" numberOfLines={2}>
        {props.initiative.name}
      </Text>
      {props.stop ? (
        <View className="flex-row items-center gap-1.5 px-1">
          <WorkStatusMark status="paused" size={13} />
          <Text className="text-xs text-foreground-muted">{props.stop.text}</Text>
        </View>
      ) : null}
      {initiativeFlags.length > 0 ? (
        <View className="rounded-xl bg-card px-3 py-2">
          <GoalFlagLinks flags={initiativeFlags} openThread={props.openThread} />
        </View>
      ) : null}
      <View className="overflow-hidden rounded-xl bg-card">
        {rows.length === 0 ? (
          <Text className="px-3 py-2.5 text-sm text-foreground-muted">No open goals.</Text>
        ) : (
          rows.map(({ row, context }, index) => (
            <GoalLine
              key={row.goal.id}
              row={row}
              environmentId={props.environmentId}
              initiativeId={props.initiative.id}
              context={context}
              separator={index > 0}
              expanded={expanded === row.goal.id}
              onToggle={() => setExpanded(expanded === row.goal.id ? null : row.goal.id)}
              threads={props.threads}
              flagsFor={props.flagsFor}
              openThread={props.openThread}
            />
          ))
        )}
      </View>
      {finished > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showFinished }}
          className="min-h-11 justify-center self-start px-1"
          onPress={() => setShowFinished(!showFinished)}
        >
          <Text className="text-xs text-primary-text">
            {showFinished ? "Hide" : "Show"} {finished}{" "}
            {finished === 1 ? "finished goal" : "finished goals"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Deeper subgoals keep this indent so names stay readable on a phone. */
const MAX_INDENT_DEPTH = 3;

function GoalLine(props: {
  readonly row: InitiativeGoalRow;
  readonly environmentId: EnvironmentId;
  readonly initiativeId: GroupId;
  readonly context: boolean;
  readonly separator: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly flagsFor: FlagsFor;
  readonly openThread: OpenThread;
}) {
  const { row } = props;
  const detail = goalLineDetail(row);
  const context = { threads: props.threads, live: useLiveShellEnvironments() };
  const status = goalWorkStatus(row, context);
  // An opened goal lists everything it asks.
  const [ask] = props.expanded ? [] : goalAsks(row, context);
  const progress = row.subgoals.length > 0 ? subgoalProgress(row.subgoals) : null;
  return (
    <View className={cn(props.separator && "border-t border-border-subtle")}>
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.expanded }}
          accessibilityLabel={`${row.goal.name}, ${
            props.context ? "finished, shown for its open parts" : goalWorkStatusText(row, status)
          }`}
          className={cn(
            "min-h-11 min-w-0 flex-1 flex-row items-center gap-2 py-2 pr-3 active:bg-subtle",
            props.context && "opacity-60",
          )}
          style={{ paddingLeft: 12 + Math.min(row.depth, MAX_INDENT_DEPTH) * 14 }}
          onPress={props.onToggle}
        >
          <WorkStatusMark status={status} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              className="text-sm text-foreground"
              numberOfLines={props.expanded ? undefined : 1}
            >
              {row.goal.name}
            </Text>
            {/* An opened goal answers in full below, so its summary would only repeat it. */}
            {!props.expanded && (
              <Text className={cn("text-xs", TONE_CLASS[detail.tone])} numberOfLines={1}>
                {detail.halt ? (
                  <Text className={TONE_CLASS.muted}>{`${detail.halt} · `}</Text>
                ) : null}
                {detail.text}
                {detail.at ? (
                  <>
                    {" · "}
                    <RelativeTime timestamp={detail.at} />
                  </>
                ) : null}
              </Text>
            )}
          </View>
          {progress && !props.expanded ? (
            <Text
              className="shrink-0 text-xs text-foreground-muted"
              accessibilityLabel={progress.detail}
            >
              {progress.label}
            </Text>
          ) : null}
          <SymbolView
            name={props.expanded ? "chevron.down" : "chevron.right"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
        {ask ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${GOAL_ASK_ACTION[ask.kind]}: ${ask.text}`}
            accessibilityHint={ask.kind === "question" ? "Opens the question" : "Opens the thread"}
            className="min-h-11 justify-center px-3 active:bg-subtle"
            onPress={() => props.openThread(ask.thread, goalAskTarget(ask))}
          >
            <Text className="text-sm text-warning-foreground">{GOAL_ASK_ACTION[ask.kind]}</Text>
          </Pressable>
        ) : null}
      </View>
      {props.expanded ? (
        <GoalDetails
          row={row}
          environmentId={props.environmentId}
          initiativeId={props.initiativeId}
          threads={props.threads}
          flags={props.flagsFor(row.goal.id)}
          openThread={props.openThread}
        />
      ) : null}
    </View>
  );
}

function GoalDetails(props: {
  readonly row: InitiativeGoalRow;
  readonly environmentId: EnvironmentId;
  readonly initiativeId: GroupId;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly flags: ReadonlyArray<GoalFlag>;
  readonly openThread: OpenThread;
}) {
  const { row, flags } = props;
  const [more, setMore] = useState(false);
  return (
    <View className="gap-1 px-3 pb-3">
      <MobileGoalAnswers
        row={row}
        environmentId={props.environmentId}
        threads={props.threads}
        openFlags={flags.filter(({ flag }) => flag.state === "open").length}
        openThread={props.openThread}
        onOpenMore={() => setMore(true)}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`More about ${row.goal.name}`}
        accessibilityState={{ expanded: more }}
        className="min-h-11 flex-row items-center gap-1 self-start"
        onPress={() => setMore(!more)}
      >
        <Text className="text-sm text-primary-text">More</Text>
        <SymbolView
          name={more ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-primary-text"
        />
      </Pressable>
      {more ? (
        <View className="gap-3">
          <GoalFlagLinks flags={flags} openThread={props.openThread} />
          <GoalNote
            goal={row.goal}
            environmentId={props.environmentId}
            openThread={props.openThread}
          />
          <DetailSection title="History">
            <MobileGoalTimeline
              row={row}
              environmentId={props.environmentId}
              initiativeId={props.initiativeId}
            />
          </DetailSection>
          <Assignments row={row} threads={props.threads} openThread={props.openThread} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Passages flagged for the goal or initiative, each opening its thread, whose Collaboration shows the passage;
 * received and dismissed ones fold below so they stay reachable.
 */
function GoalFlagLinks(props: {
  readonly flags: ReadonlyArray<GoalFlag>;
  readonly openThread: OpenThread;
}) {
  const [showSettled, setShowSettled] = useState(false);
  if (props.flags.length === 0) return null;
  const { open, settled } = goalFlagLinks(props.flags);
  const links = (list: typeof open) =>
    list.map((link) => (
      <ThreadLinkRow
        key={link.key}
        label={link.label}
        note={link.note}
        onPress={() => props.openThread(link.thread)}
      />
    ));
  return (
    <DetailSection title="Flagged for you">
      {links(open)}
      {settled.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showSettled }}
          className="min-h-11 justify-center self-start"
          onPress={() => setShowSettled(!showSettled)}
        >
          <Text className="text-xs text-primary-text">
            {showSettled
              ? "Hide received and dismissed"
              : `${settled.length} received or dismissed`}
          </Text>
        </Pressable>
      ) : null}
      {showSettled ? links(settled) : null}
    </DetailSection>
  );
}

function Assignments(props: {
  readonly row: InitiativeGoalRow;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly openThread: OpenThread;
}) {
  const [showOlder, setShowOlder] = useState(false);
  if (props.row.assignments.length === 0)
    return <Text className="text-xs text-foreground-muted">No thread linked yet.</Text>;
  const { live, unknown, past } = assignmentSections(props.row.assignments);
  const recent = past.slice(0, RECENT_LIMIT);
  const older = past.slice(RECENT_LIMIT);
  const tiles = (list: readonly InitiativeGoalRow["assignments"][number][]) =>
    list.map((assignment) => (
      <AssignmentRow
        key={assignment.link.id}
        assignment={assignment}
        onPress={() => props.openThread(assignment.link.thread)}
      />
    ));
  return (
    <>
      <DetailSection title="Now">
        {live.length > 0 ? (
          tiles(live)
        ) : (
          <Text className="text-xs text-foreground-muted">
            {unknown.length > 0
              ? "No linked thread is known to be running now."
              : "No linked thread is running now."}
          </Text>
        )}
      </DetailSection>
      {unknown.length > 0 ? (
        <DetailSection title="State unknown">{tiles(unknown)}</DetailSection>
      ) : null}
      {recent.length > 0 ? (
        <DetailSection title="Recent threads">
          {tiles(recent)}
          {older.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showOlder }}
              className="min-h-11 justify-center self-start"
              onPress={() => setShowOlder(!showOlder)}
            >
              <Text className="text-xs text-primary-text">
                {showOlder ? "Hide older" : `${older.length} older`}
              </Text>
            </Pressable>
          ) : null}
          {showOlder ? tiles(older) : null}
        </DetailSection>
      ) : null}
    </>
  );
}

function AssignmentRow(props: {
  readonly assignment: InitiativeGoalRow["assignments"][number];
  readonly onPress: () => void;
}) {
  const { relation, shell, state, at } = props.assignment;
  const title = shell?.title ?? "Thread";
  const workStatus = assignmentWorkStatus(state);
  const role = relation === "watches" ? "Watching" : (shell?.delegateRole ?? null);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${relation === "watches" ? "watching" : "helping"}, ${assignmentStateLabel(state)}`}
      accessibilityHint="Opens the thread"
      className="min-h-11 flex-row items-center gap-2 rounded-lg px-1 py-1.5 active:bg-subtle"
      onPress={props.onPress}
    >
      <WorkStatusMark status={workStatus} size={13} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm text-foreground" numberOfLines={1}>
          {title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {role ? `${role} · ` : ""}
          <Text className={WORK_STATUS_TEXT_CLASS[WORK_STATUS[workStatus].tone]}>
            {assignmentStateLabel(state)}
          </Text>
          {at ? (
            <>
              {" · "}
              <RelativeTime timestamp={at} />
            </>
          ) : null}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

/** The user's message behind a decision that an agent recorded as theirs, or that none is known. */
function DecisionBasis(props: {
  readonly basis: GoalDecisionBasis;
  readonly source: GoalDecision["source"];
  readonly openThread: OpenThread;
}) {
  const { state, message } = props.basis;
  const named = message ?? (state === "not_yours" ? props.source : undefined);
  const messageId = named?.messageId;
  const link = messageId ? (
    <ThreadLinkRow
      label="Go to the message"
      onPress={() => {
        const { environmentId, threadId } = message?.thread ?? props.source!;
        const thread = { environmentId, threadId };
        requestThreadMessageJump(scopedThreadKey(thread), messageId);
        props.openThread(thread);
      }}
    />
  ) : null;
  if (state !== "yours")
    return (
      <View className="gap-1">
        <Text className="text-sm text-foreground">{DECISION_WITHOUT_WORDS[state]}</Text>
        {link}
      </View>
    );
  if (message === null) return null;
  return (
    <View className="gap-1">
      <Text className="text-xs text-foreground-muted">
        {message.text === "" && message.answers.length > 0 ? "Your answer" : "Your message"}
      </Text>
      <DecisionMessage message={message} />
      {link}
    </View>
  );
}

function GoalNote(props: {
  readonly goal: Group;
  readonly environmentId: EnvironmentId;
  readonly openThread: OpenThread;
}) {
  const sources = useGoalDecisionSources(props.environmentId, props.goal);
  const decisions = [...(props.goal.decisions ?? [])].sort(
    (a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
  );
  return (
    <>
      <DetailSection title="Note">
        <Text className="text-sm text-foreground-secondary" selectable>
          {props.goal.notes || "No note yet."}
        </Text>
        {props.goal.trackerLinks.length > 0 ? (
          <View className="flex-row flex-wrap gap-x-3">
            {props.goal.trackerLinks.map((link) => (
              <TrackerLink key={link.id} link={link} />
            ))}
          </View>
        ) : null}
      </DetailSection>
      {decisions.length > 0 && (
        <DetailSection title="Decisions">
          {decisions.map((decision) => {
            const basis = sources?.find(
              ({ decisionId, version }) =>
                decisionId === decision.id && version === decision.version,
            );
            return (
              <View key={decision.id} className="gap-1 py-1">
                <Text className="text-xs text-foreground-muted">
                  {
                    { product: "Product", design: "Design", engineering: "Engineering" }[
                      decision.kind
                    ]
                  }{" "}
                  · Version {decision.version}
                  {decision.withdrawn ? " · Withdrawn" : ""} ·{" "}
                  <RelativeTime timestamp={decision.recordedAt} />
                </Text>
                <Text selectable className="font-weave-medium text-sm text-foreground">
                  {decision.choice}
                </Text>
                {basis && (
                  <DecisionBasis
                    basis={basis}
                    source={decision.source}
                    openThread={props.openThread}
                  />
                )}
                <Text selectable className="text-sm text-foreground-secondary">
                  {decision.rationale}
                </Text>
                {decision.alternative && (
                  <Text selectable className="text-xs text-foreground-secondary">
                    Rejected alternative · {decision.alternative}
                  </Text>
                )}
                {decision.reconsiderWhen && (
                  <Text selectable className="text-xs text-foreground-secondary">
                    Revisit when · {decision.reconsiderWhen}
                  </Text>
                )}
                <Text className="text-xs text-foreground-muted">
                  {decision.decidedBy === "user" ? "User choice" : "Agent choice"} ·{" "}
                  {decision.recordedBy.kind === "user"
                    ? "Recorded by a user"
                    : decision.recordedBy.kind === "thread"
                      ? "Recorded by an agent"
                      : "Transferred record"}
                  {!basis && decision.source?.questionRef && ` · ${decision.source.questionRef}`}
                </Text>
              </View>
            );
          })}
        </DetailSection>
      )}
    </>
  );
}

function TrackerLink(props: { readonly link: GroupTrackerLink }) {
  const url = props.link.url && /^https?:\/\//i.test(props.link.url) ? props.link.url : null;
  if (!url) return <Text className="text-xs text-foreground-secondary">{props.link.key}</Text>;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint="Opens the ticket in the browser"
      className="min-h-11 flex-row items-center gap-1"
      onPress={() => void tryOpenExternalUrl(url, "markdown-link")}
    >
      <Text className="text-xs text-primary-text">{props.link.key}</Text>
      <SymbolView name="arrow.up.right" size={10} tintColorClassName="accent-primary-text" />
    </Pressable>
  );
}

function DetailSection(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1">
      <Text className="font-weave-medium text-xs text-foreground-muted">{props.title}</Text>
      {props.children}
    </View>
  );
}

function ThreadLinkRow(props: {
  readonly label: string;
  readonly note?: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint="Opens the thread"
      className="min-h-11 flex-row items-center gap-2 rounded-lg px-1 py-1.5 active:bg-subtle"
      onPress={props.onPress}
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm text-primary-text" numberOfLines={2}>
          {props.label}
        </Text>
        {props.note ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.note}
          </Text>
        ) : null}
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}
