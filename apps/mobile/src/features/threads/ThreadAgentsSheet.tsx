import { useAtomValue } from "@effect/atom-react";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@weave/client-runtime/state/subagentRuntime";
import type { ThreadTurnSubagents } from "@weave/client-runtime/state/thread-subagents";
import { arrayElementsEqual } from "@weave/client-runtime/state/entities";
import { threadRuntimeIsActive } from "@weave/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@weave/contracts";
import { deriveSubagentElapsedMs, formatDuration } from "@weave/shared/orchestrationTiming";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useMemo } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useEnvironments } from "../../state/environments";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { SubagentRow } from "./SubagentRow";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { SubagentStopButton } from "./SubagentStopButton";
import { ThreadWorkflowGroup } from "./ThreadWorkflowGroup";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  splitWorkingAgents,
  subagentThreadTarget,
  threadAgentRows,
} from "./threadAgentsPresentation";

import { useOpenThreadInspector } from "./thread-inspector-navigation";

type AgentsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const EMPTY_TURN_SUBAGENTS_ATOM = Atom.make<ThreadTurnSubagents | null>(null).pipe(
  Atom.withLabel("mobile-thread-turn-subagents:empty"),
);
const NO_LINKED_AGENTS: ReadonlyArray<EnvironmentThreadShell> = [];
const emptyLinkedAgentsAtom = Atom.make(NO_LINKED_AGENTS);
const linkedAgentsAtom = Atom.family((parentKey: string) => {
  let previous = NO_LINKED_AGENTS;
  return Atom.make((get) => {
    const linked = get(environmentThreadShells.quietThreadShellsAtom).filter((thread) => {
      if (thread.archivedAt !== null) return false;
      const delegated = thread.delegatedFrom;
      if (delegated) {
        return scopedThreadKey(delegated.environmentId, delegated.threadId) === parentKey;
      }
      return (
        thread.lineage.relationshipToParent === "subagent" &&
        thread.lineage.parentThreadId !== null &&
        scopedThreadKey(thread.environmentId, thread.lineage.parentThreadId) === parentKey
      );
    });
    if (!arrayElementsEqual(previous, linked)) previous = linked;
    return previous;
  }).pipe(Atom.setIdleTTL(0));
});

export function useThreadAgents(target: AgentsTarget | null) {
  const turn = useAtomValue(
    target === null
      ? EMPTY_TURN_SUBAGENTS_ATOM
      : environmentThreadDetails.turnSubagentsAtom(target),
  );
  const linked = useAtomValue(
    target
      ? linkedAgentsAtom(scopedThreadKey(target.environmentId, target.threadId))
      : emptyLinkedAgentsAtom,
  );
  return threadAgentRows(target?.environmentId, turn, linked);
}

