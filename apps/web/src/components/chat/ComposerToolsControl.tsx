import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS,
  type ClaudeSettings,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  type ProviderInstanceId,
  type ProviderTurnContextBreakdown,
  type ThreadToolOverrides,
  type OrchestrationV2ListThreadMcpServersResult,
  type ScopedThreadRef,
  threadToolOverridesNotice,
} from "@weave/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { managedToolsForThread } from "@weave/client-runtime/providerSkills";
import { AsyncResult, Atom } from "effect/reactivity";
import { useNavigate } from "@tanstack/react-router";
import { InfoIcon, SettingsIcon, WrenchIcon } from "lucide-react";
import { Tabs } from "@base-ui/react/tabs";
import { type CSSProperties, useEffect, useId, useState } from "react";
import { create } from "zustand";
import { createPortal } from "react-dom";

import { useEnvironmentProviders } from "../../state/environments";
import { useProject, useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { ComposerControl } from "./ComposerControl";
import { useComposerRowItemPlacement } from "./ComposerRow";
import { COMPOSER_ROW_PRIORITY, type ComposerRowItem } from "./composerRowItems";
import { NESTED_TAB_CLASS, NESTED_TAB_LIST_CLASS } from "../../views/viewTabs";
import { SideToolSearch } from "../SideToolFrame";
import { useComposerLocalArea } from "./composerLocalAreaState";
import { useSettingsProjectGroups } from "../settings/useSettingsProjectGroups";
import {
  connectorsDescription,
  connectorsOn,
  connectorsPartial,
  connectorsResetPending,
  type ConnectorsGroup,
  mcpServerSections,
  onRequestDefaults,
  withConnectorsMaster,
  withMcpServerOnRequest,
  withMcpServerSwitched,
  type McpServerRow,
  EMPTY_TOOL_OVERRIDES,
  formatTokenEstimate,
  isRowOn,
  threadToolsProvider,
  threadTurnRunning,
  toolRows,
  toolsChangedSummary,
  toolsFooterState,
  toolsLabel,
  withRowSwitched,
  type ToolsFooterState,
} from "@weave/client-runtime/thread-tools";

/** The thread fields the control reads; all of them are already on the thread shell. */
export interface ComposerToolsThread {
  readonly id: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly toolOverrides?: ThreadToolOverrides | undefined;
  readonly runtime: { readonly status: string } | null;
  readonly pendingBackgroundTasks: ReadonlyArray<unknown>;
}

const NO_CLAUDE_TOOLS = {
  omittedBuiltinTools: [],
  claudeAiConnectors: "off",
  onRequestMcpServers: "",
} as const;
const NO_INVENTORY_ATOM: Atom.Atom<
  AsyncResult.AsyncResult<OrchestrationV2ListThreadMcpServersResult, unknown>
> = Atom.make(AsyncResult.initial<OrchestrationV2ListThreadMcpServersResult, unknown>()).pipe(
  Atom.withLabel("thread-tools:no-inventory"),
);

/** Switches staged in a thread's Tools tab; they outlive the quick look until the session restarts. */
const useStagedToolOverrides = create<Readonly<Record<string, ThreadToolOverrides>>>(() => ({}));

const stageKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}:${threadId}`;

function setStagedToolOverrides(key: string, value: ThreadToolOverrides | null) {
  useStagedToolOverrides.setState((state) => {
    const { [key]: _previous, ...rest } = state;
    return value === null ? rest : { ...rest, [key]: value };
  });
}

/** Drops every staged switch, open tool kind and search, as a fresh page load does. */
export function resetStagedToolOverrides() {
  useStagedToolOverrides.setState({}, true);
  useToolBrowsing.setState({}, true);
}

/** What a thread's Tools tab reads: its provider's tool settings and the tools Settings manages. */
export interface ThreadToolsSource {
  readonly environmentId: EnvironmentId;
  /** The thread's project, whose Settings defaults its Settings-managed tools follow. */
  readonly projectId: ProjectId | null;
  readonly thread: ComposerToolsThread;
  readonly provider: Pick<
    ClaudeSettings,
    "omittedBuiltinTools" | "claudeAiConnectors" | "onRequestMcpServers"
  >;
  readonly showClaudeTools: boolean;
  readonly managed: ReturnType<typeof managedToolsForThread>;
}

/**
 * Undefined while the thread or server settings load, null when there are no controls.
 * Everything comes from provider settings and the thread shell.
 */
export function useThreadToolsSource(
  threadRef: ScopedThreadRef | null,
): ThreadToolsSource | null | undefined {
  const environmentId = threadRef?.environmentId ?? null;
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    environmentId !== null && shell !== null ? { environmentId, projectId: shell.projectId } : null,
  );
  const configs = useServerConfigs();
  const providerCatalogs = useEnvironmentProviders();
  const config = environmentId === null ? undefined : configs.get(environmentId);
  const provider = shell === null ? null : threadToolsProvider(config, shell.providerInstanceId);
  const managed =
    config && shell && environmentId !== null
      ? managedToolsForThread(
          config,
          providerCatalogs.get(environmentId) ?? [],
          shell.projectId,
          shell.providerInstanceId,
          shell.worktreePath ?? project?.workspaceRoot ?? null,
        )
      : [];
  if (environmentId === null) return null;
  if (shell === null || config === undefined) return undefined;
  if (provider === null && managed.length === 0) return null;
  return {
    environmentId,
    projectId: shell.projectId,
    thread: shell,
    provider: provider ?? NO_CLAUDE_TOOLS,
    showClaudeTools: provider !== null,
    managed,
  };
}

/**
 * The row item for a thread's tools: a wrench that opens the Context quick look on its Tools tab.
 * Hidden where the thread has no tools to change.
 */
export function useComposerToolsRowItem(threadRef: ScopedThreadRef | null): ComposerRowItem {
  const source = useThreadToolsSource(threadRef) ?? null;
  return {
    id: "tools",
    priority: COMPOSER_ROW_PRIORITY.tools,
    hidden: source === null,
    renderRowItem: () =>
      source !== null && threadRef !== null ? (
        <ComposerToolsControl threadRef={threadRef} source={source} />
      ) : null,
    renderMenuRow: ({ setValueElement, openQuickLook }) =>
      threadRef === null ? null : (
        <ToolsMenuRow
          threadRef={threadRef}
          setValueElement={setValueElement}
          openQuickLook={openQuickLook}
        />
      ),
  };
}

function ToolsMenuRow({
  threadRef,
  setValueElement,
  openQuickLook,
}: {
  threadRef: ScopedThreadRef;
  setValueElement: (element: HTMLElement | null) => void;
  openQuickLook: () => HTMLElement | null;
}) {
  const { toggle } = useComposerLocalArea(threadRef);
  return (
    <MenuItem onClick={() => toggle("context", openQuickLook(), CONTEXT_TOOLS_TAB)}>
      <WrenchIcon />
      Tools
      <MenuItemDetail ref={setValueElement} />
    </MenuItem>
  );
}

/** The Context quick look's tab for the thread's tools. */
export const CONTEXT_TOOLS_TAB = "Tools" as const;

/** The wrench: a shortcut into the Context quick look's Tools tab. */
export function ComposerToolsControl({
  threadRef,
  source,
}: {
  threadRef: ScopedThreadRef;
  source: ThreadToolsSource;
}) {
  const rowPlacement = useComposerRowItemPlacement();
  const { open, toggle } = useComposerLocalArea(threadRef);
  const label = toolsLabel(
    source.showClaudeTools ? source.provider : null,
    source.thread.toolOverrides,
  );
  const expanded = open?.kind === "context" && open.tab === CONTEXT_TOOLS_TAB;
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <ComposerControl
            size="xs"
            aria-label={
              label.text
                ? `${label.text}. Change tools for this thread`
                : "Change tools for this thread"
            }
            aria-expanded={expanded}
            data-thread-tools-trigger=""
            onClick={(event) => toggle("context", event.currentTarget, CONTEXT_TOOLS_TAB)}
          >
            <WrenchIcon aria-hidden="true" />
          </ComposerControl>
        </TooltipTrigger>
        <TooltipPopup>{label.text || "Tools"}</TooltipPopup>
      </Tooltip>
      {rowPlacement?.menuValue ? createPortal(label.value, rowPlacement.menuValue) : null}
    </>
  );
}

const TOOL_KINDS = ["builtin", "mcp", "skills"] as const;
type ToolKind = (typeof TOOL_KINDS)[number];
const TOOL_KIND_LABEL: Record<ToolKind, string> = {
  builtin: "Built-in",
  mcp: "MCP",
  skills: "Skills",
};
/** The measured context category each tab's tools fill. */
const TOOL_KIND_CATEGORY = {
  builtin: "tools",
  mcp: "mcp",
  skills: "skills",
} as const satisfies Record<ToolKind, keyof ProviderTurnContextBreakdown["categories"]>;

/** A token count as far as anything knows it: measured by the provider, estimated, or unknown. */
type TokenReading =
  | { readonly kind: "measured"; readonly tokens: number }
  | { readonly kind: "estimate"; readonly tokens: number }
  | { readonly kind: "unknown" };

const UNKNOWN_TOKENS: TokenReading = { kind: "unknown" };

interface ToolBrowsing {
  readonly kind?: ToolKind;
  readonly query?: string;
}

/**
 * Each thread's open tool kind and search, kept for the session so the Context quick look and
 * Context's Tools tab pick up where the other left off.
 */
const useToolBrowsing = create<Readonly<Record<string, ToolBrowsing>>>(() => ({}));

function setToolBrowsing(key: string, change: ToolBrowsing) {
  useToolBrowsing.setState((state) => ({ ...state, [key]: { ...state[key], ...change } }));
}

/**
 * A thread's tools: built-in tools, MCP servers and skills on their own tabs, with a search over
 * the open tab. Switches are staged until Restart agent session, which a running turn or
 * background work blocks, so browsing never restarts the session.
 */
export function ThreadToolsPanel({
  source: { environmentId, projectId, thread, provider, showClaudeTools, managed },
  measured = null,
  onApplied,
}: {
  source: ThreadToolsSource;
  measured?: ProviderTurnContextBreakdown | null;
  onApplied?: () => void;
}) {
  const key = stageKey(environmentId, thread.id);
  const saved = thread.toolOverrides ?? EMPTY_TOOL_OVERRIDES;
  const staged = useStagedToolOverrides((state) => state[key]) ?? saved;
  const onStage = (value: ThreadToolOverrides) => setStagedToolOverrides(key, value);
  // Read only while open, so a closed quick look costs no permission lookups.
  const permitted = useAtomValue(
    orchestrationEnvironment.setThreadToolOverrides.permissionAtom(environmentId),
  );
  const setToolOverrides = useAtomCommand(orchestrationEnvironment.setThreadToolOverrides, {
    reportFailure: false,
  });
  const [failure, setFailure] = useState<string | null>(null);
  const canList = useAtomValue(
    orchestrationEnvironment.threadMcpServers.permissionAtom(environmentId),
  );
  // Mounted only while the tab is open; closing it or switching threads drops the request.
  const inventoryAtom =
    canList && showClaudeTools
      ? orchestrationEnvironment.threadMcpServers({ environmentId, input: { threadId: thread.id } })
      : NO_INVENTORY_ATOM;
  const inventory = useAtomValue(inventoryAtom);
  const retryInventory = useAtomRefresh(inventoryAtom);
  const servers = AsyncResult.isSuccess(inventory) ? inventory.value.servers : [];
  const rows = toolRows(provider);
  const footer = toolsFooterState({
    provider,
    rows,
    saved,
    staged,
    ordinaryServerNames: servers.filter((server) => !server.connector).map((server) => server.name),
    turnRunning: threadTurnRunning(thread.runtime?.status),
    backgroundWork: thread.pendingBackgroundTasks.length > 0,
  });
  const [sending, setSending] = useState(false);
  const pinnedFooter = usePinnedFooter();
  const kinds = TOOL_KINDS.filter((kind) =>
    kind === "skills"
      ? managed.some((entry) => entry.kind === "skills")
      : kind === "mcp"
        ? showClaudeTools || managed.some((entry) => entry.kind === "mcpServers")
        : showClaudeTools,
  );
  const browsing = useToolBrowsing((state) => state[key]);
  const setKind = (kind: ToolKind) => setToolBrowsing(key, { kind });
  const setQuery = (query: string) => setToolBrowsing(key, { query });
  // A tab can disappear while open, as when the thread moves off Claude; fall back to the first.
  const kind =
    browsing?.kind !== undefined && kinds.includes(browsing.kind)
      ? browsing.kind
      : (kinds[0] ?? "builtin");
  const query = browsing?.query ?? "";
  const [showHelp, setShowHelp] = useState(false);
  const helpId = useId();
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(needle);
  const measuredTokens = new Map(
    (measured?.mcpServers ?? []).map((server) => [server.name, server.tokens]),
  );
  const restart = async () => {
    setSending(true);
    setFailure(null);
    const result = await setToolOverrides({
      environmentId,
      input: { threadId: thread.id, toolOverrides: staged },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      setFailure(error instanceof Error ? error.message : "Could not restart the agent session.");
      return;
    }
    toastManager.add({ type: "success", title: threadToolOverridesNotice(staged) });
    setStagedToolOverrides(key, null);
    onApplied?.();
  };
  const visibleRows = rows.filter((row) => matches(row.label));
  const kindTotal = (entry: ToolKind) =>
    showClaudeTools ? (
      <MeasuredTotal
        label={entry === "builtin" ? "Built-in tools" : TOOL_KIND_LABEL[entry]}
        measured={measured}
        category={TOOL_KIND_CATEGORY[entry]}
      />
    ) : null;
  return (
    <section
      aria-label="Tools for this thread"
      className="flex min-h-0 flex-col [&_*]:scroll-mb-(--tools-footer-height)"
      style={{ "--tools-footer-height": `${pinnedFooter.pinnedHeight ?? 0}px` } as CSSProperties}
    >
      <div className="flex items-start gap-1 px-2 pb-1.5">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          These switches change only this thread. They apply after its agent session restarts.
        </p>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="How tools load"
          aria-expanded={showHelp}
          aria-controls={helpId}
          onClick={() => setShowHelp((shown) => !shown)}
        >
          <InfoIcon aria-hidden="true" />
        </Button>
      </div>
      {showHelp ? <ToolsHelp id={helpId} measured={measured} /> : null}
      <Tabs.Root
        value={kind}
        onValueChange={(value) => setKind(value as ToolKind)}
        className="flex min-h-0 flex-col"
      >
        <div className="relative flex min-w-0 items-center gap-1 px-2 pb-1.5">
          <Tabs.List aria-label="Tool kinds" className={NESTED_TAB_LIST_CLASS}>
            {kinds.map((entry) => (
              <Tabs.Tab key={entry} value={entry} className={NESTED_TAB_CLASS}>
                {TOOL_KIND_LABEL[entry]}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <SideToolSearch
            label={`Search ${TOOL_KIND_LABEL[kind]} tools`}
            value={query}
            onChange={setQuery}
          />
        </div>
        <Tabs.Panel value="builtin">
          {kindTotal("builtin")}
          {rows.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground text-xs">
              No built-in tools are left out for this provider.
            </p>
          ) : visibleRows.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground text-xs">No matching tools.</p>
          ) : (
            <ul className="divide-y" aria-label="Built-in tools">
              {visibleRows.map((row) => (
                <ToolSwitchRow
                  key={row.key}
                  label={row.label}
                  description={row.description}
                  tokens={{ kind: "estimate", tokens: row.estimatedTokens }}
                  on={isRowOn(row, staged)}
                  onChange={(on) => onStage(withRowSwitched(staged, row.key, on))}
                />
              ))}
            </ul>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="mcp">
          {kindTotal("mcp")}
          {showClaudeTools && (
            <McpServersSection
              canList={canList}
              inventory={inventory}
              onRetry={retryInventory}
              provider={provider}
              measured={measured}
              measuredTokens={measuredTokens}
              saved={saved}
              staged={staged}
              onStage={onStage}
              searching={needle.length > 0}
              matches={matches}
            />
          )}
          <ManagedSection
            kind="mcpServers"
            managed={managed}
            measuredTokens={showClaudeTools ? measuredTokens : null}
            staged={staged}
            onStage={onStage}
            matches={matches}
          />
          <ToolDefaultsLink
            environmentId={environmentId}
            projectId={projectId}
            tab="mcp"
            shown={managed.some((entry) => entry.kind === "mcpServers")}
          />
        </Tabs.Panel>
        <Tabs.Panel value="skills">
          {kindTotal("skills")}
          <ManagedSection
            kind="skills"
            managed={managed}
            measuredTokens={null}
            staged={staged}
            onStage={onStage}
            matches={matches}
          />
          <ToolDefaultsLink
            environmentId={environmentId}
            projectId={projectId}
            tab="skills"
            shown={managed.some((entry) => entry.kind === "skills")}
          />
        </Tabs.Panel>
      </Tabs.Root>
      <ToolsFooter
        state={footer}
        permitted={permitted}
        failure={failure}
        sending={sending}
        onRestart={() => void restart()}
        footerRef={pinnedFooter.ref}
        pinned={pinnedFooter.pinnedHeight !== null}
      />
    </section>
  );
}

/** How tools reach the model's context, and what a restart can do to cached input. */
function ToolsHelp({
  id,
  measured,
}: {
  id: string;
  measured: ProviderTurnContextBreakdown | null;
}) {
  const toolSearch = measured?.toolSearch;
  return (
    <div
      id={id}
      className="mx-2 mb-1.5 space-y-1 rounded-md border bg-muted/40 px-2.5 py-2 text-xs"
    >
      <p>
        Tools that are on load with the agent session, so their definitions take context before your
        first message and stay there each turn. Off and On request keep them out.
      </p>
      <p className="text-muted-foreground">
        {toolSearch === undefined
          ? "The provider has not reported whether it defers MCP tool definitions."
          : toolSearch.enabled
            ? "Tool search is on: the provider loads MCP tool definitions only when a task needs them."
            : "Tool search is off: every MCP tool's full definition loads with each request."}
      </p>
      <p className="text-muted-foreground">
        Plain counts were measured by the provider after the latest turn. Counts marked est. are
        Weave's estimates. Unknown means nothing has measured it yet.
      </p>
      <p className="text-muted-foreground">
        Restarting reloads this thread's tools, settings, skills and MCP servers even when nothing
        changed. The chat stays, but the next message may not reuse cached input, which can make it
        slower and cost more.
      </p>
    </div>
  );
}

/** One tab's measured share of the context window, or unknown before the provider reports it. */
function MeasuredTotal({
  label,
  measured,
  category,
}: {
  label: string;
  measured: ProviderTurnContextBreakdown | null;
  category: keyof ProviderTurnContextBreakdown["categories"];
}) {
  return (
    <p className="flex items-baseline justify-between gap-2 px-3 pb-1 text-muted-foreground text-xs">
      <span>{label} in context</span>
      <TokenCount
        reading={
          measured === null
            ? UNKNOWN_TOKENS
            : { kind: "measured", tokens: measured.categories[category] }
        }
      />
    </p>
  );
}

/**
 * Opens the Settings page that owns the defaults these Settings-managed tools follow, scoped to
 * this thread's checkout. Hidden where there is no such tool or the checkout can't be found, so it
 * never lands on a broader scope than the thread's.
 */
function ToolDefaultsLink({
  environmentId,
  projectId,
  tab,
  shown,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  tab: "mcp" | "skills";
  shown: boolean;
}) {
  if (!shown || projectId === null) return null;
  return (
    <ToolDefaultsLinkForProject environmentId={environmentId} projectId={projectId} tab={tab} />
  );
}

function ToolDefaultsLinkForProject({
  environmentId,
  projectId,
  tab,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  tab: "mcp" | "skills";
}) {
  const navigate = useNavigate();
  const groups = useSettingsProjectGroups();
  const group = groups.find((candidate) =>
    candidate.memberProjects.some(
      (member) => member.id === projectId && member.environmentId === environmentId,
    ),
  );
  const checkout = group?.memberProjects.find(
    (member) => member.id === projectId && member.environmentId === environmentId,
  );
  if (group === undefined || checkout === undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2 text-xs">
      <p className="min-w-0 flex-1 text-muted-foreground">
        Defaults in Settings apply to every thread in this checkout, this one included after a
        restart. Switches set here stay.
      </p>
      <Button
        size="xs"
        variant="outline"
        onClick={() =>
          void navigate({
            to: "/settings/tools",
            search: {
              tab,
              project: group.projectKey,
              machine: environmentId,
              checkout: checkout.physicalProjectKey,
            },
          })
        }
      >
        <SettingsIcon aria-hidden="true" />
        {tab === "skills" ? "Skill defaults" : "MCP server defaults"}
      </Button>
    </div>
  );
}

function ManagedSection({
  kind,
  managed,
  measuredTokens,
  staged,
  onStage,
  matches,
}: {
  kind: "mcpServers" | "skills";
  managed: ReturnType<typeof managedToolsForThread>;
  /** Per-server counts the provider measured, or null where it measures none for this kind. */
  measuredTokens: ReadonlyMap<string, number> | null;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
  matches: (name: string) => boolean;
}) {
  const entries = managed.filter((entry) => entry.kind === kind);
  if (entries.length === 0) return null;
  const title = kind === "skills" ? "Skills" : "MCP servers from Settings";
  const visible = entries.filter(({ name }) => matches(name));
  return (
    <section aria-label={title}>
      <h3 className="border-y px-3 py-2 text-sm font-medium">{title}</h3>
      {visible.length === 0 && (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {kind === "skills" ? "No matching skills." : "No matching servers."}
        </p>
      )}
      <ul className="divide-y">
        {visible.map(({ name, enabled }) => {
          const tokens = measuredTokens?.get(name);
          return (
            <li key={name}>
              <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-accent/50">
                <Switch
                  size="sm"
                  checked={typeof staged[kind]?.[name] === "boolean" ? staged[kind][name] : enabled}
                  onCheckedChange={(on) => {
                    const switches: Record<string, boolean> = { ...staged[kind] };
                    if (on === enabled) delete switches[name];
                    else switches[name] = on;
                    onStage({ ...staged, [kind]: switches });
                  }}
                />
                <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{name}</span>
                {typeof staged[kind]?.[name] === "boolean" && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    Set for this thread
                  </span>
                )}
                {measuredTokens === null ? null : (
                  <TokenCount
                    reading={tokens === undefined ? UNKNOWN_TOKENS : { kind: "measured", tokens }}
                  />
                )}
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function McpServersSection({
  canList,
  inventory,
  onRetry,
  provider,
  measured,
  measuredTokens,
  saved,
  staged,
  onStage,
  searching,
  matches,
}: {
  canList: boolean;
  inventory: AsyncResult.AsyncResult<OrchestrationV2ListThreadMcpServersResult, unknown>;
  onRetry: () => void;
  provider: Pick<ClaudeSettings, "claudeAiConnectors" | "onRequestMcpServers">;
  measured: ProviderTurnContextBreakdown | null;
  measuredTokens: ReadonlyMap<string, number>;
  saved: ThreadToolOverrides;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
  searching: boolean;
  matches: (name: string) => boolean;
}) {
  const servers = AsyncResult.isSuccess(inventory) ? inventory.value.servers : [];
  const group: ConnectorsGroup = {
    provider,
    saved,
    names: servers.filter((server) => server.connector).map((server) => server.name),
    onRequestDefaults: onRequestDefaults(provider),
  };
  const sections = mcpServerSections({
    inventory: servers,
    provider,
    staged,
    onRequestDefaults: group.onRequestDefaults,
  });
  const visibleServers = sections.servers.filter((row) => matches(row.name));
  const visibleConnectors = sections.connectors.filter((row) => matches(row.name));
  // The connectors switch stays while a search finds it or one of its connectors.
  const showMaster = matches("claude.ai connectors") || visibleConnectors.length > 0;
  const measuredConnectors = measured?.mcpServers.filter((server) => server.connector) ?? [];
  const tokensOf = (name: string): TokenReading => {
    const tokens = measuredTokens.get(name);
    return tokens === undefined ? UNKNOWN_TOKENS : { kind: "measured", tokens };
  };
  const modeChange = (name: string) => (mode: "off" | "on" | "request") =>
    onStage(
      mode === "request"
        ? withMcpServerOnRequest(staged, name, group)
        : withMcpServerSwitched(staged, name, mode === "on", group),
    );
  return (
    <section className="border-t" aria-label="MCP servers">
      <h3 className="px-3 pt-2 font-medium text-muted-foreground text-xs">MCP servers</h3>
      <p className="px-3 pb-1 text-muted-foreground text-xs">
        Off keeps a server's tools out of the model's context; the server may still connect. On
        request also keeps them out, but the agent can ask for the server when a task needs it.
      </p>
      {!canList ? (
        <p className="px-3 pb-2 text-muted-foreground text-xs">
          Your access can't list this thread's MCP servers.
        </p>
      ) : AsyncResult.isFailure(inventory) ? (
        <div className="flex items-center gap-2 px-3 pb-2 text-xs">
          <p className="min-w-0 flex-1 text-destructive-foreground">
            Could not list this thread's MCP servers.
          </p>
          <Button size="xs" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : AsyncResult.isSuccess(inventory) ? null : (
        <p className="px-3 pb-2 text-muted-foreground text-xs">Loading MCP servers…</p>
      )}
      {searching && visibleServers.length === 0 && !showMaster ? (
        <p className="px-3 py-2 text-muted-foreground text-xs">No matching servers.</p>
      ) : null}
      {visibleServers.length === 0 ? null : (
        <ul className="divide-y" aria-label="MCP servers">
          {visibleServers.map((row) => (
            <McpServerModeRow
              key={row.name}
              row={row}
              tokens={tokensOf(row.name)}
              onModeChange={modeChange(row.name)}
            />
          ))}
        </ul>
      )}
      {showMaster ? (
        <ConnectorsMaster
          group={group}
          measuredTokens={
            measuredConnectors.length === 0
              ? undefined
              : measuredConnectors.reduce((sum, server) => sum + server.tokens, 0)
          }
          saved={saved}
          staged={staged}
          onStage={onStage}
        />
      ) : null}
      {visibleConnectors.length === 0 ? null : (
        <ul aria-label="claude.ai connectors" className="pb-1">
          {visibleConnectors.map((row) => (
            <McpServerModeRow
              key={row.name}
              row={row}
              nested
              tokens={tokensOf(row.name)}
              onModeChange={modeChange(row.name)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ConnectorsMaster({
  group,
  measuredTokens,
  saved,
  staged,
  onStage,
}: {
  group: ConnectorsGroup;
  /** What the loaded connectors cost as Claude measured it; the flat estimate stands in without it. */
  measuredTokens: number | undefined;
  saved: ThreadToolOverrides;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
}) {
  // Switching off drops connectors chosen one by one, so the user sees it before saving. Choices
  // made in this visit are tracked here; saved ones are read from the thread, so the notice is
  // still there when the popover is reopened.
  const [droppedUnsaved, setDroppedUnsaved] = useState(false);
  const reset = droppedUnsaved || connectorsResetPending(group, saved, staged);
  return (
    <div className="border-t">
      <ToolSwitchRow
        label="claude.ai connectors"
        description={connectorsDescription(group, staged, reset)}
        tokens={
          measuredTokens === undefined
            ? { kind: "estimate", tokens: CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS }
            : { kind: "measured", tokens: measuredTokens }
        }
        on={connectorsOn(group.provider, staged)}
        onChange={(on) => {
          setDroppedUnsaved(!on && connectorsPartial(group, staged));
          onStage(withConnectorsMaster(staged, on, group));
        }}
        asListItem={false}
      />
    </div>
  );
}

function McpServerModeRow({
  row,
  nested = false,
  tokens,
  onModeChange,
}: {
  row: McpServerRow;
  nested?: boolean;
  tokens: TokenReading;
  onModeChange: (mode: "off" | "on" | "request") => void;
}) {
  const mode = row.onRequest ? "request" : row.on ? "on" : "off";
  return (
    <li
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5 pr-3 hover:bg-accent/50",
        nested ? "pl-9" : "pl-3",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-28 items-center gap-2">
        <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
          {row.name}
          {row.active ? null : (
            <span className="text-muted-foreground text-xs"> · not loaded in this session</span>
          )}
        </span>
        <TokenCount reading={tokens} />
      </div>
      <ToggleGroup
        aria-label={row.name}
        size="segmented-compact"
        value={[mode]}
        onValueChange={([next]) => {
          if (next === "off" || next === "on" || next === "request") onModeChange(next);
        }}
      >
        <ToggleGroupItem value="off">Off</ToggleGroupItem>
        <ToggleGroupItem value="on">On</ToggleGroupItem>
        <ToggleGroupItem value="request">On request</ToggleGroupItem>
      </ToggleGroup>
    </li>
  );
}

function ToolSwitchRow({
  label,
  description,
  tokens,
  on,
  onChange,
  asListItem = true,
}: {
  label: string;
  description: string;
  tokens: TokenReading;
  on: boolean;
  onChange: (on: boolean) => void;
  asListItem?: boolean;
}) {
  const content = (
    <label className="grid cursor-pointer grid-cols-[auto_1fr_auto] items-start gap-2.5 px-3 py-2 hover:bg-accent/50">
      <Switch size="sm" className="mt-0.5" checked={on} onCheckedChange={onChange} />
      <span className="min-w-0">
        <span className="block font-medium text-sm">{label}</span>
        <span className="block text-muted-foreground text-xs">{description}</span>
      </span>
      <TokenCount reading={tokens} className="pt-0.5" />
    </label>
  );
  return asListItem ? <li>{content}</li> : content;
}

const TOKEN_READING_NOTE: Record<TokenReading["kind"], string> = {
  measured: "Measured by the provider after the latest turn",
  estimate: "Weave's estimate; the provider has not measured it",
  unknown: "Nothing has measured this yet",
};

/**
 * A token count that says how it is known: a measured count is plain, an estimate is marked est.,
 * and an unknown one says so. Screen readers hear the source with the number.
 */
function TokenCount({ reading, className }: { reading: TokenReading; className?: string }) {
  const visible =
    reading.kind === "unknown"
      ? "Unknown"
      : reading.kind === "estimate"
        ? `~${formatTokenEstimate(reading.tokens)} est.`
        : formatTokenEstimate(reading.tokens);
  const spoken =
    reading.kind === "unknown"
      ? "Token count unknown"
      : reading.kind === "estimate"
        ? `About ${formatTokenEstimate(reading.tokens)} tokens, estimated`
        : `${formatTokenEstimate(reading.tokens)} tokens, measured after the latest turn`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "shrink-0 font-mono text-muted-foreground text-xs tabular-nums",
              className,
            )}
          />
        }
      >
        <span aria-hidden="true">{visible}</span>
        <span className="sr-only">{spoken}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">{TOKEN_READING_NOTE[reading.kind]}</TooltipPopup>
    </Tooltip>
  );
}

/** The nearest ancestor that scrolls vertically, which a sticky footer pins against. */
function scrollParent(element: HTMLElement) {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/**
 * Pins the footer to the bottom of its scroll container only while it takes at most a third of
 * it, so a short or resized quick look scrolls the footer with the list instead of covering it.
 * Returns the pinned height, which rows keep clear of when focus scrolls them into view.
 */
function usePinnedFooter() {
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const [pinnedHeight, setPinnedHeight] = useState<number | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the footer against its scroll container with observeResize to decide whether pinning it leaves room for the list
  useEffect(() => {
    const scroller = footer === null ? null : scrollParent(footer);
    if (footer === null || scroller === null) return;
    return observeResize([footer, scroller], () => {
      const height = footer.offsetHeight;
      setPinnedHeight(height * 3 <= scroller.clientHeight ? height : null);
    });
  }, [footer]);
  return { ref: setFooter, pinnedHeight };
}

function ToolsFooter({
  state,
  permitted,
  failure,
  sending,
  onRestart,
  footerRef,
  pinned,
}: {
  state: ToolsFooterState;
  permitted: boolean;
  failure: string | null;
  sending: boolean;
  onRestart: () => void;
  footerRef: (element: HTMLElement | null) => void;
  pinned: boolean;
}) {
  const blocked = state.kind === "running" || state.kind === "background";
  return (
    <footer
      ref={footerRef}
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1.5 border-t bg-card px-3 py-2",
        pinned && "sticky bottom-0",
      )}
    >
      <div className="min-w-0 flex-[1_1_16rem] space-y-0.5 text-xs" aria-live="polite">
        {state.kind === "running" ? (
          <p className="text-warning-foreground">
            A turn is running. Stop it or let it finish, then restart. Your switches are kept.
          </p>
        ) : state.kind === "background" ? (
          <p className="text-warning-foreground">
            Background agents or commands are running, and a restart would end them. Wait, or press
            Stop.
          </p>
        ) : state.kind === "unchanged" ? (
          <p>
            <span className="font-medium">Nothing changed</span>.{" "}
            <span className="text-muted-foreground">
              A restart still reloads settings, skills and MCP servers.
            </span>
          </p>
        ) : (
          <p>
            <span className="font-medium">{toolsChangedSummary(state)}</span>.{" "}
            <span className="text-muted-foreground">Applies from the next message.</span>
          </p>
        )}
        <p className="text-muted-foreground">
          The chat stays, but the next message may not reuse cached input and can cost more.
        </p>
        {permitted ? null : (
          <p className="text-muted-foreground">Your access can't change this thread's tools.</p>
        )}
        {failure === null ? null : <p className="text-destructive-foreground">{failure}</p>}
      </div>
      <Button
        size="xs"
        variant={state.kind === "unchanged" ? "outline" : "default"}
        disabled={blocked || sending || !permitted}
        onClick={onRestart}
      >
        Restart agent session
      </Button>
    </footer>
  );
}
