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
    title: "The agent doesn't ask first.",
    body: canAsk ? body : `${body} ${provider.displayName ?? "This agent"} can't ask.`,
    ask: canAsk ? "Ask me first" : null,
    keep: canAsk ? "Keep" : "Close",
  };
}

/** What the user reads after "Ask me first". `failed` names the computers with something left. */
export const fullAccessAnswerText = (failed: ReadonlyArray<string>): string =>
  failed.length === 0
    ? "This thread and new ones are Supervised now."
    : `Could not change everything on ${failed.join(", ")}. Threads there may still have Full access. Try again.`;