export function ThreadAgentsSheet({ route }: StaticScreenProps<AgentsTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const insets = useSafeAreaInsets();
  const { subagents, linkedAgents, liveCount } = useThreadAgents(target);
  const { presentationById } = useEnvironments();
  const workflowGroups = useMemo(
    () =>
      new Map(
        deriveWorkflowGroups(projectedSubagentsToRuntime(subagents)).map((group) => [
          group.workflow.id,
          group,
        ]),
      ),
    [subagents],
  );

  const openChildThread = (child: { environmentId: EnvironmentId; threadId: ThreadId }) => {
    void Haptics.selectionAsync();
    if (
      openInspector(target, {
        type: "thread",
        environmentId: child.environmentId,
        threadId: child.threadId,
      })
    )
      return;
    // Replace this leaf sheet so the child enters the workspace stack expected by Home's Back button.
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };

  const sections = splitWorkingAgents(subagents, linkedAgents);
  const renderSubagent = (subagent: OrchestrationV2Subagent) => {
    const group = workflowGroups.get(subagent.id);
    return group === undefined ? (
      <View key={subagent.id} className="border-b border-border">
        <AgentRow
          subagent={subagent}
          environmentId={target.environmentId}
          tickSeconds={liveCount > 0}
          onOpen={openChildThread}
        />
      </View>
    ) : (
      <ThreadWorkflowGroup
        key={subagent.id}
        environmentId={target.environmentId}
        subagent={subagent}
        group={group}
        onOpen={(threadId) => openChildThread({ environmentId: target.environmentId, threadId })}
      />
    );
  };
  const renderLinked = (thread: (typeof linkedAgents)[number]) => (
    <Pressable
      key={scopedThreadKey(thread.environmentId, thread.id)}
      accessibilityRole="link"
      accessibilityHint="Opens this agent's thread"
      onPress={() => openChildThread({ environmentId: thread.environmentId, threadId: thread.id })}
      className="flex-row items-center gap-3 border-b border-border py-3.5 active:opacity-70"
    >
      <SymbolView name="person.2" size={18} tintColorClassName="accent-icon-muted" />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text>{thread.title}</Text>
        <Text className="text-xs text-foreground-muted">
          {[
            threadRuntimeIsActive(thread.runtime) ? "Working" : null,
            presentationById.get(thread.environmentId)?.entry.target.label,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      // UIKit must inset content beneath the floating translucent iOS header.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {subagents.length === 0 && linkedAgents.length === 0 ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">
          No agents in this turn.
        </Text>
      ) : (
        (["working", "earlier"] as const).map((section) => {
          const rows = sections[section];
          if (rows.subagents.length === 0 && rows.linked.length === 0) return null;
          return (
            <View key={section}>
              <Text
                accessibilityRole="header"
                className="pb-1 pt-4 font-weave-bold text-xs text-foreground-muted"
              >
                {section === "working" ? "Working" : "Earlier"}
              </Text>
              {rows.subagents.map(renderSubagent)}
              {rows.linked.map(renderLinked)}
            </View>
          );
        })
      )}
    </ScrollView>
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title="Agents" onClose={() => navigation.goBack()} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function AgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: OrchestrationV2Subagent;
  readonly tickSeconds: boolean;
  readonly onOpen: (child: { environmentId: EnvironmentId; threadId: ThreadId }) => void;
}) {
  const { subagent } = props;
  const { presentationById } = useEnvironments();
  const target = subagentThreadTarget(subagent, props.environmentId, (id) =>
    presentationById.has(id),
  );

  const row = (
    <View className="py-3.5">
      <SubagentRow
        environmentId={props.environmentId}
        subagent={subagent}
        canOpenRemote={target !== null}
        elapsed={<AgentElapsed subagent={subagent} tickSeconds={props.tickSeconds} />}
      />
    </View>
  );

  const content =
    target === null ? (
      <View
        accessible
        className="min-w-0 flex-1"
        accessibilityHint={
          subagent.remoteChild === undefined
            ? "Provider-managed agent. Its work appears in the transcript."
            : `Runs on ${subagent.remoteChild.label}. Connect to it to open its thread.`
        }
      >
        {row}
      </View>
    ) : (
      <Pressable
        accessibilityRole="link"
        accessibilityHint="Opens this agent's thread"
        onPress={() => props.onOpen(target)}
        className="min-w-0 flex-1 active:opacity-70"
      >
        {row}
      </Pressable>
    );

  return (
    <View className="flex-row items-center">
      {content}
      <SubagentStopButton environmentId={props.environmentId} subagent={subagent} />
    </View>
  );
}

function AgentElapsed(props: {
  readonly subagent: OrchestrationV2Subagent;
  readonly tickSeconds: boolean;
}) {
  const elapsed = useSubagentElapsed(props.subagent, props.tickSeconds);
  return elapsed === null ? null : (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
  );
}

function useSubagentElapsed(
  subagent: Pick<OrchestrationV2Subagent, "status" | "startedAt" | "completedAt">,
  tickSeconds: boolean,
): string | null {
  const running = isOrchestrationV2WorkActive(subagent.status);
  const nowMs = useVisibleSecondClock(tickSeconds && running);
  const elapsedMs = deriveSubagentElapsedMs(
    {
      status: subagent.status,
      startedAt: subagent.startedAt === null ? null : DateTime.formatIso(subagent.startedAt),
      completedAt: subagent.completedAt === null ? null : DateTime.formatIso(subagent.completedAt),
    },
    nowMs,
  );
  return elapsedMs === null || elapsedMs === 0 ? null : formatDuration(elapsedMs);
}
