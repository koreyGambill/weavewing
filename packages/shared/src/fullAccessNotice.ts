import {
  isManagedSettingPath,
  type ProjectId,
  type RuntimeMode,
  type ServerConfig,
  type ServerProvider,
} from "@weave/contracts";

type NoticeConfig = Pick<ServerConfig, "awaitsFirstMessage" | "managedPolicy" | "settings">;
type Asking = Pick<ServerProvider, "asksForApproval" | "displayName" | "supportedRuntimeModes">;

const canAskFirst = ({ asksForApproval, supportedRuntimeModes: modes = [] }: Asking): boolean =>
  asksForApproval !== false && (modes.length === 0 || modes.includes("approval-required"));

const isUnanswered = (config: NoticeConfig): boolean =>
  config.awaitsFirstMessage === true &&
  !config.settings.fullAccessExplained &&
  config.managedPolicy?.limits?.maxRuntimeMode === undefined &&
  !isManagedSettingPath(config.managedPolicy, "defaultRuntimeMode");

/** Whether to explain full access before somebody's very first message. */
export function explainsFullAccess(input: {
  /** Every computer of somebody who has never written, or null for everybody else. */
  readonly configs: ReadonlyArray<NoticeConfig> | null;
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: Asking | null;
  /** An answer reached only some threads, so the user can give it again. */
  readonly isRetry: boolean;
}): boolean {
  const { configs, isRetry, projectId, provider, runtimeMode } = input;
  if (configs === null || configs.length === 0 || provider === null) return false;
  // Such an agent runs a Full access thread in Supervised.
  const modes = provider.supportedRuntimeModes ?? [];
  if (modes.length > 0 && !modes.includes("full-access")) return false;
  return (
    configs.every(isUnanswered) &&
    // A project's own permission would outlast the answer.
    configs.every(
      ({ settings }) =>
        projectId === null ||
        settings.projectSettingsOverrides[projectId]?.defaultRuntimeMode === undefined,
    ) &&
    (isRetry ||
      (runtimeMode === "full-access" &&
        configs.some(({ settings }) => settings.defaultRuntimeMode === "full-access")))
  );
}

/** What the notice says. `computer` is the name of one that is not in front of the user. */
export function fullAccessNoticeText(provider: Asking, computer: string | null) {
  const canAsk = canAskFirst(provider);
  const body = `It can change files and run commands on ${computer ?? "this computer"}.`;
  return {
    title: canAsk ? "The agent doesn't ask first." : "The agent might not ask first.",
    body: canAsk
      ? body
      : `${body} ${provider.displayName ?? "This agent"} decides by itself when to ask.`,
    ask: canAsk ? "Ask me first" : null,
    keep: canAsk ? "Keep" : "Close",
  };
}

/** What the user reads after "Ask me first". */
export function fullAccessAnswerText(input: {
  /** The computers with something left to change. */
  readonly failed: ReadonlyArray<string>;
  /** Somebody had written in the open thread by then, so the server left it alone. */
  readonly hasStarted: boolean;
}): string {
  const { failed, hasStarted } = input;
  if (failed.length > 0)
    return `Could not change everything on ${failed.join(", ")}. Threads there may still have Full access. Try again.`;
  return hasStarted
    ? "Your default for new threads is Supervised now. This one had already started with Full access and keeps it until you apply the change."
    : "This thread and your default for new ones are Supervised now.";
}
