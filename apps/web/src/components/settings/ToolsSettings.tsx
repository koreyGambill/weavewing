import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  requiredScopesForServerSettingsPatch,
  type EnvironmentId,
  mcpServerTransportSummary,
  type McpServerProjectOverride,
  type McpServerTransport,
  type ProjectId,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { isWebUrl } from "../../browser/webUrl";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { MoreHorizontalIcon, PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import {
  mcpServerTest,
  mcpSignInBegin,
  mcpSignInSignOut,
  mcpSignInStatus,
} from "../../state/mcpSignIn";
import { useEnvironmentQuery } from "../../state/query";
import {
  readEnvironmentScope,
  readPreparedConnection,
  useEnvironmentsWithScope,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { McpServerDialog } from "./McpServerDialog";
import { McpServerTestDialog, type McpServerTestRun } from "./McpServerTestDialog";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import {
  collectSkillRows,
  filterSkillRows,
  groupSkillRows,
  isSkillDisabled,
  listMcpServerRows,
  mcpServerForTarget,
  type McpServerRow,
  SKILL_GROUP_LABELS,
  skillReachesSomeProviders,
  type SkillRow,
  type ToolsTab,
  type BitwingAccess,
  bitwingFailureMessage,
  bitwingRow,
  withSkillDisabled,
} from "./toolsSettings.logic";
import { useScopedSettings, useScopedSettingsWriteAllowed } from "./useScopedSettings";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

interface ToolsTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
  readonly supportsAgentTools: boolean;
}

function useToolsTargets(): ReadonlyArray<ToolsTarget> {
  const { scope, connectedEnvironments } = useSettingsScope();
  const connected = new Map(
    connectedEnvironments.map((environment) => [environment.environmentId, environment]),
  );
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.flatMap((member) => {
      const environment = connected.get(member.environmentId);
      return environment
        ? [
            {
              environmentId: member.environmentId,
              label: environment.label,
              projectId: member.id,
              cwd: member.workspaceRoot,
              supportsAgentTools:
                environment.serverConfig?.environment.capabilities.agentTools === true,
            },
          ]
        : [];
    });
  }
  return connectedEnvironments.map((environment) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    projectId: null,
    cwd: null,
    supportsAgentTools: environment.serverConfig?.environment.capabilities.agentTools === true,
  }));
}

type ToolsSettingsSnapshot = NonNullable<
  ReturnType<typeof useSettingsScope>["connectedEnvironments"][number]["serverConfig"]
>["settings"];

function usePersistToolsPatch() {
  const targets = useToolsTargets();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update tools",
  });
  const queues = useRef(new Map<EnvironmentId, Promise<boolean>>());
  const written = useRef(
    new Map<
      string,
      { readonly base: ToolsSettingsSnapshot; readonly next: ToolsSettingsSnapshot }
    >(),
  );
  return (
    apply: (input: {
      readonly settings: ToolsSettingsSnapshot;
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId | null;
    }) => ServerSettingsPatch | null,
    onSaved?: (target: ToolsTarget) => void,
    writeTargets: ReadonlyArray<ToolsTarget> = targets,
  ) => {
    const saves = writeTargets.map((target) => {
      const save = async () => {
        const config = appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId));
        if (!config?.environment.capabilities.agentTools) {
          toastManager.add({
            type: "warning",
            title: "Tools not saved",
            description: `Update ${target.label} to manage skills and MCP servers.`,
          });
          return false;
        }
        const pushed = config.settings;
        const pending = written.current.get(target.environmentId);
        const settings = pending?.base === pushed ? pending.next : pushed;
        let patch: ServerSettingsPatch | null;
        try {
          patch = apply({
            settings,
            environmentId: target.environmentId,
            projectId: target.projectId,
          });
        } catch (error) {
          toastManager.add({
            type: "warning",
            title: "Tools not saved",
            description: error instanceof Error ? error.message : "Could not update tools.",
          });
          return false;
        }
        if (patch === null) return true;
        const missing = requiredScopesForServerSettingsPatch(patch, settings).find(
          (scope) => !readEnvironmentScope(target.environmentId, scope),
        );
        if (missing) {
          toastManager.add({
            type: "warning",
            title: "Tools not saved",
            description: `This connection lacks permission to change tools on ${target.label}.`,
          });
          return false;
        }
        const result = await updateSettings({
          environmentId: target.environmentId,
          input: { patch },
        });
        if (result._tag === "Failure") {
          written.current.delete(target.environmentId);
          toastManager.add({
            type: "warning",
            title: "Tools not saved",
            description: `Could not save tools on ${target.label}. Try again.`,
          });
          return false;
        }
        written.current.set(target.environmentId, {
          base: pushed,
          next: result.value,
        });
        onSaved?.(target);
        return true;
      };
      const next = (queues.current.get(target.environmentId) ?? Promise.resolve(true))
        .then(save)
        .catch((error: unknown) => {
          written.current.delete(target.environmentId);
          toastManager.add({
            type: "warning",
            title: "Tools not saved",
            description: error instanceof Error ? error.message : "Could not update tools.",
          });
          return false;
        });
      queues.current.set(target.environmentId, next);
      void next.then(() => {
        if (queues.current.get(target.environmentId) === next)
          queues.current.delete(target.environmentId);
      });
      return next;
    });
    return Promise.all(saves).then((results) => results.length > 0 && results.every(Boolean));
  };
}

