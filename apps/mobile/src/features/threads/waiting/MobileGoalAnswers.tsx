import {
  GOAL_ASK_ACTION,
  goalAskDetail,
  goalBrief,
  goalCheckDetail,
  goalLeadingChecks,
  goalProofLabel,
  goalTimeline,
  type GoalAsk,
  type GoalBrief,
} from "@weave/client-runtime/goal-brief";
import { assignmentStateLabel } from "@weave/client-runtime/goal-runtime";
import type { InitiativeGoalRow } from "@weave/client-runtime/goals";
import type { GoalCheck, ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { useNowMinuteMs } from "../../../lib/clock";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useThreadQuestionsWorkspace } from "../../../state/thread-questions";

type OpenThread = (thread: ScopedThreadRef) => void;

const CHECK_LABEL: Record<GoalCheck["status"], string> = {
  failed: "Failed",
  running: "Being checked",
  pending: "Not checked yet",
  passed: "Passed",
  waived: "Waived",
  skipped: "Skipped",
};

/** Asks listed before the rest fold behind a count. */
const ASK_LIMIT = 2;
/** Steps shown before the earlier ones are asked for. */
const STEP_LIMIT = 6;

/** An opened goal in three answers: what is happening, what it needs from you, what proves it. */
export function MobileGoalAnswers(props: {
  readonly row: InitiativeGoalRow;
  readonly openFlags: number;
  readonly openThread: OpenThread;
}) {
  const brief = goalBrief(props.row, useNowMinuteMs());
  if (brief.blank && props.openFlags === 0)
    return <Text className="text-sm text-foreground-muted">No note, checks or questions yet</Text>;
  return (
    <View className="gap-2">
      <Now brief={brief} openThread={props.openThread} />
      {brief.closed ? null : (
        <You brief={brief} openFlags={props.openFlags} openThread={props.openThread} />
      )}
      <Proof row={props.row} brief={brief} />
    </View>
  );
}

function Answer(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="flex-row gap-3">
      <Text className="w-12 shrink-0 text-sm text-foreground-muted">{props.label}</Text>
      <View className="min-w-0 flex-1 gap-1">{props.children}</View>
    </View>
  );
}

function Age(props: { readonly at: string | null }) {
  return props.at ? (
    <Text className="text-xs text-foreground-muted">
      {" "}
      <RelativeTime timestamp={props.at} />
    </Text>
  ) : null;
}

function MoreButton(props: {
  readonly expanded: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      className="min-h-11 justify-center self-start"
      onPress={props.onPress}
    >
      <Text className="text-xs text-primary-text">{props.label}</Text>
    </Pressable>
  );
}

function Now(props: { readonly brief: GoalBrief; readonly openThread: OpenThread }) {
  const { now, earlier, threads, closed } = props.brief;
  const [first] = threads;
  return (
    <Answer label={closed ? "Result" : "Now"}>
      {now ? (
        <Text
          className={cn("text-sm", now.quiet ? "text-foreground-muted" : "text-foreground")}
          numberOfLines={5}
        >
          {now.text}
          <Age at={now.at} />
        </Text>
      ) : null}
      {first ? (
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Opens the thread"
          className="min-h-11 justify-center active:bg-subtle"
          onPress={() => props.openThread(first.link.thread)}
        >
          <Text className="text-sm text-primary-text">
            {first.shell?.title ?? "A thread"} {assignmentStateLabel(first.state)}
            {threads.length > 1 ? ` · ${threads.length - 1} more` : ""}
          </Text>
        </Pressable>
      ) : null}
      {earlier ? (
        <Text className="text-sm text-foreground-muted" numberOfLines={3}>
          Last note
          <Age at={earlier.at} />: {earlier.text}
        </Text>
      ) : null}
    </Answer>
  );
}

