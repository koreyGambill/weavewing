import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ScopedProjectRef,
  ServerConfig,
  ServerProvider,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { resolveProviderInstanceDisplayName as agentName } from "@weave/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthProvidersManageScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthTerminalOperateScope,
  AuthEnvironmentMaintainScope,
  isManagedDriverAllowed,
  managedPolicyDeniedMessage,
  ProviderDriverKind,
  ThreadId,
} from "@weave/contracts";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  SmartphoneIcon,
  TerminalIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { MOBILE_APP_URL } from "../../branding";
import { isElectron } from "../../env";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { desktopWslStateAtom, refreshDesktopWslState } from "../../state/desktopWslState";
import { useEnvironmentQuery } from "../../state/query";
import { applyWslEnableSelection } from "../settings/ConnectionsSettings.logic";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { completeOnboarding } from "../../onboarding/firstRun";
import {
  getOnboardingProviderState,
  resolveOnboardingProviderInstallCommand,
  resolveOnboardingProviderLoginCommand,
} from "../../onboarding/providerReadiness.logic";
import {
  cliTerminalStep,
  codexCardProvider,
  codexNeedsSetup,
  listWelcomeAgents,
  isBrokenVersion,
  turnedOnInstance,
  welcomeAgentState,
  welcomeOffersPhone,
} from "../../onboarding/welcomePage.logic";
import {
  StoredWelcomeImportSelection,
  type WelcomeImportSelection,
  welcomeImportSelectionKey,
} from "../../onboarding/welcomeState";
import { randomUUID } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { managedTelemetryOffMessage, useManagedPolicy } from "../../state/managedPolicy";
import { useProjectScans } from "../../onboarding/useProjectScans";
import { useProjectImport } from "../../onboarding/useProjectImport";
import { ImportCandidateList } from "./ImportCandidateList";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { welcomeHeadline } from "../settings/providerStatus";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";
import { useDesktopCliCommand } from "../settings/CliCommandSettingsRow";
import { CodexSetupSection } from "../settings/CodexSetupSection";
import { searchableSetting } from "../settings/settingsSearch";
import { useTextGenerationWarnings } from "../settings/TextGenerationWarnings";
import { readCodexSetupMode } from "../settings/CodexSetupSection.logic";
import { TerminalViewport } from "../ThreadTerminalTile";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ACPRegistryIcon } from "../Icons";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { QRCodeSvg } from "../ui/qr-code";
import { openConnectWizard } from "../settings/environments/connectWizardStore";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { cn } from "../../lib/utils";

const AGENT_ONBOARDING_THREAD_ID = ThreadId.make("onboarding-agent-setup");
const SCAN_LIMIT_MESSAGE = "Scan limit reached. Some projects or conversations may be missing.";

/**
 * First-run page for one computer: its agents, the projects found in agent history, and the
 * phone app. Every part is optional except one ready agent to start chatting.
 */
