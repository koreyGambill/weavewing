import {
  isManagedSettingPath,
  type ProjectId,
  type RuntimeMode,
  type ServerConfig,
  type ServerProvider,
} from "@weave/contracts";

export const FULL_ACCESS_NOTICE = {
  title: "The agent doesn't ask first.",
  body: "It can change files and run commands on this computer.",
  ask: "Ask me first",
  keep: "Keep",
  asks: "Agents now ask first, in this thread and in new ones.",
  asksHere: "This thread asks first. New threads could not be changed.",
} as const;

type NoticeConfig = Pick<ServerConfig, "awaitsFirstMessage" | "managedPolicy" | "settings">;

const isUntouched = (config: NoticeConfig | null): config is NoticeConfig =>
  config !== null &&
  config.awaitsFirstMessage === true &&
  !config.settings.fullAccessExplained &&
  config.settings.defaultRuntimeMode === "full-access" &&
  config.managedPolicy?.limits?.maxRuntimeMode === undefined &&
  !isManagedSettingPath(config.managedPolicy, "defaultRuntimeMode");

/**
 * Whether to explain full access before somebody's very first message. Anything unknown counts
 * as a no: a computer that is offline or older may hold threads, and the notice must never reach
 * a user who has some.
 */
export function explainsFullAccess(input: {
  /** Every computer the user has added, null for one whose config is not here. */
  readonly configs: ReadonlyArray<NoticeConfig | null>;
  readonly hasStartedThread: boolean;
  readonly projectId: ProjectId | null;
  readonly runtimeMode: RuntimeMode;
  readonly provider: Pick<ServerProvider, "supportedRuntimeModes"> | null | undefined;
  /** Whether the answer can be saved on each of them. */
  readonly canSave: boolean;
}): boolean {
  const { configs, projectId, provider } = input;
  const modes = provider?.supportedRuntimeModes ?? [];
  return (
    input.canSave &&
    !input.hasStartedThread &&
    input.runtimeMode === "full-access" &&
    configs.length > 0 &&
    configs.every(isUntouched) &&
    // A project's own permission would outlast the answer.
    (projectId === null ||
      configs.every(
        (config) =>
          config?.settings.projectSettingsOverrides[projectId]?.defaultRuntimeMode === undefined,
      )) &&
    provider != null &&
    (modes.length === 0 || modes.includes("approval-required"))
  );
}
