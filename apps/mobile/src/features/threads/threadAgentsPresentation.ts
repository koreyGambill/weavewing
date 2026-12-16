import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentDetailPreview,
} from "@weave/client-runtime/state/subagent-display";
import {
  isActiveSubagentStatus,
  type RuntimeSubagent,
  type SubagentWorkflowGroup,
} from "@weave/client-runtime/state/subagentRuntime";
import { REASONING_EFFORT_OPTION_IDS } from "@weave/client-runtime/state/thread-execution";
import { threadRuntimeIsActive } from "@weave/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  resolveSubagentPillSegment,
  type ThreadTurnSubagents,
} from "@weave/client-runtime/state/thread-subagents";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ServerProvider,
  type ThreadId,
} from "@weave/contracts";
import { resolveSelectableModel } from "@weave/shared/model";
import { scopedThreadKey } from "../../lib/scopedEntities";

const PROMPT_TITLE_LIMIT = 80;
const NO_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

export function threadAgentRows(
  environmentId: EnvironmentId | undefined,
  turn: ThreadTurnSubagents | null,
  linkedThreads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const subagents = turn?.subagents ?? NO_SUBAGENTS;
  const represented = new Set(
    environmentId === undefined
      ? []
      : subagents.flatMap((agent) => {
          const child = subagentThreadTarget(agent, environmentId, () => true);
          return child ? [scopedThreadKey(child.environmentId, child.threadId)] : [];
        }),
  );
  const linkedAgents = linkedThreads.filter(
    (thread) => !represented.has(scopedThreadKey(thread.environmentId, thread.id)),
  );
  const liveCount =
    (turn?.liveCount ?? 0) +
    linkedAgents.filter((thread) => threadRuntimeIsActive(thread.runtime)).length;
  const total = subagents.length + linkedAgents.length;
  const segment =
    linkedAgents.length === 0
      ? resolveSubagentPillSegment(turn)
      : liveCount > 0
        ? {
            label: `${liveCount}/${total}`,
            accessibilityLabel: `${liveCount} of ${total} agents working`,
          }
        : {
            label: String(total),
            accessibilityLabel: `${total} ${total === 1 ? "agent" : "agents"}`,
          };
  return { subagents, linkedAgents, liveCount, segment };
}

/**
 * The agents sheet's rows split into those working now and earlier ones, so running agents never
 * hide among finished sessions. Each list keeps its order.
 */
export function splitWorkingAgents<
  S extends Pick<OrchestrationV2Subagent, "status">,
  L extends { readonly runtime: Parameters<typeof threadRuntimeIsActive>[0] },
>(subagents: ReadonlyArray<S>, linked: ReadonlyArray<L>) {
  const working = (agent: S) => isOrchestrationV2WorkActive(agent.status);
  const linkedWorking = (thread: L) => threadRuntimeIsActive(thread.runtime);
  return {
    working: { subagents: subagents.filter(working), linked: linked.filter(linkedWorking) },
    earlier: {
      subagents: subagents.filter((agent) => !working(agent)),
      linked: linked.filter((thread) => !linkedWorking(thread)),
    },
  };
}

export type SubagentRowTone = "working" | "completed" | "failed" | "stopped";

export interface SubagentRowPresentation {
  readonly title: string;
  readonly detail: string | null;
  readonly statusLabel: string;
  readonly tone: SubagentRowTone;
  readonly live: boolean;
  readonly canOpenThread: boolean;
  /** The linked environment the task runs in, when it runs in one. */
  readonly runsOn: string | null;
}

/**
 * Where an agent's thread opens: here, or in the linked environment that runs
 * it. Null when there is no thread, or this app is not connected to that
 * environment.
 */
