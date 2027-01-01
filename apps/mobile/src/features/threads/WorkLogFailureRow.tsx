import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
} from "@weave/contracts";
import { unexplainedFailureHelp } from "@weave/shared/unexplainedFailure";
import * as Haptics from "expo-haptics";
import { type ReactNode, useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { environmentLabelsAtom } from "../../state/environment-labels";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkLogIconSlot, WorkLogPressable } from "./work-log-layout";

/** From here on the time leaves no room for the longest word of a title beside it. */
const TIME_BELOW_FONT_SCALE = 1.4;

function WorkspacePreparationRetryButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}) {
  const retryable = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, props.threadId)),
    (thread) => {
      const run = thread?.projection.runs.find((candidate) => candidate.id === props.runId);
      return run?.status === "failed" && run.workspacePreparation !== undefined;
    },
  );
  const retry = useAtomCommand(threadEnvironment.retryWorkspacePreparation, "retry setup");
  const [busy, setBusy] = useState(false);
  if (!retryable) return null;
  return (
    <View className="mb-1 ml-7.5 mt-1">
      <Button
        label="Retry"
        tone="secondary"
        accessibilityLabel="Retry workspace preparation"
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void Haptics.selectionAsync();
          void retry({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, runId: props.runId },
          }).finally(() => setBusy(false));
        }}
        icon="arrow.clockwise"
      />
    </View>
  );
}

/** What went wrong in a turn, with Retry when the chat's workspace could not be prepared. */
export function WorkLogFailureRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
  readonly summary: string;
  readonly createdAt: string;
  readonly icon: ReactNode;
  readonly copied: boolean;
  readonly onCopy: () => void;
}) {
  const { failure, runId, threadId } = props.item;
  const timeBelow = useWindowDimensions().fontScale > TIME_BELOW_FONT_SCALE;
  const warning = failure.class === "usage_limit";
  const computer = useAtomValue(environmentLabelsAtom).get(props.environmentId);
  const message = useAtomValue(
    serverEnvironment.providersValueAtom(props.environmentId),
    (providers) =>
      unexplainedFailureHelp(props.item, providers ?? [], computer)?.message ?? failure.message,
  );
  const timestamp = new Date(props.createdAt);
  // The reset time is the viewer's local time; naming the zone keeps it unambiguous.
  const resetTime = failure.resetAt
    ? `${new Date(failure.resetAt).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })} (${new Intl.DateTimeFormat().resolvedOptions().timeZone})`
    : null;
  const label = warning
    ? `Usage limit reached.${resetTime ? ` Retry after ${resetTime}.` : ""}`
    : props.summary;
  const time = (
    <Text
      accessibilityLabel={timestamp.toLocaleString()}
      className={cn("text-xs text-foreground-muted", timeBelow ? "ml-7" : "shrink-0")}
    >
      {timestamp.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </Text>
  );
  return (
    <View>
      <WorkLogPressable
        accessibilityLabel={warning ? label : `${props.summary}: ${message}`}
        accessibilityHint="Long press to copy."
        onLongPress={props.onCopy}
      >
        <View className="flex-1 py-1">
          <View className="flex-row items-center gap-1.5">
            <WorkLogIconSlot>{props.icon}</WorkLogIconSlot>
            <Text
              className={cn(
                "min-w-0 flex-1 font-weave-medium text-sm",
                warning ? "text-warning-foreground" : "text-adaptive-rose-600-400",
              )}
            >
              {label}
            </Text>
            {props.copied ? (
              <Text className="pr-1 font-weave-medium text-3xs text-adaptive-emerald-600-400">
                Copied
              </Text>
            ) : null}
            {timeBelow ? null : time}
          </View>
          {timeBelow ? time : null}
          {!warning ? (
            <Text selectable className="ml-7 text-sm text-foreground">
              {message}
            </Text>
          ) : null}
        </View>
      </WorkLogPressable>
      {/* Outside the row, because a screen reader reads that as one element and skips what is in it. */}
      {failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE && runId !== null ? (
        <WorkspacePreparationRetryButton
          environmentId={props.environmentId}
          threadId={threadId}
          runId={runId}
        />
      ) : null}
    </View>
  );
}