function projectOverridePatch<K extends "mcpServers" | "disabledSkills">(
  settings: {
    readonly projectSettingsOverrides: Readonly<Record<string, Record<string, unknown>>>;
  },
  projectId: ProjectId,
  key: K,
  value: Readonly<Record<string, unknown>>,
): ServerSettingsPatch {
  return {
    projectSettingsOverrides: {
      [projectId]: { ...settings.projectSettingsOverrides[projectId], [key]: value },
    },
  } as ServerSettingsPatch;
}

export function ToolsSettings({
  tab = "skills",
  onTabChange,
}: {
  readonly tab?: ToolsTab;
  readonly onTabChange: (tab: ToolsTab) => void;
}) {
  const selectTab = onTabChange;
  const persist = usePersistToolsPatch();
  const { search } = useSettingsScope();
  const unsupported = useToolsTargets().filter((target) => !target.supportsAgentTools);
  return (
    <SettingsPageContainer>
      <div className="px-3 sm:px-4">
        <ToggleGroup
          aria-label="Tools"
          variant="segmented"
          value={[tab]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "skills" || value === "mcp" || value === "wing") selectTab(value);
          }}
        >
          <Toggle value="skills">Skills</Toggle>
          <Toggle value="mcp">MCP servers</Toggle>
          <Toggle value="wing">Wing tools</Toggle>
        </ToggleGroup>
      </div>
      {tab === "wing" ? (
        <WingToolsPanel persist={persist} />
      ) : unsupported.length > 0 ? (
        <SettingsSection title="Update environment">
          <SettingsRow
            title="Tools settings need a newer server"
            description={`Update ${[...new Set(unsupported.map((target) => target.label))].join(", ")} to manage skills and MCP servers for this scope.`}
          />
        </SettingsSection>
      ) : tab === "mcp" ? (
        <McpServersPanel
          key={JSON.stringify([search.project, search.machine, search.checkout])}
          persist={persist}
        />
      ) : (
        <SkillsPanel persist={persist} />
      )}
    </SettingsPageContainer>
  );
}

function SkillsPanel({ persist }: { readonly persist: ReturnType<typeof usePersistToolsPatch> }) {
  const { scope, target } = useSettingsScope();
  const environmentId = target?.environmentId ?? null;
  const targets = useToolsTargets();
  const cwd = targets.find((candidate) => candidate.environmentId === environmentId)?.cwd ?? null;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId ?? ("" as EnvironmentId))) ??
    EMPTY_PROVIDERS;
  const disabledSkills = useScopedSettings((settings) => settings.disabledSkills);
  const canWrite = useScopedSettingsWriteAllowed();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const enabledProviders = providers.filter((provider) => provider.enabled);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";

  const refresh = async (fresh: boolean) => {
    if (environmentId === null) return;
    setRefreshing(true);
    await Promise.all(
      enabledProviders.map((provider) =>
        refreshProviders({
          environmentId,
          input: {
            instanceId: provider.instanceId,
            ...(cwd === null ? {} : { cwd }),
            ...(fresh ? { fresh: true } : {}),
          },
        }),
      ),
    );
    setRefreshing(false);
  };

  // A project's skills live in its checkout, which each provider only scans
  // when asked; the composer does the same before showing its skill menu.
  // Keyed on the checkout and provider set, not on every status push, which
  // would rescan each time the scan's own result arrives.
  const scanKey = `${environmentId}:${cwd}:${enabledProviders.map((provider) => provider.instanceId).join(",")}`;
  const scannedKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- requests the provider scan for the selected checkout
  useEffect(() => {
    if (cwd === null || scannedKeyRef.current === scanKey) return;
    scannedKeyRef.current = scanKey;
    void refresh(false);
  }, [cwd, refresh, scanKey]);

  const rows = collectSkillRows(providers, cwd);
  const groups = groupSkillRows(filterSkillRows(rows, query));

  const setSkillDisabled = (name: string, disabled: boolean) =>
    persist(({ settings, projectId }) => {
      if (projectId === null) {
        return { disabledSkills: [...withSkillDisabled(settings.disabledSkills, name, disabled)] };
      }
      const switches = { ...settings.projectSettingsOverrides[projectId]?.disabledSkills };
      const inheritedOff = isSkillDisabled(settings.disabledSkills, name);
      for (const key of Object.keys(switches)) {
        if (key.toLowerCase() === name.toLowerCase()) delete switches[key];
      }
      // A switch that matches the environment is not an override.
      if (disabled !== inheritedOff) switches[name] = disabled;
      return projectOverridePatch(settings, projectId, "disabledSkills", switches);
    });

  return (
    <>
      <SettingsSection
        {...searchableSetting("tools-skills")}
        hideTitle
        variant="plain"
        className="px-3 sm:px-4"
      >
        <div className="flex items-center gap-2">
          <InputGroup className="min-w-0 flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder="Filter skills"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Filter skills"
            />
          </InputGroup>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label="Rescan skills"
                  disabled={refreshing || environmentId === null}
                  onClick={() => void refresh(true)}
                />
              }
            >
              <RefreshCwIcon className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
            </TooltipTrigger>
            <TooltipPopup side="top">Rescan skill folders</TooltipPopup>
          </Tooltip>
        </div>
      </SettingsSection>
      {rows.length === 0 ? (
        <SettingsSection title="Skills">
          <SettingsRow
            title={refreshing ? "Looking for skills…" : "No skills found"}
            description={
              refreshing
                ? undefined
                : "Agents load skills from folders like ~/.agents/skills and .claude/skills. Add one there and rescan."
            }
          />
        </SettingsSection>
      ) : groups.length === 0 ? (
        <SettingsSection title="Skills">
          <SettingsRow title={`No skills match “${query.trim()}”`} />
        </SettingsSection>
      ) : (
        groups.map(({ group, rows: groupRows }) => (
          <SettingsSection key={group} title={SKILL_GROUP_LABELS[group]}>
            {groupRows.map((row) => (
              <SkillSettingsRow
                key={row.name}
                row={row}
                disabled={isSkillDisabled(disabledSkills, row.name)}
                overridden={
                  isProjectScope &&
                  targets.some(
                    (candidate) =>
                      candidate.projectId !== null &&
                      Object.keys(
                        target?.settings.projectSettingsOverrides[candidate.projectId]
                          ?.disabledSkills ?? {},
                      ).some((name) => name.toLowerCase() === row.name.toLowerCase()),
                  )
                }
                showProviders={skillReachesSomeProviders(row, enabledProviders.length)}
                canWrite={canWrite}
                onChange={(enabled) => setSkillDisabled(row.name, !enabled)}
              />
            ))}
          </SettingsSection>
        ))
      )}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        Turning a skill off hides it from Claude, Codex, OpenCode, and their composer skill menus.
        Other providers may load it from their own configuration. Changes apply to new sessions.
      </p>
    </>
  );
}

