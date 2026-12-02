import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useNavigation } from "@react-navigation/native";
import { SettingsRow } from "./components/SettingsRow";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts";
import { readEnvironmentScope } from "../../state/session";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { AppText as Text } from "../../components/ui/AppText";
import {
  type ResponseStreamingMode,
  type ServerSettings,
  type ServerSettingsPatch,
  type ThreadEnvMode,
  type WorktreeProvider,
  type WorktreeSubmodules,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  type ProjectScopedServerSettingKey,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  RUNTIME_MODE_CHOICES,
  withManagedRuntimeModeLimits,
} from "../threads/thread-settings-options";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { BranchNamingSettings } from "./components/BranchNamingSettings";
import { ThreadTitleInstructionsSettings } from "./components/ThreadTitleInstructionsSettings";
import { DatabaseStorageNotice } from "./components/DatabaseStorageNotice";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SourceControlSignInSection } from "./components/SourceControlSignInSection";
import { SettingsProjectOverridesSection } from "./components/SettingsProjectOverridesSection";
import { useScopedSettingsTargets } from "./useScopedSettingsTargets";
import { TextGenerationModelRow } from "./SettingsTextGenerationModelRouteScreen";
import { useSettingsWriter } from "./useSettingsWriter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  uniformMobileSetting,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AutoSettleSettingsRows } from "./ThreadSettingsSections";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { isSourceControlProviderOffered } from "@t3tools/client-runtime/operations/projects";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { APP_BASE_NAME } from "../../lib/mobileBranding";

type SettingsPage = "threads" | "source-control" | "worktrees" | "maintenance";

const PAGE_TITLES: Record<SettingsPage, string> = {
  threads: "Threads",
  "source-control": "Source control",
  worktrees: "Worktrees",
  maintenance: "Maintenance",
};

const PAGE_PROJECT_KEYS: Record<SettingsPage, readonly ProjectScopedServerSettingKey[]> = {
  threads: [
    "defaultThreadEnvMode",
    "defaultRuntimeMode",
    "responseStreamingMode",
    "textGenerationModelSelection",
    "textGenerationFollowsThread",
    "threadTitleInstructions",
    "enableAgentBrowserAccess",
    "sidebarAutoSettleOnMerge",
    "sidebarAutoSettleAfterDays",
  ],
  "source-control": ["defaultAutoPull", "removeAgentCreditsOnMerge"],
  worktrees: [
    "newWorktreesStartFromOrigin",
    "worktreeSubmodules",
    "branchNamingMode",
    "branchNamePrefix",
    "branchNameInstructions",
  ],
  maintenance: ["continueThreadsAfterServerUpdate"],
};

const WORKTREE_PROVIDER_CHOICES: ReadonlyArray<{
  readonly provider: WorktreeProvider;
  readonly label: string;
  readonly description: string;
}> = [
  {
    provider: "t3",
    label: `${APP_BASE_NAME} worktrees`,
    description: `${APP_BASE_NAME} creates a worktree for each one.`,
  },
  {
    provider: "xwing",
    label: "Xwing environments",
    description: "Each new isolated thread gets its own Xwing environment.",
  },
  { provider: "off", label: "Off", description: "Threads stay in an existing checkout." },
];

const SUBMODULE_CHOICES: ReadonlyArray<{
  readonly mode: WorktreeSubmodules | null;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: null,
    label: "Inherit",
    description: "Use the repository's t3.json, or initialize recursively.",
  },
  { mode: "recursive", label: "Recursive", description: "Initialize nested submodules too." },
  {
    mode: "top-level",
    label: "Top level only",
    description: "Skip submodules declared inside other submodules.",
  },
  { mode: "none", label: "Skip", description: "Leave submodules empty for a setup script." },
];

const WORKSPACE_CHOICES: ReadonlyArray<{
  readonly mode: ThreadEnvMode | null;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: null,
    label: "Inherit",
    description: "Use the repository's t3.json, or the current checkout.",
  },
  {
    mode: "local",
    label: "Current checkout",
    description: "Start new threads in the existing workspace.",
  },
  {
    mode: "worktree",
    label: "New worktree",
    description: "Give each new thread a separate checkout.",
  },
];