export function WelcomePage({
  environmentId,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
}) {
  const { environments } = useEnvironments();
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    "this computer";
  const agentReady = useWelcomeAgents(environmentId).readyCount > 0;
  // The phone and `weavewing` on PATH belong to the primary computer, so only it offers them.
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const navigate = useNavigate();
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const bridge =
    isPrimary &&
    window.desktopBridge?.getClientPlatform() === "win32" &&
    !isLocalEnvironmentDisabled() &&
    canMaintain
      ? window.desktopBridge
      : undefined;
  const wsl = useEnvironmentQuery(bridge ? desktopWslStateAtom : null);
  const [wslDistro, setWslDistro] = useState<string | null>(null);
  const [isEnablingWsl, setIsEnablingWsl] = useState(false);
  const [wslMutationError, setWslMutationError] = useState<string | null>(null);
  const selectedWslDistro =
    wslDistro ??
    wsl.data?.distro ??
    wsl.data?.distros.find((distro) => distro.isDefault)?.name ??
    null;
  const [excludedEnvironments, setExcludedEnvironments] = useState<ReadonlySet<EnvironmentId>>(
    () => new Set(),
  );
  const importEnvironmentIds = bridge
    ? environments
        .filter((environment) => !excludedEnvironments.has(environment.environmentId))
        .map((environment) => environment.environmentId)
    : [environmentId];
  const enableWsl = async () => {
    if (
      !bridge ||
      !wsl.data ||
      wsl.data.enabled ||
      wsl.data.wslOnly ||
      isEnablingWsl ||
      !readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope)
    )
      return;
    setIsEnablingWsl(true);
    setWslMutationError(null);
    try {
      await applyWslEnableSelection({
        bridge,
        mode: "both",
        nextDistro: selectedWslDistro,
        persistedDistro: wsl.data.distro,
      });
    } catch (error) {
      setWslMutationError(error instanceof Error ? error.message : "Could not enable WSL.");
    }
    refreshDesktopWslState();
    setIsEnablingWsl(false);
  };

  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const showPhone = welcomeOffersPhone({
    isPrimary,
    canShare: canReadAccess && canWriteAccess,
    policy: useManagedPolicy(environmentId),
  });
  const [scanRequested, setScanRequested] = useState(false);
  const scans = useProjectScans(scanRequested ? importEnvironmentIds : []);
  const [storedSelection, storeSelection] = useLocalStorage(
    welcomeImportSelectionKey(environmentId),
    null,
    StoredWelcomeImportSelection,
  );
  // The page keeps its own copy, so a failed write (a full quota) cannot undo a choice.
  const [importSelection, setImportSelectionState] = useState(storedSelection);
  const setImportSelection = (next: WelcomeImportSelection | null) => {
    setImportSelectionState(next);
    storeSelection(next);
  };
  const [isImporting, setIsImporting] = useState(false);
  // True from Start until the landing; leaving earlier would drop the import or the landing.
  const holdPageRef = useRef(false);
  useBlocker({
    shouldBlockFn: () => {
      if (!holdPageRef.current) return false;
      toastManager.add({
        id: "welcome-finishing",
        type: "info",
        title: "Finishing setup",
        description: "One moment.",
      });
      return true;
    },
    // Electron cancels a quit silently when unload is blocked. A later visit resumes the import.
    enableBeforeUnload: false,
  });
  const finishingPromiseRef = useRef<Promise<boolean> | null>(null);
  // Starting before the project list loads keeps saved picks, such as an import a quit cut short.
  const keepChoicesRef = useRef(false);
  const completionErrorToastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const finish = (
    projectRef?: ScopedProjectRef,
    importWarning?: string,
    importedThreadCount = 0,
  ) => {
    if (finishingPromiseRef.current !== null) return finishingPromiseRef.current;
    if (completionErrorToastIdRef.current !== null) {
      toastManager.close(completionErrorToastIdRef.current);
      completionErrorToastIdRef.current = null;
    }

    holdPageRef.current = true;
    const completion = completeOnboarding()
      .then(async () => {
        if (completionErrorToastIdRef.current !== null) {
          toastManager.close(completionErrorToastIdRef.current);
          completionErrorToastIdRef.current = null;
        }
        // Release before onDone so its own navigation is not blocked.
        holdPageRef.current = false;
        await onDone(projectRef);
        if (!keepChoicesRef.current) setImportSelection(null);
        if (importWarning) {
          toastManager.add({
            type: "warning",
            title: "Some history was not imported",
            description: importWarning,
            timeout: 0,
          });
        } else if (importedThreadCount > 0) {
          toastManager.add({
            type: "success",
            title: `Imported ${importedThreadCount} ${importedThreadCount === 1 ? "thread" : "threads"}`,
          });
        }
        return true;
      })
      .catch(() => {
        holdPageRef.current = false;
        const errorToast = {
          type: "error",
          title: "Could not finish setup",
          description: "Your settings could not be saved. Try again.",
        } as const;
        if (completionErrorToastIdRef.current === null) {
          completionErrorToastIdRef.current = toastManager.add(errorToast);
        } else {
          toastManager.update(completionErrorToastIdRef.current, errorToast);
        }
        return false;
      })
      .finally(() => {
        if (finishingPromiseRef.current === completion) {
          finishingPromiseRef.current = null;
        }
      });
    finishingPromiseRef.current = completion;
    return completion;
  };
  const projectImport = useProjectImport({
    scans,
    importSelection,
    onImportSelectionChange: setImportSelection,
    isImporting,
    setIsImporting,
    holdPageRef,
    onDone: finish,
  });
  // Without import permission, starting simply skips the projects.
  const selected = projectImport.canWrite ? projectImport.selected : [];
  const newCount = selected.filter(projectImport.isNew).length;
  const start = () => {
    keepChoicesRef.current = scans.some((scan) => scan.data === null);
    if (selected.length === 0) {
      projectImport.finishAfterImport();
      return;
    }
    // Stored now, so after a restart mid-import these stay checked even once they exist.
    projectImport.setSelectedKeys(new Set(selected.map((candidate) => candidate.key)));
    void projectImport.runImport(selected);
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Welcome")}
      data-welcome-page
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 pt-20 pb-8">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              Welcome to Weavewing
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Setting up <span className="text-foreground">{label}</span>.
            </p>
            <div className="mt-10 border-t border-border/60">
              {bridge ? (
                <div className="mt-4 space-y-3 rounded-lg border border-border bg-background p-3">
                  <h2 className="text-sm font-medium">Windows and WSL</h2>
                  <p className="text-sm text-muted-foreground">
                    Windows and WSL have separate projects and conversation history. Select both
                    computers to import from both. Files and history are not copied or synced
                    automatically.
                  </p>
                  {wsl.data?.enabled || wsl.data?.wslOnly ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-muted-foreground">
                        {wsl.data.wslOnly
                          ? "WSL-only mode is selected."
                          : "WSL is enabled alongside Windows."}{" "}
                        {selectedWslDistro
                          ? `Distro: ${selectedWslDistro}.`
                          : "Using the default distro."}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void navigate({ to: "/settings/connections", hash: "wsl-backend" })
                        }
                      >
                        Manage WSL
                      </Button>
                    </div>
                  ) : wsl.data?.available ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Select
                        value={selectedWslDistro ?? "backend:default-wsl"}
                        onValueChange={(value) =>
                          setWslDistro(value === "backend:default-wsl" ? null : value)
                        }
                      >
                        <SelectTrigger aria-label="WSL distro" size="sm" disabled={isEnablingWsl}>
                          <SelectValue>{selectedWslDistro ?? "Default distro"}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {wsl.data.distros.length === 0 ? (
                            <SelectItem value="backend:default-wsl">Default distro</SelectItem>
                          ) : (
                            wsl.data.distros.map((distro) => (
                              <SelectItem key={distro.name} value={distro.name}>
                                {distro.name}
                                {distro.isDefault ? " (default)" : ""}
                              </SelectItem>
                            ))
                          )}
                        </SelectPopup>
                      </Select>
                      <Button size="sm" disabled={isEnablingWsl} onClick={() => void enableWsl()}>
                        {isEnablingWsl ? "Starting WSL…" : "Enable WSL alongside Windows"}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {wsl.isPending
                        ? "Checking WSL…"
                        : "Install a WSL 2 distro to import its projects here."}
                    </p>
                  )}
                  <fieldset className="space-y-2" disabled={isImporting || isEnablingWsl}>
                    <legend className="mb-2 text-xs text-muted-foreground">
                      Import from these computers
                    </legend>
                    {environments.map((environment) => (
                      <label
                        key={environment.environmentId}
                        className="flex items-center gap-2 text-sm"
                      >
                        <Checkbox
                          checked={!excludedEnvironments.has(environment.environmentId)}
                          onCheckedChange={(checked) => {
                            setExcludedEnvironments((current) => {
                              const next = new Set(current);
                              if (checked) next.delete(environment.environmentId);
                              else next.add(environment.environmentId);
                              return next;
                            });
                          }}
                        />
                        {environment.label}
                      </label>
                    ))}
                  </fieldset>
                  {wslMutationError || wsl.error || wsl.data?.preflightError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {wslMutationError ?? wsl.error ?? wsl.data?.preflightError}
                    </p>
                  ) : null}
                  {!wsl.data?.available && !wsl.isPending ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setWslMutationError(null);
                        refreshDesktopWslState();
                      }}
                    >
                      Retry WSL detection
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <AgentsSection
                environmentId={environmentId}
                label={label}
                isPrimary={isPrimary}
                onImportSourceEnabled={() => scans.forEach((scan) => scan.refresh())}
              />
              {scanRequested ? (
                <ProjectsSection
                  scans={scans}
                  projectImport={projectImport}
                  isImporting={isImporting}
                />
              ) : (
                <WelcomeSection title="Projects">
                  <p className="mb-2 text-sm text-muted-foreground">
                    Already worked with Claude, Codex or Pi on this computer? Find the folders you
                    used, from the history of agents that are on and have usage access in Settings.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setScanRequested(true)}>
                    Find my projects
                  </Button>
                </WelcomeSection>
              )}
              {showPhone ? <PhoneSection environmentId={environmentId} /> : null}
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              {agentReady ? (
                <span />
              ) : (
                <Button
                  variant="ghost-muted"
                  disabled={isImporting || isEnablingWsl}
                  onClick={start}
                >
                  Start without an agent
                </Button>
              )}
              <div className="flex items-center gap-3">
                {agentReady ? null : (
                  <span className="text-xs text-muted-foreground">Set up one agent to start.</span>
                )}
                <Button disabled={!agentReady || isImporting || isEnablingWsl} onClick={start}>
                  {isImporting
                    ? selected.length > 0
                      ? "Importing…"
                      : "Starting…"
                    : newCount > 0
                      ? `Import ${newCount} ${newCount === 1 ? "project" : "projects"} and start`
                      : selected.length > 0
                        ? "Import threads and start"
                        : "Start"}
                </Button>
              </div>
            </div>
            <TelemetryNotice environmentId={environmentId} />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function TelemetryNotice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const telemetryOff = managedTelemetryOffMessage(useManagedPolicy(environmentId));
  return (
    <p className="mt-auto pt-12 text-2xs leading-relaxed text-muted-foreground/70">
      {telemetryOff ?? "Weavewing sends no product analytics."} See{" "}
      <Link
        className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
        to="/settings/privacy"
        search={{ machine: environmentId }}
      >
        Privacy settings
      </Link>
      .
    </p>
  );
}