function SkillSettingsRow({
  row,
  disabled,
  overridden,
  showProviders,
  canWrite,
  onChange,
}: {
  readonly row: SkillRow;
  readonly disabled: boolean;
  readonly overridden: boolean;
  readonly showProviders: boolean;
  readonly canWrite: boolean;
  readonly onChange: (enabled: boolean) => void;
}) {
  const lockedOff = row.disabledByProvider;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono">{row.name}</span>
          {overridden ? (
            <Badge variant="info" size="sm">
              This project
            </Badge>
          ) : null}
        </span>
      }
      description={
        lockedOff
          ? "Turned off in the agent's own settings."
          : (row.description ?? row.paths[0] ?? undefined)
      }
      className={disabled || lockedOff ? "[&_h3]:text-muted-foreground" : undefined}
      control={
        <>
          {showProviders ? (
            <span className="flex items-center gap-1">
              {row.providers.map((provider) => (
                <Tooltip key={provider.instanceId}>
                  <TooltipTrigger render={<span className="inline-flex" />}>
                    <ProviderInstanceIcon
                      driverKind={provider.driver}
                      displayName={provider.displayName}
                      badgeContent="none"
                      className="size-4"
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{provider.displayName}</TooltipPopup>
                </Tooltip>
              ))}
            </span>
          ) : null}
          <Switch
            aria-label={`${row.name} skill`}
            checked={!disabled && !lockedOff}
            disabled={!canWrite || lockedOff}
            onCheckedChange={onChange}
          />
        </>
      }
    />
  );
}

const toolsTargetKey = (target: Pick<ToolsTarget, "environmentId" | "projectId">) =>
  JSON.stringify([target.environmentId, target.projectId]);

type ServerEditor = { readonly targets: ReadonlyArray<ToolsTarget> } & (
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly row: McpServerRow }
);