export function subagentThreadTarget(
  subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
  environmentId: EnvironmentId,
  isKnownEnvironment: (environmentId: EnvironmentId) => boolean,
): { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null {
  if (subagent.childThreadId !== null) {
    return { environmentId, threadId: subagent.childThreadId };
  }
  const remote = subagent.remoteChild;
  return remote !== undefined && isKnownEnvironment(remote.environmentId)
    ? { environmentId: remote.environmentId, threadId: remote.threadId }
    : null;
}

function rowTitle(subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">): string {
  const title = subagent.title?.trim();
  if (title) return formatSubagentDisplayTitle(title);
  const prompt = subagent.prompt.trim();
  if (prompt.length === 0) return "Subagent";
  return prompt.length > PROMPT_TITLE_LIMIT
    ? `${prompt.slice(0, PROMPT_TITLE_LIMIT - 3)}...`
    : prompt;
}

function rowTone(status: OrchestrationV2Subagent["status"]): SubagentRowTone {
  if (isActiveSubagentStatus(status)) return "working";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "stopped";
}

function rowStatusLabel(status: OrchestrationV2Subagent["status"]): string {
  switch (status) {
    case "pending":
    case "running":
      return "Working";
    case "waiting":
      return "Waiting";
    case "idle":
      return "Idle";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "interrupted":
      return "Interrupted";
  }
}

export function resolveSubagentRowPresentation(
  subagent: Pick<
    OrchestrationV2Subagent,
    "title" | "prompt" | "status" | "progress" | "result" | "childThreadId" | "remoteChild"
  >,
  canOpenRemote = false,
): SubagentRowPresentation {
  const live = isActiveSubagentStatus(subagent.status);
  return {
    title: rowTitle(subagent),
    detail: subagentDetailPreview(subagent),
    statusLabel: rowStatusLabel(subagent.status),
    tone: rowTone(subagent.status),
    live,
    canOpenThread:
      subagent.childThreadId !== null || (subagent.remoteChild !== undefined && canOpenRemote),
    runsOn: subagent.remoteChild?.label ?? null,
  };
}

export type WorkflowRailTone = SubagentRowTone | "queued";

export interface WorkflowRailItem {
  readonly key: string;
  readonly title: string;
  readonly members: ReadonlyArray<RuntimeSubagent>;
  readonly completedCount: number;
  readonly tone: WorkflowRailTone;
}

function railTone(members: ReadonlyArray<RuntimeSubagent>): WorkflowRailTone {
  if (members.every((member) => member.status === "pending")) return "queued";
  if (members.some((member) => isActiveSubagentStatus(member.status) || member.status === "idle")) {
    return "working";
  }
  if (members.some((member) => member.status === "failed")) return "failed";
  return members.every((member) => member.status === "completed") ? "completed" : "stopped";
}

export function workflowRail(group: SubagentWorkflowGroup): ReadonlyArray<WorkflowRailItem> {
  const items = group.phases.map((phase) => ({
    key: String(phase.index),
    title: phase.title,
    members: phase.members,
  }));
  if (group.unphasedMembers.length > 0) {
    items.push({
      key: "unphased",
      title: items.length === 0 ? "Agents" : "Other",
      members: group.unphasedMembers,
    });
  }
  return items.map((item) => ({
    ...item,
    completedCount: item.members.filter((member) => member.status === "completed").length,
    tone: railTone(item.members),
  }));
}

export function nextWorkflowSelection(
  rail: ReadonlyArray<WorkflowRailItem>,
  selected: string | null,
  tapped?: string,
): string | null {
  const open = rail.some((item) => item.key === selected) ? selected : null;
  if (tapped !== undefined) return tapped === open ? null : tapped;
  if (open !== null) return null;
  const filled = rail.filter((item) => item.members.length > 0);
  return (
    (
      filled.find((item) => item.tone === "working") ??
      filled.find((item) => item.tone === "failed") ??
      filled.at(-1)
    )?.key ?? null
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function workflowMemberMetadata(
  member: Pick<RuntimeSubagent, "model" | "effort" | "speed">,
  provider: Pick<ServerProvider, "driver" | "models"> | undefined,
) {
  const model = member.model?.trim()
    ? resolveSubagentMetadata({ model: member.model, provider }).modelLabel
    : null;
  const slug = provider
    ? resolveSelectableModel(provider.driver, member.model, provider.models)
    : null;
  const effortChoice = provider?.models
    .find((candidate) => candidate.slug === slug)
    ?.capabilities?.optionDescriptors?.flatMap((descriptor) =>
      descriptor.type === "select" && REASONING_EFFORT_OPTION_IDS.includes(descriptor.id)
        ? descriptor.options
        : [],
    )
    .find((option) => option.id === member.effort);
  return {
    model,
    effort: member.effort ? (effortChoice?.label ?? capitalize(member.effort)) : null,
    speed: member.speed ? capitalize(member.speed) : null,
    fast: member.speed === "fast",
  };
}

export function workflowMemberDetail(
  member: Pick<RuntimeSubagent, "status" | "progress" | "result" | "error">,
) {
  return {
    detail: subagentCardDetail(subagentDetailPreview(member)),
    error: member.status === "failed" ? subagentCardDetail(member.error) : null,
  };
}

export function resolveSubagentStopTarget(
  subagent: Pick<
    OrchestrationV2Subagent,
    | "id"
    | "threadId"
    | "childThreadId"
    | "status"
    | "origin"
    | "driver"
    | "runId"
    | "nativeTaskRef"
    | "workflow"
  >,
) {
  if (!isActiveSubagentStatus(subagent.status)) return null;
  if (subagent.workflow !== undefined) {
    return subagent.status === "running" &&
      subagent.origin === "provider_native" &&
      subagent.driver === "claudeAgent" &&
      Boolean(subagent.nativeTaskRef?.nativeId)
      ? {
          kind: "workflow" as const,
          input: { threadId: subagent.threadId, subagentId: subagent.id },
        }
      : null;
  }
  if (subagent.origin === "app_owned" && subagent.childThreadId !== null) {
    return {
      kind: "subagent" as const,
      input: { threadId: subagent.threadId, subagentId: subagent.id },
    };
  }
  if (
    subagent.origin === "provider_native" &&
    subagent.driver === "claudeAgent" &&
    subagent.runId !== null &&
    subagent.nativeTaskRef?.strength === "strong" &&
    subagent.nativeTaskRef.nativeId !== null
  ) {
    return {
      kind: "subagent" as const,
      input: { threadId: subagent.threadId, subagentId: subagent.id },
    };
  }
  return null;
}