const STREAMING_CHOICES: ReadonlyArray<{
  readonly mode: ResponseStreamingMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "turn",
    label: "After the turn",
    description: "Show the answer when the agent finishes.",
  },
  {
    mode: "paragraph",
    label: "Finished paragraphs",
    description: "Show each paragraph or code block as it completes.",
  },
];

// Only servers with thread auto-settlement store these, so other targets get the rest of a patch.
const AUTO_SETTLE_SETTING_KEYS: ReadonlySet<string> = new Set([
  "sidebarAutoSettleOnMerge",
  "sidebarAutoSettleAfterDays",
  "autoResumeLimitedThreads",
  "snoozeLimitedThreads",
]);

function planServerSettingsWrites(
  targets: readonly ScopedMobileSettingsTarget[],
  projectSelected: boolean,
  patch: ServerSettingsPatch,
) {
  const capable = targets.filter((target) => supportsSharedSettingsSync(target.environment));
  const others = targets.filter((target) => !supportsSharedSettingsSync(target.environment));
  const othersPatch = Object.fromEntries(
    Object.entries(patch).filter(([key]) => !AUTO_SETTLE_SETTING_KEYS.has(key)),
  ) as ServerSettingsPatch;
  return [
    ...planMobileScopedSettingsPatch(capable, projectSelected, patch),
    ...(Object.keys(othersPatch).length > 0
      ? planMobileScopedSettingsPatch(others, projectSelected, othersPatch)
      : []),
  ];
}

export function SettingsThreadsRouteScreen() {
  return <ServerSettingsDetail page="threads" />;
}

export function SettingsEnvironmentSourceControlRouteScreen() {
  return <ServerSettingsDetail page="source-control" />;
}

export function SettingsWorktreesRouteScreen() {
  return <ServerSettingsDetail page="worktrees" />;
}

export function SettingsEnvironmentMaintenanceRouteScreen() {
  return <ServerSettingsDetail page="maintenance" />;
}

