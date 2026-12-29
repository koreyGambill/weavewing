// @effect-diagnostics nodeBuiltinImport:off - pure path arithmetic, no file access.
import * as NodePath from "node:path";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  ProviderInteractionMode,
  RuntimeMode,
  RuntimeRequestId,
} from "@weave/contracts";
import type * as DateTime from "effect/DateTime";

/** Something an agent asks to do, as far as an earlier answer could already allow it. */
export interface StandingAction {
  /** What "everything of this kind" would cover, such as every command. Absent when unknown. */
  readonly kind?: string | undefined;
  /** Equal only for the same action, compared as it is. Absent when the provider does not say it all. */
  readonly exact?: string | undefined;
}

/** What one agent may do without asking, from the moment it asked. */
export interface AgentAllowance {
  /** The approval in which the user already allowed this, or undefined to ask them. */
  readonly allowedBy: (action: StandingAction) => RuntimeRequestId | undefined;
  /** Remembers what the user allows beyond the request itself, once they answer it. */
  readonly remember: (
    action: StandingAction,
    allowed: keyof StandingAction,
    approval: RuntimeRequestId,
  ) => void;
}

/** Any mention counts, also one that changes nothing: the card then only lacks a choice. */
const CHANGES_FOLDER = /\b(?:cd|chdir|pushd|popd|set-location|sl)\b/iu;

/** Compares text only: a link inside the folder can still lead out of it. */
export function isInsideFolder(folder: string, path: string): boolean {
  const relative = NodePath.relative(folder, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

/**
 * The exact action of a command: its text and folder as given, and every other field of the call.
 * Undefined where "the same command in this folder" would not be the whole truth, because the
 * folder is unknown, outside the thread's, or changed by the command itself.
 */
export function repeatableCommand(input: {
  readonly command: string;
  /** Relative to the thread's folder, or absolute. */
  readonly folder: string | undefined;
  readonly threadFolder: string | null | undefined;
  readonly flags: Readonly<Record<string, unknown>>;
}): string | undefined {
  const { command, threadFolder, flags } = input;
  if (!input.folder || !threadFolder) return undefined;
  const folder = NodePath.resolve(threadFolder, input.folder);
  if (!isInsideFolder(threadFolder, folder)) return undefined;
  if (CHANGES_FOLDER.test(command)) return undefined;
  const fields = Object.entries(flags).toSorted(([left], [right]) => (left < right ? -1 : 1));
  return JSON.stringify([folder, command, fields]);
}

/** The permissions an allowance belongs to. Planning counts: it promises to change nothing. */
export interface StandingPolicy {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

function agentAllowance(): AgentAllowance {
  const allowed = {
    kind: new Map<string, RuntimeRequestId>(),
    exact: new Map<string, RuntimeRequestId>(),
  };
  const find = (scope: keyof StandingAction, value: string | undefined) =>
    value === undefined ? undefined : allowed[scope].get(value);
  return {
    allowedBy: ({ kind, exact }) => find("exact", exact) ?? find("kind", kind),
    remember: (action, scope, approval) => {
      const value = action[scope];
      if (value !== undefined) allowed[scope].set(value, approval);
    },
  };
}

/**
 * What the user allowed for the agents of one provider process, each under its own `agent`: a helper
 * never shares its lead's or a sibling's. It lives only in memory, so it ends with that process,
 * after a restart or a pause that closes the session.
 */
export function makeStandingApprovals() {
  const agents = new Map<
    string,
    { readonly policy: StandingPolicy; readonly allowance: AgentAllowance }
  >();
  const same = (left: StandingPolicy | undefined, right: StandingPolicy) =>
    left?.runtimeMode === right.runtimeMode && left.interactionMode === right.interactionMode;
  return {
    /**
     * An agent's allowance under the policy it asked in. Take it when the request arrives: an answer
     * that comes after the policy changed then allows nothing further, even once it changes back.
     */
    of: (agent: string, policy: StandingPolicy): AgentAllowance => {
      const current = agents.get(agent);
      if (current !== undefined && same(current.policy, policy)) return current.allowance;
      const allowance = agentAllowance();
      if (current === undefined) agents.set(agent, { policy, allowance });
      return allowance;
    },
    /** Call when a turn starts: a changed policy ends everything the agent was allowed. */
    startTurn: (agent: string, policy: StandingPolicy) => {
      if (!same(agents.get(agent)?.policy, policy)) agents.delete(agent);
    },
    /** The same for a process whose agents all run under one policy. */
    startTurnForAll: (policy: StandingPolicy) => {
      for (const [agent, { policy: before }] of agents)
        if (!same(before, policy)) agents.delete(agent);
    },
    /** The agent is gone, and its allowances with it. */
    forget: (agent: string) => {
      agents.delete(agent);
    },
  };
}

/** The record of a request nobody was asked about, because the user had allowed it in `allowedBy`. */
export function allowedEarlier<TurnItem extends OrchestrationV2TurnItem>(
  {
    node,
    request,
    turnItem,
  }: {
    readonly node: OrchestrationV2ExecutionNode;
    readonly request: OrchestrationV2RuntimeRequest;
    readonly turnItem: TurnItem;
  },
  allowedBy: RuntimeRequestId,
  now: DateTime.Utc,
) {
  return {
    node: { ...node, status: "completed" as const, completedAt: now },
    request: {
      ...request,
      status: "resolved" as const,
      decision: "accept" as const,
      allowedBy,
      resolvedAt: now,
    },
    turnItem: { ...turnItem, status: "completed" as const, completedAt: now, updatedAt: now },
  };
}