function Ask(props: { readonly ask: GoalAsk; readonly openThread: OpenThread }) {
  const { ask } = props;
  const { workspace } = useThreadQuestionsWorkspace(ask.kind === "question" ? ask.thread : null);
  const { text, suggestion } = goalAskDetail(ask, workspace?.questions);
  const action = GOAL_ASK_ACTION[ask.kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${action}: ${text}${suggestion ? `. Suggested: ${suggestion}` : ""}`}
      accessibilityHint="Opens the thread"
      className="min-h-11 flex-row items-start gap-3 active:bg-subtle"
      onPress={() => props.openThread(ask.thread)}
    >
      <View className="min-w-0 flex-1">
        <Text className="font-weave-medium text-sm text-foreground" numberOfLines={5}>
          {text}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {suggestion ? `Suggested: ${suggestion}` : null}
          <Age at={ask.at} />
        </Text>
      </View>
      <Text className="shrink-0 text-sm text-warning-foreground">{action}</Text>
    </Pressable>
  );
}

function You(props: {
  readonly brief: GoalBrief;
  readonly openFlags: number;
  readonly openThread: OpenThread;
}) {
  const { asks, unexplained, unsure } = props.brief;
  const { openFlags } = props;
  const [all, setAll] = useState(false);
  const hidden = asks.length - ASK_LIMIT;
  const quiet = unexplained
    ? "Marked as needing you, without saying why"
    : unsure
      ? "Some questions can't be read right now"
      : asks.length === 0 && openFlags === 0
        ? "Nothing needed"
        : null;
  return (
    <Answer label="You">
      {(all ? asks : asks.slice(0, ASK_LIMIT)).map((ask) => (
        <Ask key={ask.id} ask={ask} openThread={props.openThread} />
      ))}
      {hidden > 0 ? (
        <MoreButton
          expanded={all}
          label={all ? "Show fewer" : `${hidden} more for you`}
          onPress={() => setAll(!all)}
        />
      ) : null}
      {openFlags > 0 ? (
        <Text className="text-sm text-foreground">
          {openFlags === 1 ? "1 passage" : `${openFlags} passages`} flagged for you, under More
        </Text>
      ) : null}
      {quiet ? <Text className="text-sm text-foreground-muted">{quiet}</Text> : null}
    </Answer>
  );
}

function EvidenceLink(props: { readonly check: GoalCheck }) {
  const { url, title } = props.check;
  if (!url) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open evidence for ${title}`}
      accessibilityHint="Opens in the browser"
      hitSlop={12}
      onPress={() => void tryOpenExternalUrl(url, "markdown-link")}
    >
      <Text className="text-xs text-primary-text">Open</Text>
    </Pressable>
  );
}

function CheckRow(props: { readonly check: GoalCheck; readonly full: boolean }) {
  const { check } = props;
  const detail = goalCheckDetail(check, props.full);
  return (
    <View className="flex-row items-start gap-3">
      <View className="min-w-0 flex-1">
        <Text className="text-sm text-foreground">{check.title}</Text>
        <Text className="text-xs text-foreground-muted">
          <Text className={check.status === "failed" ? "text-danger-foreground" : undefined}>
            {CHECK_LABEL[check.status]}
          </Text>
          {detail ? ` · ${detail}` : null}
        </Text>
      </View>
      <EvidenceLink check={check} />
    </View>
  );
}

function Proof(props: { readonly row: InitiativeGoalRow; readonly brief: GoalBrief }) {
  const { brief } = props;
  const [all, setAll] = useState(false);
  const leading = goalLeadingChecks(brief);
  const hidden = brief.checks.length - leading.length;
  return (
    <Answer label="Proof">
      <Text className="text-sm text-foreground-secondary">
        {goalProofLabel(brief, props.row.goal)}
      </Text>
      {(all ? brief.checks : leading).map((check) => (
        <CheckRow key={check.id} check={check} full={all} />
      ))}
      {hidden > 0 ? (
        <MoreButton
          expanded={all}
          label={all ? "Show fewer checks" : `Show all ${brief.checks.length} checks`}
          onPress={() => setAll(!all)}
        />
      ) : null}
    </Answer>
  );
}

/** What has happened on a goal, newest first, each step with what proves it. */
export function MobileGoalTimeline(props: { readonly row: InitiativeGoalRow }) {
  const [all, setAll] = useState(false);
  const steps = goalTimeline(props.row);
  const hidden = steps.length - STEP_LIMIT;
  return (
    <View className="gap-2">
      {(all ? steps : steps.slice(0, STEP_LIMIT)).map(({ id, at, text, tone, proof }) => {
        const detail = proof && goalCheckDetail(proof, true);
        return (
          <View key={id} className="flex-row items-start gap-3">
            <View className="min-w-0 flex-1">
              <Text className="text-sm text-foreground">{text}</Text>
              <Text className="text-xs text-foreground-muted">
                {proof && tone !== "part" ? (
                  <Text className={tone === "failed" ? "text-danger-foreground" : undefined}>
                    {CHECK_LABEL[proof.status]}
                    {detail ? ` · ${detail}` : ""}
                    {" · "}
                  </Text>
                ) : null}
                <RelativeTime timestamp={at} />
              </Text>
            </View>
            {proof ? <EvidenceLink check={proof} /> : null}
          </View>
        );
      })}
      {hidden > 0 ? (
        <MoreButton
          expanded={all}
          label={all ? "Show fewer" : `${hidden} earlier ${hidden === 1 ? "step" : "steps"}`}
          onPress={() => setAll(!all)}
        />
      ) : null}
    </View>
  );
}