function McpServersPanel({
  persist,
}: {
  readonly persist: ReturnType<typeof usePersistToolsPatch>;
}) {
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const targets = useToolsTargets();
  const canWriteSettings = useScopedSettingsWriteAllowed();
  const managers = useEnvironmentsWithScope(connectedEnvironments, AuthProvidersManageScope);
  const canManageServers =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((environment) => managers.has(environment.environmentId));
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const projectId = isProjectScope ? (target?.projectId ?? null) : null;
  const environmentSettings = target
    ? connectedEnvironments.find(
        (environment) => environment.environmentId === target.environmentId,
      )?.serverConfig?.settings
    : undefined;
  const signInEnvironmentId =
    target !== null &&
    target !== undefined &&
    connectedEnvironments.find((environment) => environment.environmentId === target.environmentId)
      ?.serverConfig?.environment.capabilities.mcpServerSignIn === true
      ? target.environmentId
      : undefined;
  const testEnvironmentId =
    target !== null &&
    target !== undefined &&
    connectedEnvironments.find((environment) => environment.environmentId === target.environmentId)
      ?.serverConfig?.environment.capabilities.mcpServerTest === true
      ? target.environmentId
      : undefined;
  const canTest = useAtomValue(
    mcpServerTest.permissionAtom(testEnvironmentId ?? ("" as EnvironmentId)),
  );
  const runTest = useAtomCommand(mcpServerTest, { reportFailure: false });
  // The latest test of each server this visit; the row's badge and the dialog both read it.
  const [testRuns, setTestRuns] = useState<Readonly<Record<string, McpServerTestRun>>>({});
  const [testing, setTesting] = useState<McpServerRow | null>(null);
  const testServer =
    testEnvironmentId === undefined || !canTest
      ? undefined
      : async (row: McpServerRow) => {
          const record = (run: McpServerTestRun) =>
            setTestRuns((runs) => ({ ...runs, [row.name]: run }));
          setTesting(row);
          record({ status: "running" });
          const result = await runTest({
            environmentId: testEnvironmentId,
            input: { name: row.name, ...(projectId === null ? {} : { projectId }) },
          });
          if (result._tag === "Success") {
            record({ status: "connected", result: result.value });
            return;
          }
          const failure = isAtomCommandInterrupted(result)
            ? undefined
            : squashAtomCommandFailure(result);
          record({
            status: "failed",
            message: failure instanceof Error ? failure.message : "The test did not finish.",
          });
        };
  const rows = listMcpServerRows({
    environment: environmentSettings?.mcpServers ?? {},
    project:
      projectId === null
        ? null
        : (environmentSettings?.projectSettingsOverrides[projectId]?.mcpServers ?? {}),
  });
  const [editor, setEditor] = useState<ServerEditor | null>(null);
  const [removing, setRemoving] = useState<McpServerRow | null>(null);
  // A successful destination may already have moved its secrets; retry only the failed ones.
  const [saveProgress, setSaveProgress] = useState<{
    editor: ServerEditor | null;
    completed: ReadonlySet<string>;
  }>({
    editor: null,
    completed: new Set(),
  });
  const scopeLabel = isProjectScope
    ? scope.kind === "project" || scope.kind === "checkout"
      ? scope.group.displayName
      : ""
    : scope.kind === "environment"
      ? scope.label
      : "every environment";

  const writeServer = async (
    name: string,
    transport: McpServerTransport,
    enabled: boolean,
    previousName?: string,
  ) => {
    const completed = new Set(saveProgress.editor === editor ? saveProgress.completed : []);
    const writeTargets = (editor?.targets ?? targets).filter(
      (target) => !completed.has(toolsTargetKey(target)),
    );
    const initial = editor?.mode === "edit" ? editor.row.config.transport : undefined;
    const renamedFrom = previousName !== name ? previousName : undefined;
    try {
      for (const target of writeTargets) {
        const settings = appAtomRegistry.get(
          serverEnvironment.configValueAtom(target.environmentId),
        )?.settings;
        const existing =
          target.projectId === null
            ? settings?.mcpServers
            : settings?.projectSettingsOverrides[target.projectId]?.mcpServers;
        mcpServerForTarget(
          { enabled, transport },
          initial,
          existing?.[previousName ?? name],
          renamedFrom,
          {
            name,
            ...(previousName !== undefined ? { previousName } : {}),
            servers: existing ?? {},
          },
        );
      }
    } catch (error) {
      toastManager.add({
        type: "warning",
        title: "Tools not saved",
        description: error instanceof Error ? error.message : "Could not update tools.",
      });
      return { saved: false, partial: completed.size > 0 };
    }
    const saved = await persist(
      ({ settings, projectId: targetProject }) => {
        const existing =
          targetProject === null
            ? settings.mcpServers
            : (settings.projectSettingsOverrides[targetProject]?.mcpServers ?? {});
        // An edit changes the server where it exists; it does not create a copy,
        // without the stored secrets, on a target that never had it.
        if (previousName !== undefined && existing[previousName]?.transport === undefined) {
          return null;
        }
        const targetConfig = mcpServerForTarget(
          { enabled, transport },
          initial,
          existing[previousName ?? name],
          renamedFrom,
          { name, ...(previousName !== undefined ? { previousName } : {}), servers: existing },
        );
        if (targetProject === null) {
          return {
            mcpServers: {
              ...(previousName !== undefined && previousName !== name
                ? { [previousName]: null }
                : {}),
              [name]: targetConfig,
            },
          };
        }
        const entries: Record<string, McpServerProjectOverride> = { ...existing };
        if (previousName !== undefined && previousName !== name) delete entries[previousName];
        entries[name] = targetConfig;
        return projectOverridePatch(settings, targetProject, "mcpServers", entries);
      },
      (target) => {
        completed.add(toolsTargetKey(target));
        setSaveProgress({ editor, completed: new Set(completed) });
      },
      writeTargets,
    );
    return { saved, partial: completed.size > 0 };
  };

  const setEnabled = (row: McpServerRow, enabled: boolean) =>
    persist(({ settings, projectId: targetProject }) => {
      if (targetProject === null) {
        const current = settings.mcpServers[row.name];
        return current ? { mcpServers: { [row.name]: { ...current, enabled } } } : null;
      }
      const entries: Record<string, McpServerProjectOverride> = {
        ...settings.projectSettingsOverrides[targetProject]?.mcpServers,
      };
      const own = entries[row.name];
      const inherited = settings.mcpServers[row.name];
      if (own?.transport !== undefined) {
        entries[row.name] = { ...own, enabled };
      } else if (inherited !== undefined && inherited.enabled === enabled) {
        // Back to the environment's value: no override needed.
        delete entries[row.name];
      } else {
        entries[row.name] = { enabled };
      }
      return projectOverridePatch(settings, targetProject, "mcpServers", entries);
    });

  const remove = (row: McpServerRow) =>
    persist(({ settings, projectId: targetProject }) => {
      if (targetProject === null) return { mcpServers: { [row.name]: null } };
      const entries: Record<string, McpServerProjectOverride> = {
        ...settings.projectSettingsOverrides[targetProject]?.mcpServers,
      };
      delete entries[row.name];
      return projectOverridePatch(settings, targetProject, "mcpServers", entries);
    });

  const resetSwitch = (row: McpServerRow) =>
    persist(({ settings, projectId: targetProject }) => {
      if (targetProject === null) return null;
      const entries: Record<string, McpServerProjectOverride> = {
        ...settings.projectSettingsOverrides[targetProject]?.mcpServers,
      };
      delete entries[row.name];
      return projectOverridePatch(settings, targetProject, "mcpServers", entries);
    });

  const ownRows = isProjectScope ? rows.filter((row) => row.origin === "project") : rows;
  const inheritedRows = isProjectScope ? rows.filter((row) => row.origin !== "project") : [];
  const canEditServers =
    canManageServers && targets.length > 0 && (!isProjectScope || canWriteSettings);

  return (
    <>
      <SettingsSection
        {...searchableSetting("tools-mcp-servers")}
        title={isProjectScope ? "This project" : "MCP servers"}
        headerAction={
          canEditServers ? (
            <Button size="xs" variant="outline" onClick={() => setEditor({ mode: "add", targets })}>
              <PlusIcon className="size-3" aria-hidden />
              Add server
            </Button>
          ) : null
        }
      >
        {ownRows.length === 0 ? (
          <SettingsRow
            title={isProjectScope ? "No servers just for this project" : "No servers yet"}
            description={
              isProjectScope
                ? "Add one here to give only this project's agents a server, or to point a shared server at a different account."
                : "Servers added here reach supported agents, next to the servers each agent already loads from its own config."
            }
          />
        ) : (
          ownRows.map((row) => (
            <McpServerSettingsRow
              key={row.name}
              row={row}
              signInEnvironmentId={signInEnvironmentId}
              testRun={testRuns[row.name]}
              {...(testServer ? { onTest: () => void testServer(row) } : {})}
              // The environment's own switch is part of the server definition.
              canSwitch={isProjectScope ? canWriteSettings : canEditServers}
              canEdit={canEditServers}
              onEnabledChange={(enabled) => setEnabled(row, enabled)}
              onEdit={() => setEditor({ mode: "edit", row, targets })}
              onRemove={() => setRemoving(row)}
            />
          ))
        )}
      </SettingsSection>
      {isProjectScope && inheritedRows.length > 0 ? (
        <SettingsSection title="Inherited">
          {inheritedRows.map((row) => (
            <McpServerSettingsRow
              key={row.name}
              row={row}
              signInEnvironmentId={signInEnvironmentId}
              testRun={testRuns[row.name]}
              {...(testServer ? { onTest: () => void testServer(row) } : {})}
              canSwitch={canWriteSettings}
              canEdit={false}
              onEnabledChange={(enabled) => setEnabled(row, enabled)}
              {...(row.origin === "project-switch" ? { onReset: () => resetSwitch(row) } : {})}
            />
          ))}
        </SettingsSection>
      ) : null}
      {!canManageServers && connectedEnvironments.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Adding or editing servers needs permission to manage providers on this environment.
        </p>
      ) : (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Servers you add here are given to Claude, Codex, Cursor, OpenCode, Grok and other ACP
          agents. Pi, Muse and external OpenCode 1 servers aren't supported. Changes apply to new
          sessions; use Restart agent session to pick them up in an open thread.
        </p>
      )}
      {testing && testServer && testRuns[testing.name] ? (
        <McpServerTestDialog
          name={testing.name}
          summary={mcpServerTransportSummary(testing.config.transport)}
          run={testRuns[testing.name]!}
          onRetry={() => void testServer(testing)}
          onClose={() => setTesting(null)}
        />
      ) : null}
      {editor ? (
        <McpServerDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
          scopeLabel={scopeLabel}
          initial={
            editor.mode === "edit" ? { name: editor.row.name, config: editor.row.config } : null
          }
          takenNames={
            // Every target, not only the one shown: a name another environment
            // already uses would otherwise overwrite its server and secrets.
            new Set(
              editor.targets
                .filter(
                  (target) =>
                    saveProgress.editor !== editor ||
                    !saveProgress.completed.has(toolsTargetKey(target)),
                )
                .flatMap((writeTarget) => {
                  const settings = connectedEnvironments.find(
                    (environment) => environment.environmentId === writeTarget.environmentId,
                  )?.serverConfig?.settings;
                  const servers =
                    writeTarget.projectId === null
                      ? settings?.mcpServers
                      : Object.fromEntries(
                          Object.entries(
                            settings?.projectSettingsOverrides[writeTarget.projectId]?.mcpServers ??
                              {},
                          ).filter(([, entry]) => entry.transport !== undefined),
                        );
                  return Object.keys(servers ?? {});
                })
                .filter((name) => editor.mode === "add" || name !== editor.row.name),
            )
          }
          onSave={async ({ name, transport }) => {
            const result = await writeServer(
              name,
              transport,
              editor.mode === "edit" ? editor.row.config.enabled : true,
              editor.mode === "edit" ? editor.row.name : undefined,
            );
            if (result.saved) setEditor((current) => (current === editor ? null : current));
            return result;
          }}
        />
      ) : null}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.replacesEnvironment
                ? "New agent sessions use the environment configuration again, and this project's stored secrets are deleted. To stop using this server, turn off its inherited project switch."
                : "New agent sessions stop getting this server, and its stored secrets are deleted."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing) remove(removing);
                setRemoving(null);
              }}
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Browser sign-in for a URL server. The environment keeps the tokens and puts itself between
 * its agents and the server, so one sign-in covers every agent.
 */