function ServerSettingsDetail(props: { readonly page: SettingsPage }) {
  const environmentMenu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const {
    selectedTargets,
    selectedProject,
    projectSelected,
    writableEnvironments,
    targets,
    targetsKey,
    canWriteSettings,
  } = useScopedSettingsTargets();
  const [pendingWrites, setPendingWrites] = useState(0);
  const writeInFlight = useRef(false);
  // Closing views can save after controls disable; queue those patches behind the pending write.
  const queuedPatch = useRef<{ key: string; patch: ServerSettingsPatch } | null>(null);
  const [pendingTargets, setPendingTargets] = useState<{
    readonly key: string;
    readonly targets: readonly ScopedMobileSettingsTarget[];
  } | null>(null);
  const displayTargets = pendingTargets?.key === targetsKey ? pendingTargets.targets : targets;
  const hasConnectedSelection = targets.length > 0;
  const reference = displayTargets[0] ?? null;
  const uniform = <K extends keyof ServerSettings>(key: K) =>
    uniformMobileSetting(displayTargets, key);
  // `uniform` folds a real null into "mixed"; nullable keys need the distinction.
  const isMixed = (key: keyof ServerSettings) =>
    reference === null ||
    displayTargets.some((entry) => entry.settings[key] !== reference.settings[key]);
  const writeSettings = useSettingsWriter();
  const submit = (patch: ServerSettingsPatch, queueWhenBusy = true): Promise<boolean> => {
    if (writeInFlight.current) {
      if (!queueWhenBusy) return Promise.resolve(false);
      const queued = queuedPatch.current;
      queuedPatch.current = {
        key: targetsKey,
        patch: queued?.key === targetsKey ? { ...queued.patch, ...patch } : patch,
      };
      return Promise.resolve(false);
    }
    if (
      !hasConnectedSelection ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    )
      return Promise.resolve(false);
    const writes = planServerSettingsWrites(targets, projectSelected, patch);
    if (writes.length === 0) return Promise.resolve(false);
    writeInFlight.current = true;
    setPendingTargets({ key: targetsKey, targets });
    setPendingWrites((count) => count + 1);
    return writeSettings(targets, writes).finally(() => {
      writeInFlight.current = false;
      setPendingTargets(null);
      setPendingWrites((count) => count - 1);
      const queued = queuedPatch.current;
      queuedPatch.current = null;
      // These targets may not show this write yet, so send it again with the
      // queued patch; project overrides are replaced whole.
      if (queued?.key === targetsKey) void submit({ ...patch, ...queued.patch });
    });
  };
  const write = (patch: ServerSettingsPatch) => {
    void submit(patch);
  };
  const clearProjectOverrides = () => {
    if (
      writeInFlight.current ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    )
      return;
    const writes = planMobileScopedSettingsClear(targets, PAGE_PROJECT_KEYS[props.page]);
    if (writes.length === 0) return;
    writeInFlight.current = true;
    setPendingTargets({ key: targetsKey, targets });
    setPendingWrites((count) => count + 1);
    void writeSettings(targets, writes).finally(() => {
      writeInFlight.current = false;
      // Resending a draft over these pre-clear targets would undo the clear.
      queuedPatch.current = null;
      setPendingTargets(null);
      setPendingWrites((count) => count - 1);
    });
  };
  const disabled = !canWriteSettings || pendingWrites > 0 || !hasConnectedSelection;
  const managed = (...keys: string[]) => managedSettingReason(targets, ...keys);
  // A locked row keeps its explanation and says who manages it.
  const managedSubtitle = (key: string, subtitle: string) => {
    const reason = managed(key);
    return reason === undefined ? subtitle : `${subtitle} ${reason}`;
  };
  const runtimeModeChoices = withManagedRuntimeModeLimits(
    RUNTIME_MODE_CHOICES,
    targets.map((target) => target.environment.serverConfig.managedPolicy),
  );
  const disabledFor = (key: string) =>
    disabled ||
    managed(key) !== undefined ||
    (projectSelected &&
      !PROJECT_SCOPED_SERVER_SETTING_KEYS.includes(
        key as (typeof PROJECT_SCOPED_SERVER_SETTING_KEYS)[number],
      ));

  return (
    <SettingsScreen title={PAGE_TITLES[props.page]} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={props.page === "threads"}
        keyboardShouldPersistTaps={props.page === "threads" ? "handled" : undefined}
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!hasConnectedSelection || reference === null ? (
          <Text className="px-2 text-base text-foreground-muted">
            {projectSelected
              ? "Select a project with a checkout on a connected environment."
              : "Use the filter above to select a connected environment."}
          </Text>
        ) : (
          <>
            <ManagedPolicyNotice targets={targets} />
            {projectSelected ? (
              <SettingsProjectOverridesSection
                projectLabel={selectedProject?.label ?? "Unavailable project"}
                hasOverrides={targets.some((target) =>
                  PAGE_PROJECT_KEYS[props.page].some((key) => target.sources[key] === "project"),
                )}
                pending={pendingWrites > 0}
                disabled={!canWriteSettings}
                onClear={clearProjectOverrides}
              />
            ) : null}
            {props.page === "threads" ? (
              <>
                {targets.length === 1 &&
                !projectSelected &&
                targets[0]?.environment.serverConfig.environment.capabilities.agentTools ? (
                  <EnvironmentToolDefaults target={targets[0]} pending={pendingWrites > 0} />
                ) : null}
                <SettingsSection
                  title="Default workspace"
                  footer={managed("defaultThreadEnvMode")}
                  trailing={
                    pendingWrites === 0 && isMixed("defaultThreadEnvMode") ? (
                      <MixedValuesLabel projectSelected={projectSelected} />
                    ) : null
                  }
                >
                  {WORKSPACE_CHOICES.filter(
                    (choice) =>
                      (choice.mode !== null || !projectSelected) &&
                      (choice.mode !== "worktree" || uniform("worktreeProvider") !== "off"),
                  ).map((choice, index) => (
                    <SettingsChoiceRow
                      key={choice.mode ?? "inherit"}
                      label={
                        choice.mode === "worktree" && uniform("worktreeProvider") === "xwing"
                          ? "Xwing environment"
                          : choice.label
                      }
                      description={choice.description}
                      selected={
                        !isMixed("defaultThreadEnvMode") &&
                        uniform("defaultThreadEnvMode") === choice.mode
                      }
                      separated={index > 0}
                      disabled={disabledFor("defaultThreadEnvMode")}
                      onPress={() => write({ defaultThreadEnvMode: choice.mode })}
                    />
                  ))}
                </SettingsSection>
                <SettingsSection
                  title="Default permissions"
                  footer={managed("defaultRuntimeMode")}
                  trailing={
                    pendingWrites === 0 && uniform("defaultRuntimeMode") === null ? (
                      <MixedValuesLabel projectSelected={projectSelected} />
                    ) : null
                  }
                >
                  {runtimeModeChoices.map((choice, index) => (
                    <SettingsChoiceRow
                      key={choice.mode}
                      label={choice.label}
                      description={choice.disabledReason ?? choice.description}
                      selected={uniform("defaultRuntimeMode") === choice.mode}
                      separated={index > 0}
                      disabled={
                        disabledFor("defaultRuntimeMode") || choice.disabledReason !== undefined
                      }
                      onPress={() => write({ defaultRuntimeMode: choice.mode })}
                    />
                  ))}
                </SettingsSection>
                <SettingsSection
                  title="Response streaming"
                  footer={managed("responseStreamingMode")}
                  trailing={
                    pendingWrites === 0 && uniform("responseStreamingMode") === null ? (
                      <MixedValuesLabel projectSelected={projectSelected} />
                    ) : null
                  }
                >
                  {STREAMING_CHOICES.map((choice, index) => (
                    <SettingsChoiceRow
                      key={choice.mode}
                      label={choice.label}
                      description={choice.description}
                      selected={uniform("responseStreamingMode") === choice.mode}
                      separated={index > 0}
                      disabled={disabledFor("responseStreamingMode")}
                      onPress={() => write({ responseStreamingMode: choice.mode })}
                    />
                  ))}
                </SettingsSection>
                <SettingsSection>
                  <SettingsSwitchRow
                    icon="text.bubble"
                    label="Summarize incoming messages"
                    subtitle={managedSubtitle(
                      "incomingCardSummaries",
                      projectSelected
                        ? "Environment-wide setting. Select All projects to change it."
                        : "The receiving thread’s text generation model writes a one-line preview for long messages from other threads, delegated tasks, and scheduled tasks, up to 100 a day. When off, show the first line.",
                    )}
                    value={uniform("incomingCardSummaries")}
                    disabled={disabledFor("incomingCardSummaries")}
                    onValueChange={(value) => write({ incomingCardSummaries: value })}
                  />
                </SettingsSection>
                <ThreadTitleInstructionsSettings
                  key={targetsKey}
                  value={uniform("threadTitleInstructions")}
                  savedValues={displayTargets.map(
                    (target) => target.settings.threadTitleInstructions,
                  )}
                  disabled={disabledFor("threadTitleInstructions")}
                  footer={managed("threadTitleInstructions")}
                  trailing={
                    pendingWrites === 0 && uniform("threadTitleInstructions") === null ? (
                      <MixedValuesLabel projectSelected={projectSelected} />
                    ) : null
                  }
                  onChange={(patch) => submit(patch, false)}
                >
                  <TextGenerationModelRow
                    targets={displayTargets}
                    targetsKey={targetsKey}
                    disabled={pendingWrites > 0}
                  />
                </ThreadTitleInstructionsSettings>
                <SettingsSection title="Preview browser">
                  <SettingsSwitchRow
                    icon="globe"
                    label="Agent browser access"
                    subtitle={managedSubtitle(
                      "enableAgentBrowserAccess",
                      "Allow agents to use the in-app preview browser.",
                    )}
                    value={uniform("enableAgentBrowserAccess")}
                    disabled={disabledFor("enableAgentBrowserAccess")}
                    onValueChange={(value) => write({ enableAgentBrowserAccess: value })}
                  />
                </SettingsSection>
                <SettingsSection title="Privacy">
                  <SettingsSwitchRow
                    icon="photo"
                    label="Load remote media automatically"
                    subtitle={managedSubtitle(
                      "autoLoadRemoteMedia",
                      projectSelected
                        ? "Environment-wide setting. Select All projects to change it."
                        : "Images and video that agents link from other sites load without a tap, and those sites see your address and the full link. Off: each one waits for a tap.",
                    )}
                    value={uniform("autoLoadRemoteMedia")}
                    disabled={disabledFor("autoLoadRemoteMedia")}
                    onValueChange={(value) => write({ autoLoadRemoteMedia: value })}
                  />
                </SettingsSection>
                <AutoSettleSettingsRows write={write} pending={pendingWrites > 0} />
              </>
            ) : null}

            {props.page === "source-control" ? (
              <>
                {projectSelected ? null : (
                  <SourceControlSignInSection
                    environments={selectedTargets}
                    canWrite={(environmentId) => writableEnvironments.has(environmentId)}
                  />
                )}
                {projectSelected ? null : (
                  <SettingsSection title="Project sources">
                    {sourceControlClients.definitions.map((definition) => {
                      const offered = displayTargets.map((target) =>
                        isSourceControlProviderOffered(
                          target.settings.offeredSourceControlProviders,
                          definition.kind,
                        ),
                      );
                      return (
                        <SettingsSwitchRow
                          key={definition.kind}
                          label={definition.pickerLabel}
                          value={
                            offered.every((value) => value === offered[0]) ? offered[0]! : null
                          }
                          disabled={disabledFor("offeredSourceControlProviders")}
                          onValueChange={(value) =>
                            write({ offeredSourceControlProviders: { [definition.kind]: value } })
                          }
                        />
                      );
                    })}
                  </SettingsSection>
                )}
                <SettingsSection title="Pull requests">
                  <SettingsSwitchRow
                    icon={PullRequestGlyph.merged}
                    label="Remove agent credits when merging"
                    subtitle={managedSubtitle(
                      "removeAgentCreditsOnMerge",
                      "Remove recognized agent credits from merge and squash messages on hosts that support it, keeping human co-authors. Includes auto-merge. Excludes merge queues, stack merges, and existing commits.",
                    )}
                    value={uniform("removeAgentCreditsOnMerge")}
                    disabled={disabledFor("removeAgentCreditsOnMerge")}
                    onValueChange={(value) => write({ removeAgentCreditsOnMerge: value })}
                  />
                </SettingsSection>
                <SettingsSection title="Default branch">
                  <SettingsSwitchRow
                    icon="arrow.down.circle"
                    label="Automatically pull"
                    subtitle={managedSubtitle(
                      "defaultAutoPull",
                      "Keep the default branch current when there are no local changes.",
                    )}
                    value={uniform("defaultAutoPull")}
                    disabled={disabledFor("defaultAutoPull")}
                    onValueChange={(value) => write({ defaultAutoPull: value })}
                  />
                </SettingsSection>
                <SettingsSection title="Clones">
                  <SettingsSwitchRow
                    icon="folder"
                    label="Clone into host folders"
                    subtitle="Clones go to github.com/owner/repo under the Add project folder, like ghq."
                    value={uniform("ghqCloneLayout")}
                    disabled={disabledFor("ghqCloneLayout")}
                    onValueChange={(value) => write({ ghqCloneLayout: value })}
                  />
                </SettingsSection>
              </>
            ) : null}

            {props.page === "worktrees" ? (
              <>
                {projectSelected ? null : (
                  <SettingsSection
                    title="Isolated checkouts"
                    footer={managed("worktreeProvider")}
                    trailing={
                      pendingWrites === 0 && isMixed("worktreeProvider") ? (
                        <MixedValuesLabel projectSelected={projectSelected} />
                      ) : null
                    }
                  >
                    {WORKTREE_PROVIDER_CHOICES.map((choice, index) => (
                      <SettingsChoiceRow
                        key={choice.provider}
                        label={choice.label}
                        description={choice.description}
                        selected={
                          !isMixed("worktreeProvider") &&
                          uniform("worktreeProvider") === choice.provider
                        }
                        separated={index > 0}
                        disabled={disabledFor("worktreeProvider")}
                        onPress={() => write({ worktreeProvider: choice.provider })}
                      />
                    ))}
                  </SettingsSection>
                )}
                <SettingsSection title="New worktrees">
                  <SettingsSwitchRow
                    icon="arrow.triangle.branch"
                    label="Start from remote"
                    subtitle={managedSubtitle(
                      "newWorktreesStartFromOrigin",
                      "Uses the latest commit of the base branch’s tracked remote branch, even if its name differs. Otherwise uses the same-named branch on origin. Uses your local branch if that remote branch is missing.",
                    )}
                    value={uniform("newWorktreesStartFromOrigin")}
                    disabled={disabledFor("newWorktreesStartFromOrigin")}
                    onValueChange={(value) => write({ newWorktreesStartFromOrigin: value })}
                  />
                </SettingsSection>
                <SettingsSection
                  title="Worktree submodules"
                  footer={managed("worktreeSubmodules")}
                  trailing={
                    pendingWrites === 0 && isMixed("worktreeSubmodules") ? (
                      <MixedValuesLabel projectSelected={projectSelected} />
                    ) : null
                  }
                >
                  {SUBMODULE_CHOICES.filter(
                    (choice) => choice.mode !== null || !projectSelected,
                  ).map((choice, index) => (
                    <SettingsChoiceRow
                      key={choice.mode ?? "inherit"}
                      label={choice.label}
                      description={choice.description}
                      selected={
                        !isMixed("worktreeSubmodules") &&
                        uniform("worktreeSubmodules") === choice.mode
                      }
                      separated={index > 0}
                      disabled={disabledFor("worktreeSubmodules")}
                      onPress={() => write({ worktreeSubmodules: choice.mode })}
                    />
                  ))}
                </SettingsSection>
                <BranchNamingSettings
                  key={targetsKey}
                  mode={uniform("branchNamingMode")}
                  prefix={uniform("branchNamePrefix")}
                  instructions={uniform("branchNameInstructions")}
                  disabled={{
                    mode: disabledFor("branchNamingMode"),
                    prefix: disabledFor("branchNamePrefix"),
                    instructions: disabledFor("branchNameInstructions"),
                  }}
                  onChange={write}
                />
              </>
            ) : null}

            {props.page === "maintenance" ? (
              <>
                {!projectSelected ? (
                  <DatabaseStorageNotice
                    targets={selectedTargets.filter(
                      (target) =>
                        target.serverConfig.environment.capabilities.databaseStorage === true,
                    )}
                  />
                ) : null}
                {!projectSelected ? (
                  <SettingsSection title="Manage environments">
                    {selectedTargets.map((target) => (
                      <SettingsRow
                        key={target.environmentId}
                        icon="server.rack"
                        label={target.label}
                        value="Server and provider updates"
                        onPress={() =>
                          navigation.navigate("SettingsEnvironmentDetail", {
                            environmentId: target.environmentId,
                          })
                        }
                      />
                    ))}
                  </SettingsSection>
                ) : null}
                <SettingsSection title="Updates">
                  <SettingsSwitchRow
                    icon="arrow.clockwise"
                    label="Check provider updates"
                    subtitle={managedSubtitle(
                      "enableProviderUpdateChecks",
                      projectSelected
                        ? "Environment-wide setting. Select All projects to change it."
                        : "Check installed provider CLIs for newer versions and fetch model catalog updates. When off, new models may not appear.",
                    )}
                    value={uniform("enableProviderUpdateChecks")}
                    disabled={disabledFor("enableProviderUpdateChecks")}
                    onValueChange={(value) => write({ enableProviderUpdateChecks: value })}
                  />
                  <View className="border-t border-border-subtle">
                    <SettingsSwitchRow
                      icon="arrow.uturn.forward"
                      label="Continue after restart"
                      subtitle={managedSubtitle(
                        "continueThreadsAfterServerUpdate",
                        "Resume interrupted threads after an update or restart.",
                      )}
                      value={uniform("continueThreadsAfterServerUpdate")}
                      disabled={disabledFor("continueThreadsAfterServerUpdate")}
                      onValueChange={(value) => write({ continueThreadsAfterServerUpdate: value })}
                    />
                  </View>
                  <View className="border-t border-border-subtle">
                    <SettingsSwitchRow
                      icon="bolt.circle"
                      label="Keep awake while agents work"
                      subtitle={managedSubtitle(
                        "keepAwakeWhileAgentsWork",
                        projectSelected
                          ? "Environment-wide setting. Select All projects to change it."
                          : "Stop the computer from sleeping while agents work. Closing a laptop lid still sleeps it.",
                      )}
                      value={uniform("keepAwakeWhileAgentsWork")}
                      disabled={disabledFor("keepAwakeWhileAgentsWork")}
                      onValueChange={(value) => write({ keepAwakeWhileAgentsWork: value })}
                    />
                  </View>
                </SettingsSection>
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function MixedValuesLabel(props: { readonly projectSelected: boolean }) {
  return (
    <Text
      accessibilityLabel={
        props.projectSelected
          ? "Selected project checkouts use different values"
          : "Selected environments use different values"
      }
      className="px-2 text-sm text-foreground-muted android:px-4"
    >
      Mixed
    </Text>
  );
}

/** Locked settings are refused when saved; say so before the user tries. */
function EnvironmentToolDefaults({
  target,
  pending,
}: {
  target: ScopedMobileSettingsTarget;
  pending: boolean;
}) {
  const { environmentId, serverConfig } = target.environment;
  const { settings } = serverConfig;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const writeSettings = useSettingsWriter();
  const [saving, setSaving] = useState(false);
  const skills = [
    ...new Set(
      providers.flatMap((provider) =>
        provider.skills.filter((skill) => skill.enabled).map((skill) => skill.name),
      ),
    ),
  ].sort();
  const disabledSkills = new Set(settings.disabledSkills.map((name) => name.toLowerCase()));
  const write = (patch: ServerSettingsPatch) => {
    setSaving(true);
    void writeSettings([target], [{ environmentId, patch }]).finally(() => setSaving(false));
  };
  return (
    <>
      <SettingsSection
        title="Default MCP servers"
        footer="Add or edit server connections in Settings → Tools on web or desktop."
      >
        {Object.entries(settings.mcpServers).map(([name, server]) => (
          <SettingsSwitchRow
            key={name}
            label={name}
            value={server.enabled}
            disabled={
              pending || saving || !readEnvironmentScope(environmentId, AuthProvidersManageScope)
            }
            onValueChange={(enabled) => write({ mcpServers: { [name]: { ...server, enabled } } })}
          />
        ))}
      </SettingsSection>
      {skills.length > 0 ? (
        <SettingsSection title="Default skills">
          {skills.map((name) => (
            <SettingsSwitchRow
              key={name}
              label={name}
              value={!disabledSkills.has(name.toLowerCase())}
              disabled={
                pending || saving || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
              }
              onValueChange={(enabled) => {
                const rest = settings.disabledSkills.filter(
                  (skill) => skill.toLowerCase() !== name.toLowerCase(),
                );
                write({ disabledSkills: enabled ? rest : [...rest, name] });
              }}
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}

function ManagedPolicyNotice(props: { readonly targets: readonly ScopedMobileSettingsTarget[] }) {
  const organizations = [
    ...new Set(
      props.targets.flatMap((target) => {
        const policy = target.environment.serverConfig.managedPolicy;
        return policy !== undefined && policy.lockedSettings.length > 0
          ? [policy.organization]
          : [];
      }),
    ),
  ];
  if (organizations.length === 0) return null;
  return (
    <Text className="px-2 text-sm text-foreground-muted android:px-4">
      Some settings are managed by {organizations.join(", ")} and cannot be changed here.
    </Text>
  );
}