// Each part of the page is one band: its label on the left, its rows on the right.
function WelcomeSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="grid gap-x-10 border-b border-border/60 py-4 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <h2 className="text-sm leading-10 text-muted-foreground">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

// Rows share one icon column, so names, checkboxes, and steps line up down the page.
function RowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      {children}
    </span>
  );
}

const INSTALLABLE_DRIVERS = ["codex", "claudeAgent"] as const;
type OnboardingAgentDriver = (typeof INSTALLABLE_DRIVERS)[number];
const isInstallableDriver = (driver: string): driver is OnboardingAgentDriver =>
  (INSTALLABLE_DRIVERS as ReadonlyArray<string>).includes(driver);
const INSTALL_SOURCES: Record<OnboardingAgentDriver, string> = {
  codex: "OpenAI, the maker of Codex",
  claudeAgent: "Anthropic, the maker of Claude",
};

interface AgentTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly driver: OnboardingAgentDriver;
  readonly providerInstanceId: ServerProvider["instanceId"];
  readonly cwd: string;
  readonly command: string;
  readonly isInstall: boolean;
  readonly keybindings: ServerConfig["keybindings"];
}

// Shared by the page (to enable Start) and the agents section, so both agree on what is ready.
function useWelcomeAgents(environmentId: EnvironmentId) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const managedPolicy = serverConfig?.managedPolicy;
  return {
    providers,
    serverConfig,
    ...listWelcomeAgents(providers, serverConfig?.settings, agentName, (provider) =>
      isManagedDriverAllowed(managedPolicy, provider.driver),
    ),
  };
}