export function McpSignInControl({
  environmentId,
  name,
  url,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly url: string;
}) {
  const status = useEnvironmentQuery(mcpSignInStatus({ environmentId, input: {} }));
  const canManage = useAtomValue(mcpSignInBegin.permissionAtom(environmentId));
  const begin = useAtomCommand(mcpSignInBegin, { reportFailure: true });
  const signOut = useAtomCommand(mcpSignInSignOut, { reportFailure: true });
  const [busy, setBusy] = useState(false);
  if (status.data == null) return null;
  const signedIn = status.data.signedIn.some((entry) => entry.name === name && entry.url === url);

  const signIn = async () => {
    // A browser only lets a page open a tab during the click itself, so open it before asking.
    const tab = window.desktopBridge ? null : window.open("", "_blank");
    setBusy(true);
    const redirectOrigin = readPreparedConnection(environmentId)?.httpBaseUrl;
    const result = await begin({
      environmentId,
      input: { name, url, ...(redirectOrigin ? { redirectOrigin } : {}) },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      tab?.close();
      return;
    }
    // The blank tab belongs to this app until it has loaded a page of the web.
    if (!isWebUrl(result.value.authorizationUrl)) {
      tab?.close();
      toastManager.add({
        type: "error",
        title: "This sign-in link is not a web address, so it was not opened.",
      });
      return;
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = result.value.authorizationUrl;
      return;
    }
    await readLocalApi()
      ?.shell.openExternal(result.value.authorizationUrl)
      .catch(() => toastManager.add({ type: "error", title: "Could not open the sign-in page." }));
  };

  return signedIn ? (
    <>
      <Badge variant="success" size="sm">
        Signed in
      </Badge>
      <Button
        size="xs"
        variant="ghost"
        disabled={!canManage || busy}
        onClick={async () => {
          setBusy(true);
          await signOut({ environmentId, input: { name, url } });
          setBusy(false);
        }}
      >
        Sign out
      </Button>
    </>
  ) : (
    <Button size="xs" variant="outline" disabled={!canManage || busy} onClick={signIn}>
      {busy ? "Opening…" : "Sign in"}
    </Button>
  );
}

function McpServerSettingsRow({
  row,
  signInEnvironmentId,
  canSwitch,
  canEdit,
  onEnabledChange,
  onEdit,
  onRemove,
  onTest,
  testRun,
  onReset,
}: {
  readonly row: McpServerRow;
  /** Set where the environment can hold a sign-in for this row's server. */
  readonly signInEnvironmentId?: EnvironmentId | undefined;
  readonly canSwitch: boolean;
  readonly canEdit: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onEdit?: () => void;
  readonly onRemove?: () => void;
  /** Present where the environment can try the connection itself. */
  readonly onTest?: () => void;
  /** The latest Test connection of this server, when there was one this visit. */
  readonly testRun?: McpServerTestRun | undefined;
  readonly onReset?: () => void;
}) {
  const transport = row.config.transport;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{row.name}</span>
          <Badge variant="outline" size="sm">
            {transport.type === "stdio" ? "Command" : "URL"}
          </Badge>
          {testRun?.status === "connected" ? (
            <Badge variant="success-outline" size="sm">
              Working, {testRun.result.toolCount}{" "}
              {testRun.result.toolCount === 1 ? "tool" : "tools"}
            </Badge>
          ) : testRun?.status === "failed" ? (
            <Badge variant="error-outline" size="sm">
              Not connecting
            </Badge>
          ) : testRun?.status === "running" ? (
            <Badge variant="outline" size="sm">
              Testing…
            </Badge>
          ) : null}
          {row.replacesEnvironment ? (
            <Badge variant="info" size="sm">
              Replaces environment's
            </Badge>
          ) : null}
          {row.origin === "project-switch" ? (
            <Badge variant="info" size="sm">
              {row.config.enabled ? "On" : "Off"} for this project
            </Badge>
          ) : null}
        </span>
      }
      description={
        <span className="break-all font-mono">{mcpServerTransportSummary(transport)}</span>
      }
      className={row.config.enabled ? undefined : "[&_h3]:text-muted-foreground"}
      control={
        <>
          {signInEnvironmentId !== undefined &&
          transport.type === "http" &&
          // A server given its own token needs no sign-in.
          !transport.headers.some((header) => header.name.toLowerCase() === "authorization") ? (
            <McpSignInControl
              environmentId={signInEnvironmentId}
              name={row.name}
              url={transport.url}
            />
          ) : null}
          {onReset ? (
            <Button size="xs" variant="ghost" onClick={onReset} disabled={!canSwitch}>
              Reset
            </Button>
          ) : null}
          {onTest || (canEdit && onEdit && onRemove) ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button size="icon-sm" variant="ghost-muted" aria-label={`${row.name} options`} />
                }
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {onTest ? <MenuItem onClick={onTest}>Test connection</MenuItem> : null}
                {canEdit && onEdit && onRemove ? (
                  <>
                    <MenuItem onClick={onEdit}>Edit</MenuItem>
                    <MenuItem variant="destructive" onClick={onRemove}>
                      Remove
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
          <Switch
            aria-label={`${row.name} server`}
            checked={row.config.enabled}
            disabled={!canSwitch}
            onCheckedChange={onEnabledChange}
          />
        </>
      }
    />
  );
}

function WingToolsPanel({
  persist,
}: {
  readonly persist: ReturnType<typeof usePersistToolsPatch>;
}) {
  const targets = [
    ...new Map(useToolsTargets().map((target) => [target.environmentId, target])).values(),
  ];
  const writers = useEnvironmentsWithScope(targets, AuthSettingsWriteScope);
  const { scope } = useSettingsScope();
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  return (
    <SettingsSection {...searchableSetting("tools-wing")} title="Wing tools">
      {targets.length === 0 ? (
        <SettingsRow title="Bitwing" description="Connect an environment to manage wing tools." />
      ) : (
        targets.map((target) => (
          <BitwingSettingsRow
            key={target.environmentId}
            machine={target.label}
            environmentId={target.environmentId}
            access={projectScope ? "project" : writers.has(target.environmentId) ? "write" : "read"}
            showMachine={targets.length > 1}
            onEnabledChange={(enabled) =>
              persist(() => ({ wingTools: { bitwing: { enabled } } }), undefined, [target])
            }
          />
        ))
      )}
    </SettingsSection>
  );
}

function BitwingSettingsRow({
  machine,
  environmentId,
  access,
  showMachine,
  onEnabledChange,
}: {
  readonly machine: string;
  readonly environmentId: EnvironmentId;
  readonly access: BitwingAccess;
  readonly showMachine: boolean;
  readonly onEnabledChange: (enabled: boolean) => Promise<boolean>;
}) {
  const manage = {
    install: useAtomValue(serverEnvironment.installWingTool.permissionAtom(environmentId)),
    remove: useAtomValue(serverEnvironment.removeWingTool.permissionAtom(environmentId)),
    approve: useAtomValue(serverEnvironment.approveWingToolLedger.permissionAtom(environmentId)),
  };
  const row = bitwingRow(
    useAtomValue(serverEnvironment.wingTools(environmentId)),
    machine,
    access,
    manage,
  );
  const canRecheck = useAtomValue(serverEnvironment.refreshWingTools.permissionAtom(environmentId));
  // Each change reports its own failure here, where the person asked for it.
  const install = useAtomCommand(serverEnvironment.installWingTool, {
    label: "install Bitwing",
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.removeWingTool, {
    label: "remove Bitwing",
    reportFailure: false,
  });
  const approve = useAtomCommand(serverEnvironment.approveWingToolLedger, {
    label: "allow Bitwing to open its ledger",
    reportFailure: false,
  });
  const [approving, setApproving] = useState(false);
  const reportFailure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title,
      description: bitwingFailureMessage(squashAtomCommandFailure(result), machine),
    });
  };
  const [reviewing, setReviewing] = useState(false);
  // What was reviewed must still be what is offered; anything else closes the prompt unanswered.
  const [reviewedKey, setReviewedKey] = useState<string | null>(null);
  const reviewOpen = reviewing && row.approval !== null && row.approval.key === reviewedKey;
  if (reviewing && !reviewOpen) setReviewing(false);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  const closeReview = () => {
    setReviewing(false);
    reviewButtonRef.current?.focus();
  };
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  // Losing the right to remove, or a change of scope, closes an open removal confirmation.
  if (confirmingRemove && row.lifecycle !== "remove") setConfirmingRemove(false);
  const confirmingRemoveOpen = confirmingRemove && row.lifecycle === "remove";
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const recheck = useAtomCommand(serverEnvironment.refreshWingTools, {
    label: "check for wing tools",
  });
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const switchRef = useRef<HTMLElement>(null);
  const canConfirmOff = row.checked && row.switchable;
  if (confirmingOff && !canConfirmOff) setConfirmingOff(false);
  const confirming = confirmingOff && canConfirmOff;
  const cancel = () => {
    setConfirmingOff(false);
    switchRef.current?.focus();
  };
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">Bitwing</span>
          {showMachine ? (
            <span className="truncate text-muted-foreground">on {machine}</span>
          ) : null}
          {row.badge ? (
            <Badge variant="outline" size="sm">
              {row.badge}
            </Badge>
          ) : null}
        </span>
      }
      description={row.description}
      className={row.checked ? undefined : "[&_h3]:text-muted-foreground"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !(confirming || confirmingRemoveOpen || reviewOpen)) return;
        event.preventDefault();
        event.stopPropagation();
        if (confirming) cancel();
        else if (reviewOpen) closeReview();
        else {
          setConfirmingRemove(false);
          removeButtonRef.current?.focus();
        }
      }}
      control={
        <>
          {row.lifecycle === "install" || row.lifecycle === "installing" ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={`Install Bitwing on ${machine}`}
              disabled={row.lifecycle === "installing"}
              onClick={async () =>
                reportFailure(
                  "Bitwing was not installed",
                  await install({ environmentId, input: { tool: "bitwing" } }),
                )
              }
            >
              {row.lifecycle === "installing" ? "Installing…" : "Install"}
            </Button>
          ) : null}
          {row.approval ? (
            <Button
              ref={reviewButtonRef}
              size="xs"
              variant="outline"
              aria-label={`Review Bitwing ledger use on ${machine}`}
              onClick={() => {
                setReviewedKey(row.approval?.key ?? null);
                setReviewing((open) => !open);
              }}
            >
              Review
            </Button>
          ) : null}
          {row.lifecycle === "remove" || row.lifecycle === "removing" ? (
            <Button
              ref={removeButtonRef}
              size="xs"
              variant="ghost"
              aria-label={`Remove Weavewing's Bitwing on ${machine}`}
              disabled={row.lifecycle === "removing"}
              onClick={() => setConfirmingRemove((open) => !open)}
            >
              {row.lifecycle === "removing" ? "Removing…" : "Remove"}
            </Button>
          ) : null}
          {row.recheckable && canRecheck ? (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Check again for Bitwing on ${machine}`}
              disabled={rechecking}
              onClick={async () => {
                setRechecking(true);
                await recheck({ environmentId, input: {} });
                setRechecking(false);
              }}
            >
              {rechecking ? "Checking…" : "Check again"}
            </Button>
          ) : null}
          <Switch
            ref={switchRef}
            aria-label={`Bitwing on ${machine}`}
            checked={row.checked}
            disabled={!row.switchable}
            onCheckedChange={(enabled) => {
              if (enabled) {
                setConfirmingOff(false);
                void onEnabledChange(true);
              } else if (confirming) cancel();
              else setConfirmingOff(true);
            }}
          />
        </>
      }
    >
      {confirming ? (
        <div
          role="group"
          aria-label={`Turn off Bitwing on ${machine}`}
          className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-xs"
        >
          <p>
            Turning Bitwing off on {machine} stops Weavewing from asking it about tickets, so
            tickets linked to threads and groups show as unavailable. Your Bitwing tickets, the
            links in Weavewing and the Bitwing CLI stay as they are.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="outline" onClick={cancel}>
              Keep Bitwing
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              onClick={() => {
                cancel();
                void onEnabledChange(false);
              }}
            >
              Turn off
            </Button>
          </div>
        </div>
      ) : null}
      {reviewOpen && row.approval ? (
        <div
          role="group"
          aria-label={`Allow Weavewing's Bitwing on ${machine} to open the ledger`}
          className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-xs"
        >
          <p>{row.approval.prompt}</p>
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="outline" onClick={closeReview}>
              Cancel
            </Button>
            <Button
              size="xs"
              variant="default"
              disabled={approving}
              onClick={async () => {
                const key = row.approval?.key;
                if (!key) return;
                setApproving(true);
                const result = await approve({ environmentId, input: { tool: "bitwing", key } });
                setApproving(false);
                closeReview();
                reportFailure("Bitwing was not allowed to use the ledger", result);
              }}
            >
              {approving
                ? row.approval.create
                  ? "Creating…"
                  : "Allowing…"
                : row.approval.create
                  ? "Create ledger"
                  : "Allow"}
            </Button>
          </div>
        </div>
      ) : null}
      {confirmingRemoveOpen ? (
        <div
          role="group"
          aria-label={`Remove Weavewing's Bitwing on ${machine}`}
          className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-xs"
        >
          <p>
            This deletes only the Bitwing that Weavewing built on {machine}. Your Bitwing tickets
            and ledger, the links in Weavewing and any Bitwing you installed yourself stay as they
            are, and you can install it again later.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setConfirmingRemove(false);
                removeButtonRef.current?.focus();
              }}
            >
              Keep it
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              onClick={async () => {
                setConfirmingRemove(false);
                reportFailure(
                  "Bitwing was not removed",
                  await remove({ environmentId, input: { tool: "bitwing" } }),
                );
              }}
            >
              Remove
            </Button>
          </div>
        </div>
      ) : null}
    </SettingsRow>
  );
}