const isImportSource = Schema.is(AgentSessionSource);

// The setup card opens below a long list, so bring it into view once.
const revealOnMount = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");

function AgentsSection({
  environmentId,
  label,
  isPrimary,
  onImportSourceEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
  // The project scan only reads agents that are on, so turning one on can find more history.
  readonly onImportSourceEnabled: () => void;
}) {
  const { providers, serverConfig, agents, readyCount } = useWelcomeAgents(environmentId);
  const titleWarnings = useTextGenerationWarnings(
    "titles",
    serverConfig === null
      ? []
      : [{ environmentId, label, projectId: null, settings: serverConfig.settings }],
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [terminalSession, setTerminalSession] = useState<AgentTerminalSession | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const [codexSetupId, setCodexSetupId] = useState<ProviderInstanceId | null>(null);
  const [cliTerminalFor, setCliTerminalFor] = useState<ProviderInstanceId | null>(null);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the environment to refresh its provider list when the environment changes
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  const acpAllowed = isManagedDriverAllowed(serverConfig?.managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const [turningOn, setTurningOn] = useState<ReadonlySet<ProviderInstanceId>>(new Set());
  const stillOff = agents.filter(
    (provider) =>
      turningOn.has(provider.instanceId) &&
      welcomeAgentState(provider, serverConfig?.settings) === "disabled",
  );
  // Ended by the new status itself, as the reply to a check arrives before it.
  if (stillOff.length < turningOn.size) {
    setTurningOn(new Set(stillOff.map((provider) => provider.instanceId)));
  }
  const stateOf = (provider: ServerProvider) => {
    const state = welcomeAgentState(provider, serverConfig?.settings);
    // From the click on, so the button is gone before it would do the next thing.
    return state === "disabled" && turningOn.has(provider.instanceId) ? "checking" : state;
  };
  const policy = serverConfig?.managedPolicy;
  // Agents of the ACP Registry are listed once added, so a policy for those alone starts empty.
  const emptyReason =
    providers === null || policy?.limits?.providers?.allowedDrivers === undefined
      ? `Checking ${label}…`
      : managedPolicyDeniedMessage(
          policy.organization,
          acpAllowed ? "agents from outside the ACP Registry" : "any agent",
        );
  const needsInstallOrSignIn = (provider: ServerProvider) => {
    const state = stateOf(provider);
    return (
      isInstallableDriver(provider.driver) &&
      !isBrokenVersion(provider) &&
      (state === "install" || state === "signIn")
    );
  };
  // Codex's card also offers ChatGPT sign-in, which still works when the CLI check failed.
  // Codex setup stays mounted by instance while its status changes, so a sign-in that starts
  // after an install is not lost when the agent moves between groups or briefly leaves the list.
  const [lastCodex, setLastCodex] = useState<ServerProvider | null>(null);
  const listedCodex =
    codexSetupId === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === codexSetupId);
  if (listedCodex !== undefined && listedCodex !== lastCodex) setLastCodex(listedCodex);
  const codexSetupProvider = codexCardProvider({
    providers,
    instanceId: codexSetupId,
    last: lastCodex,
    settings: serverConfig?.settings,
  });
  // Once the card closes, a later status change does not reopen it and move the page.
  if (listedCodex !== undefined && codexSetupProvider === null) setCodexSetupId(null);

  const openTerminal = (provider: ServerProvider) => {
    if (
      !isInstallableDriver(provider.driver) ||
      serverConfig === null ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    )
      return;
    setTerminalSession({
      environmentId,
      driver: provider.driver,
      providerInstanceId: provider.instanceId,
      cwd: serverConfig.cwd,
      isInstall: !provider.installed,
      command: provider.installed
        ? resolveOnboardingProviderLoginCommand(
            provider,
            serverConfig.settings,
            serverConfig.environment.platform.os,
          )
        : resolveOnboardingProviderInstallCommand(
            provider.driver,
            serverConfig.environment.platform.os,
          ),
      keybindings: serverConfig.keybindings,
    });
  };

  // "Use existing CLI" opens the CLI's terminal once Codex has checked the CLI.
  const cliProvider =
    cliTerminalFor === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === cliTerminalFor);
  const cliStep =
    cliProvider === undefined ? "done" : cliTerminalStep(cliProvider, serverConfig?.settings);
  if (cliProvider !== undefined && cliStep !== "wait") {
    setCliTerminalFor(null);
    if (cliStep === "open") openTerminal(cliProvider);
  }

  const turnOn = async (provider: ServerProvider) => {
    if (serverConfig === null) return;
    const { instanceId } = provider;
    const instance = serverConfig.settings.providerInstances[instanceId] ?? {
      driver: provider.driver,
    };
    const settle = () =>
      setTurningOn((current) => new Set([...current].filter((id) => id !== instanceId)));
    setTurningOn((current) => new Set([...current, instanceId]));
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: turnedOnInstance(instance),
    });
    if (result._tag === "Failure") {
      settle();
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: `Could not turn on ${agentName(provider)}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    if (isImportSource(provider.driver)) onImportSourceEnabled();
    const checked = await refreshProviders({ environmentId, input: { instanceId } });
    // A sign-in this profile doesn't offer stays off here, even once the computer has it on.
    const isOn =
      checked._tag === "Success" &&
      !serverConfig.settings.withheldProviderInstances.includes(instanceId) &&
      checked.value.providers.some(
        (reported) =>
          reported.instanceId === instanceId && getOnboardingProviderState(reported) !== "disabled",
      );
    if (!isOn) settle();
  };

  // One action per agent, the same in the list and in the grid.
  const actionFor = (provider: ServerProvider) => {
    const state = stateOf(provider);
    const name = agentName(provider);
    const settingsAction = () => (
      <Button
        size="xs"
        variant="outline"
        aria-label={`Set up: ${name}`}
        render={
          <Link
            to="/settings/providers"
            search={{ environmentId, instanceId: provider.instanceId }}
          />
        }
      >
        Set up
      </Button>
    );
    if (state === "disabled") {
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={`Set up: ${name}`}
          disabled={!canManageProviders || serverConfig === null}
          onClick={() => void turnOn(provider)}
        >
          Set up
        </Button>
      );
    }
    // Settings updates a broken CLI the way it was installed, including a custom binary path.
    if (isBrokenVersion(provider)) return settingsAction();
    if (serverConfig !== null && codexNeedsSetup(provider, serverConfig.settings)) {
      const open = codexSetupId === provider.instanceId;
      return (
        <Button
          size="xs"
          variant="outline"
          aria-label={`Set up: ${name}`}
          aria-expanded={open}
          onClick={() => setCodexSetupId(open ? null : provider.instanceId)}
        >
          Set up
        </Button>
      );
    }
    if (needsInstallOrSignIn(provider)) {
      return (
        <TerminalAction
          name={name}
          disabled={
            terminalSession?.providerInstanceId === provider.instanceId ||
            serverConfig === null ||
            !canOperateTerminal
          }
          onClick={() => openTerminal(provider)}
        />
      );
    }
    return settingsAction();
  };

  const notes = [
    !canOperateTerminal &&
    agents.some(
      (provider) =>
        needsInstallOrSignIn(provider) || codexNeedsSetup(provider, serverConfig?.settings),
    )
      ? "This connection cannot control terminals."
      : null,
    !canManageProviders &&
    (acpAllowed ||
      agents.some(
        (provider) =>
          stateOf(provider) === "disabled" || codexNeedsSetup(provider, serverConfig?.settings),
      ))
      ? "This connection cannot manage agents."
      : null,
  ].filter((note) => note !== null);

  return (
    <WelcomeSection title="Agents">
      <h3 className="pt-2.5 text-sm font-medium text-foreground">Choose an agent</h3>
      <p className="mt-0.5 mb-2 text-sm text-pretty text-muted-foreground">
        An agent does the work in your threads. One is enough. You sign in with your own account.
      </p>
      {agents.length === 0 ? (
        <p className="text-sm leading-10 text-muted-foreground">{emptyReason}</p>
      ) : null}
      <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
        {agents.map((provider) => (
          <AgentRow
            key={provider.instanceId}
            provider={provider}
            state={stateOf(provider)}
            action={actionFor(provider)}
          />
        ))}
      </div>
      {acpAllowed ? (
        <div className="flex min-h-9 items-center gap-3">
          <RowIcon>
            <ACPRegistryIcon className="size-4" />
          </RowIcon>
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">More agents</span>
          <Button
            size="xs"
            variant="outline"
            disabled={!canManageProviders}
            onClick={() => setAddingProvider(true)}
          >
            Browse
          </Button>
        </div>
      ) : null}
      {readyCount > 0
        ? titleWarnings.map((warning) => (
            <div key={warning.key} role="status" className="flex min-h-10 items-center gap-3">
              <RowIcon>
                <AlertTriangleIcon aria-hidden className="size-4 text-warning" />
              </RowIcon>
              <span className="min-w-0 flex-1 text-sm text-pretty text-muted-foreground">
                Thread titles use {warning.agent}, which isn't available on {warning.machine}.
                {warning.managedBy === undefined
                  ? null
                  : ` Ask ${warning.managedBy} to choose another model.`}
              </span>
              {warning.managedBy === undefined ? (
                <Button
                  size="xs"
                  variant="outline"
                  render={
                    <Link
                      to="/settings/threads"
                      search={{ machine: environmentId }}
                      hash={searchableSetting("text-generation-model").id}
                    />
                  }
                >
                  Choose model
                </Button>
              ) : null}
            </div>
          ))
        : null}
      {notes.map((note) => (
        <p key={note} className="pl-8 text-xs text-muted-foreground">
          {note}
        </p>
      ))}
      {codexSetupProvider !== null && serverConfig !== null ? (
        <div key={codexSetupProvider.instanceId} ref={revealOnMount} className="mt-2">
          <OnboardingCodexSetup
            environmentId={environmentId}
            provider={codexSetupProvider}
            serverConfig={serverConfig}
            onUseCliChange={(useCli) =>
              setCliTerminalFor(useCli ? codexSetupProvider.instanceId : null)
            }
            onClose={() => setCodexSetupId(null)}
          />
        </div>
      ) : null}
      {isPrimary ? <CliPathSetup /> : null}
      {terminalSession !== null ? (
        <AgentInstallTerminal
          key={`${terminalSession.environmentId}:${terminalSession.providerInstanceId}:${terminalSession.driver}`}
          session={terminalSession}
          onCommandFinished={() =>
            void refreshProviders({
              environmentId,
              input: { instanceId: terminalSession.providerInstanceId },
            })
          }
          onClose={() => {
            setTerminalSession(null);
            void refreshProviders({ environmentId, input: {} });
          }}
        />
      ) : null}
      {addingProvider ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={label}
          showMoreProviders
          onOpenChange={setAddingProvider}
          onCreated={(_instanceId, driver) => {
            void refreshProviders({ environmentId, input: {} });
            // A new Claude Code, Codex, or Pi instance can bring more history to import.
            if (isImportSource(driver)) onImportSourceEnabled();
          }}
        />
      ) : null}
    </WelcomeSection>
  );
}

function ProjectsSection({
  scans,
  projectImport,
  isImporting,
}: {
  readonly scans: ReturnType<typeof useProjectScans>;
  readonly projectImport: ReturnType<typeof useProjectImport>;
  readonly isImporting: boolean;
}) {
  const [reviewing, setReviewing] = useState(false);
  const {
    canWrite,
    candidates,
    isNew,
    recent,
    selected,
    selectedKeys,
    setSelectedKeys,
    visibleImportError,
  } = projectImport;
  if (scans.length === 0) return null;
  const scan = {
    isPending: scans.some((entry) => entry.isPending),
    error: scans.flatMap((entry) => (entry.error ? [entry.error] : [])).join(" ") || null,
    data: { truncated: scans.some((entry) => entry.data?.truncated) },
    refresh: () => scans.forEach((entry) => entry.refresh()),
  };
  if (scan.isPending && candidates.length === 0) {
    return (
      <WelcomeSection title="Projects">
        <p className="text-sm leading-10 text-muted-foreground">
          Looking for projects in your agents’ session history…
        </p>
      </WelcomeSection>
    );
  }
  const retry = (
    <Button variant="ghost" size="sm" onClick={scan.refresh}>
      Retry
    </Button>
  );
  if (scan.error !== null && candidates.length === 0) {
    return (
      <WelcomeSection title="Projects">
        <div
          role="alert"
          className="flex min-h-10 items-center justify-between gap-3 text-sm text-muted-foreground"
        >
          <span>Could not check projects. {scan.error}</span>
          {retry}
        </div>
      </WelcomeSection>
    );
  }
  if (candidates.length === 0) {
    return (
      <WelcomeSection title="Projects">
        <p className="text-sm text-muted-foreground" role="status">
          {scan.data?.truncated
            ? SCAN_LIMIT_MESSAGE
            : "No projects found. You can allow usage access in Settings."}
        </p>
        <Button variant="outline" size="sm" onClick={scan.refresh}>
          Scan again
        </Button>
      </WelcomeSection>
    );
  }

  const allKeys = candidates.map((candidate) => candidate.key);
  // Checking the box picks recent new projects, else any new ones, else everything listed.
  const fresh = candidates.filter(isNew);
  const defaultKeys = (recent.length > 0 ? recent : fresh.length > 0 ? fresh : candidates).map(
    (candidate) => candidate.key,
  );
  const partial =
    selected.length > 0 &&
    selected.length < candidates.length &&
    !(selected.length === defaultKeys.length && defaultKeys.every((key) => selectedKeys.has(key)));
  return (
    <WelcomeSection title="Projects">
      <div className="flex min-h-10 items-center gap-3 py-1">
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <RowIcon>
            <Checkbox
              checked={canWrite && selected.length > 0}
              indeterminate={canWrite && partial}
              disabled={isImporting || !canWrite}
              onCheckedChange={(checked) =>
                setSelectedKeys(new Set(checked ? defaultKeys : []), { optedOut: !checked })
              }
            />
          </RowIcon>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              {canWrite && selected.length > 0
                ? `Import ${selected.length} ${selected.length === 1 ? "project" : "projects"} and their threads`
                : "Import projects and their threads"}
            </span>
            <span className="block text-xs text-muted-foreground">
              From your agents’ session history
            </span>
          </span>
        </label>
        {canWrite ? (
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={reviewing}
            onClick={() => setReviewing((open) => !open)}
          >
            {reviewing ? "Hide" : `Review all ${candidates.length}`}
            <ChevronDownIcon className={cn("size-3.5", reviewing && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      {reviewing && canWrite ? (
        // The negative margin lines the list's checkboxes up with the one above it.
        <fieldset className="-mx-1.5 mt-1 min-w-0" disabled={isImporting}>
          <div className="flex items-center justify-between gap-3 px-2 text-xs text-muted-foreground">
            <span role="status">
              {selected.length} of {candidates.length} selected
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === candidates.length}
                onClick={() => setSelectedKeys(new Set(allKeys))}
              >
                Select all
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={selected.length === 0}
                onClick={() => setSelectedKeys(new Set())}
              >
                Select none
              </Button>
            </div>
          </div>
          <ScrollArea scrollFade className="mt-1 h-auto max-h-80">
            <div className="space-y-0.5 pr-3">
              <ImportCandidateList
                candidates={candidates}
                selectedKeys={selectedKeys}
                onSelectionChange={setSelectedKeys}
              />
            </div>
          </ScrollArea>
        </fieldset>
      ) : null}
      {scan.data?.truncated ? (
        <p className="pl-8 text-xs text-muted-foreground" role="status">
          {SCAN_LIMIT_MESSAGE}
        </p>
      ) : null}
      {scan.error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 pl-8 text-sm text-muted-foreground"
        >
          <span>Could not check projects again. {scan.error}</span>
          {retry}
        </div>
      ) : null}
      {visibleImportError ? (
        <p className="pt-1 pl-8 text-sm text-destructive">{visibleImportError}</p>
      ) : null}
    </WelcomeSection>
  );
}

function PhoneSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  return (
    <WelcomeSection title="Phone">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex min-h-10 items-center gap-3 py-1">
          <RowIcon>
            <SmartphoneIcon className="size-4" />
          </RowIcon>
          <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
            Use Weavewing on your phone
          </span>
          <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
            {open ? "Hide" : "Set up"}
            <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel>
          <div className="flex items-center gap-8 pt-2 pb-3 pl-8">
            <ol className="min-w-0 flex-1 space-y-5">
              <PhoneStep step={1}>
                <p className="text-sm text-foreground">Scan with your phone to get the app.</p>
              </PhoneStep>
              <PhoneStep step={2}>
                <PhoneConnectLink environmentId={environmentId} />
              </PhoneStep>
            </ol>
            {/* One code for both stores: the link opens the store that matches the phone. */}
            <div className="shrink-0 rounded-lg bg-white p-1.5">
              <QRCodeSvg
                value={MOBILE_APP_URL}
                size={124}
                level="M"
                marginSize={2}
                title="Weavewing app for iPhone and Android"
              />
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </WelcomeSection>
  );
}

function PhoneStep({ step, children }: { readonly step: number; readonly children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-3 shrink-0 text-sm text-muted-foreground tabular-nums">{step}</span>
      <div className="flex min-w-0 flex-col items-start gap-2">{children}</div>
    </li>
  );
}

function PhoneConnectLink({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <>
      <p className="text-sm text-foreground">
        Choose how your phone connects, then scan the pairing code.
      </p>
      <Button
        variant="outline"
        size="xs"
        render={
          <Link
            to="/settings/connections"
            search={{ machine: environmentId }}
            onClick={() => openConnectWizard()}
          />
        }
      >
        Pair your phone
      </Button>
    </>
  );
}

// The ChatGPT card and the CLI card stay one card, so either choice can be undone here.
function OnboardingCodexSetup({
  environmentId,
  provider,
  serverConfig,
  onUseCliChange,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly serverConfig: ServerConfig;
  // True asks for the CLI's install or sign-in terminal once Codex has checked the CLI.
  readonly onUseCliChange: (useCli: boolean) => void;
  readonly onClose: () => void;
}) {
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const instanceId = provider.instanceId;
  const instance = serverConfig.settings.providerInstances[instanceId] ?? {
    driver: provider.driver,
    config: {},
  };
  const config =
    instance.config !== null && typeof instance.config === "object" ? instance.config : {};
  const mode = readCodexSetupMode(config);
  const changeMode = (setupMode: "managed" | "existing") => {
    // "Use existing CLI" also opens a terminal to install or sign in to the CLI.
    onUseCliChange(setupMode === "existing");
    const unchanged = mode === setupMode && provider.enabled;
    if (unchanged || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    // One-instance upsert keeps a provider another client added in the meantime.
    void persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: { ...instance, enabled: true, config: { ...config, enabled: true, setupMode } },
    }).then((result) => {
      if (result._tag === "Failure") {
        onUseCliChange(false);
        if (!isAtomCommandInterrupted(result)) {
          const cause = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Could not save Codex setup",
            ...(cause instanceof Error ? { description: cause.message } : {}),
          });
        }
      }
    });
  };
  return (
    <CodexSetupSection
      presentation="onboarding"
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      mode={mode}
      enabled={provider.enabled}
      readOnly={!canManageProviders}
      existingCliDisabled={!canOperateTerminal}
      displayName={agentName(provider)}
      onModeChange={changeMode}
      onClose={onClose}
    />
  );
}

function TerminalAction({
  name,
  disabled,
  onClick,
}: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={`Set up: ${name}`}
      disabled={disabled}
      onClick={onClick}
    >
      Set up
    </Button>
  );
}

function AgentRow({
  provider,
  state,
  action,
}: {
  readonly provider: ServerProvider;
  readonly state: ReturnType<typeof welcomeAgentState>;
  readonly action?: ReactNode;
}) {
  const name = agentName(provider);
  const brokenMessage = isBrokenVersion(provider)
    ? (provider.compatibilityAdvisory?.message ?? null)
    : null;
  const detail =
    state === "install"
      ? isInstallableDriver(provider.driver)
        ? null
        : "Not installed"
      : state === "disabled" || state === "ready" || state === "checking"
        ? null
        : state === "attention"
          ? (provider.unavailableReason ??
            brokenMessage ??
            provider.message ??
            welcomeHeadline(provider))
          : (brokenMessage ?? welcomeHeadline(provider));
  return (
    <div className="flex min-h-9 items-center gap-3 py-0.5">
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={name}
          iconClassName="size-4"
        />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{name}</span>
        {detail ? (
          <p className="line-clamp-2 text-xs leading-relaxed break-words text-muted-foreground">
            {detail}
          </p>
        ) : null}
      </div>
      <div className="shrink-0">
        {state === "ready" ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
            <CheckIcon className="size-3.5" />
            Ready
          </span>
        ) : state === "checking" ? (
          <span className="text-xs text-muted-foreground">Checking…</span>
        ) : (
          action
        )}
      </div>
    </div>
  );
}

function AgentInstallTerminal({
  session,
  onCommandFinished,
  onClose,
}: {
  readonly session: AgentTerminalSession;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const { command, cwd, driver, environmentId, isInstall, keybindings, providerInstanceId } =
    session;
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `onboarding-${driver}-${randomUUID()}`);
  const threadRef = scopeThreadRef(environmentId, AGENT_ONBOARDING_THREAD_ID);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: AGENT_ONBOARDING_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the shell stays open after an install or sign-in, so its command exiting is the only signal to check the agent again
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // StrictMode can finish a cancelled open after replacement setup; it must not close or pre-type into that
  // session.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opens the setup PTY, types the command into it, and closes it on cleanup
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- A retry or a new command reopens the terminal, which shows as preparing until the open settles.
    setSetupState("preparing");

    setupQueueRef.current = setupQueueRef.current.then(async () => {
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("openFailed");
        return;
      }
      const opened = await openTerminal({
        environmentId,
        input: {
          threadId: AGENT_ONBOARDING_THREAD_ID,
          terminalId,
          cwd,
          providerInstanceId,
        },
      });
      if (opened._tag !== "Success") {
        if (activeSetupGenerationRef.current === generation) setSetupState("openFailed");
        return;
      }

      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("writeFailed");
        return;
      }

      const wrote = await writeTerminal({
        environmentId,
        input: { threadId: AGENT_ONBOARDING_THREAD_ID, terminalId, data: command },
      });
      if (activeSetupGenerationRef.current !== generation) return;
      setSetupState(wrote._tag === "Success" ? "ready" : "writeFailed");
    });

    // Revocation leaves the PTY running; close only while terminal access remains.
    return () => {
      if (activeSetupGenerationRef.current === generation) {
        activeSetupGenerationRef.current = null;
      }
      setupQueueRef.current = setupQueueRef.current.then(async () => {
        if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
        await closeTerminal({
          environmentId,
          input: { threadId: AGENT_ONBOARDING_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    cwd,
    environmentId,
    openTerminal,
    providerInstanceId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retry bumps setupAttempt to open the terminal again.
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  return (
    <div
      data-thread-terminal-drawer
      className="mt-4 overflow-hidden rounded-lg border border-border/70 bg-background text-foreground"
    >
      <div className="flex items-center justify-between border-b border-border/60 bg-background/60 px-3 py-1.5">
        <span className="text-2xs font-medium text-muted-foreground">
          {!canOperateTerminal ? (
            "This connection cannot control terminals."
          ) : setupState === "writeFailed" ? (
            <>
              Run <code className="rounded bg-muted px-1 font-mono">{command}</code> in this
              terminal.
            </>
          ) : setupState === "ready" ? (
            isInstall ? (
              `This is the install command from ${INSTALL_SOURCES[driver]}. Press Enter to run it; when it has finished, come back here to sign in.`
            ) : (
              "Review the command, then press Enter to run it."
            )
          ) : setupState === "openFailed" ? (
            "Could not open the setup terminal."
          ) : (
            "Preparing command..."
          )}
        </span>
        <div className="flex items-center gap-1">
          {setupState === "openFailed" ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canOperateTerminal}
              onClick={() => {
                if (readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
                  setSetupAttempt((value) => value + 1);
                }
              }}
            >
              Retry
            </Button>
          ) : null}
          <Button size="xs" variant="ghost-muted" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      <div className="h-64">
        {terminalReady ? (
          <TerminalViewport
            threadRef={threadRef}
            threadId={AGENT_ONBOARDING_THREAD_ID}
            terminalId={terminalId}
            terminalLabel={`Install ${driver}`}
            cwd={cwd}
            providerInstanceId={providerInstanceId}
            advancedTypography={advancedTypography}
            onSessionExited={onClose}
            autoFocus
            visible
            keybindings={keybindings}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The desktop app links `weavewing` on a fresh install; this puts its folder on PATH when it is not. */
function CliPathSetup() {
  const { state, busy, run } = useDesktopCliCommand();
  const setup = state?.pathSetup;
  if (!setup) return null;
  return (
    <div className="flex min-h-10 items-center gap-3">
      <RowIcon>
        <TerminalIcon className="size-4" />
      </RowIcon>
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        {setup.added ? (
          <>
            Added to {setup.file}. Open a new terminal to use{" "}
            <code className="font-mono">weavewing</code>.
          </>
        ) : (
          <>
            Use <code className="font-mono">weavewing</code> from any terminal. Adds one line to{" "}
            {setup.file}.
          </>
        )}
      </p>
      {setup.added ? null : (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => run("addToPath")}>
          Add to PATH
        </Button>
      )}
    </div>
  );
}
