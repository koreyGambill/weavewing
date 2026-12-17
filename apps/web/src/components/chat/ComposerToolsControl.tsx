import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS,
  type ClaudeSettings,
  type EnvironmentId,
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
import { WrenchIcon } from "lucide-react";
import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { create } from "zustand";
import { createPortal } from "react-dom";

import { useEnvironmentProviders } from "../../state/environments";
import { useProject, useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { cn } from "~/lib/utils";
import { ComposerControl } from "./ComposerControl";
import { useComposerRowItemPlacement } from "./ComposerRow";
import { COMPOSER_ROW_PRIORITY, type ComposerRowItem } from "./composerRowItems";
import { QUICK_LOOK_TAB_CLASS } from "./ComposerLocalArea";
import { useComposerLocalArea } from "./composerLocalAreaState";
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

/** Drops every staged switch, as a fresh page load does. */
export function resetStagedToolOverrides() {
  useStagedToolOverrides.setState({}, true);
}

/** What a thread's Tools tab reads: its provider's tool settings and the tools Settings manages. */
export interface ThreadToolsSource {
  readonly environmentId: EnvironmentId;
  readonly thread: ComposerToolsThread;
  readonly provider: Pick<
    ClaudeSettings,
    "omittedBuiltinTools" | "claudeAiConnectors" | "onRequestMcpServers"
  >;
  readonly showClaudeTools: boolean;
  readonly managed: ReturnType<typeof managedToolsForThread>;
}

/**
 * The thread's tools, or null for threads not on Claude and on servers without per-thread tools.
 * Everything comes from provider settings and the thread shell.
 */
export function useThreadToolsSource(threadRef: ScopedThreadRef | null): ThreadToolsSource | null {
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
  if (environmentId === null || shell === null || (provider === null && managed.length === 0))
    return null;
  return {
    environmentId,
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
  const source = useThreadToolsSource(threadRef);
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

/**
 * A thread's tools: built-in tools, MCP servers and skills on their own tabs, with a search over
 * the open tab. Switches are staged until Restart agent session, which a running turn or
 * background work blocks, so nothing restarts the session by surprise.
 */
export function ThreadToolsPanel({
  source: { environmentId, thread, provider, showClaudeTools, managed },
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
  const kinds = TOOL_KINDS.filter((kind) =>
    kind === "skills"
      ? managed.some((entry) => entry.kind === "skills")
      : kind === "mcp"
        ? showClaudeTools || managed.some((entry) => entry.kind === "mcpServers")
        : showClaudeTools,
  );
  const [kind, setKind] = useState<ToolKind>(kinds[0] ?? "builtin");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(needle);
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
  return (
    <section aria-label="Tools for this thread" className="flex min-h-0 flex-col">
      <p className="px-2 pb-1.5 text-muted-foreground text-xs">
        Changes apply after the agent session restarts.
      </p>
      <Tabs.Root
        value={kind}
        onValueChange={(value) => setKind(value as ToolKind)}
        className="flex min-h-0 flex-col"
      >
        <div className="flex flex-wrap items-center gap-2 px-2 pb-1.5">
          <Tabs.List aria-label="Tool kinds" className="flex gap-0.5">
            {kinds.map((entry) => (
              <Tabs.Tab key={entry} value={entry} className={QUICK_LOOK_TAB_CLASS}>
                {TOOL_KIND_LABEL[entry]}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Input
            size="sm"
            type="search"
            className="ms-auto w-44 min-w-0"
            aria-label={`Search ${TOOL_KIND_LABEL[kind]} tools`}
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Tabs.Panel value="builtin">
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
                  estimatedTokens={row.estimatedTokens}
                  on={isRowOn(row, staged)}
                  onChange={(on) => onStage(withRowSwitched(staged, row.key, on))}
                />
              ))}
            </ul>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="mcp">
          {showClaudeTools && (
            <McpServersSection
              canList={canList}
              inventory={inventory}
              onRetry={retryInventory}
              provider={provider}
              measured={measured}
              saved={saved}
              staged={staged}
              onStage={onStage}
              matches={matches}
            />
          )}
          <ManagedSection
            kind="mcpServers"
            managed={managed}
            staged={staged}
            onStage={onStage}
            matches={matches}
          />
        </Tabs.Panel>
        <Tabs.Panel value="skills">
          <ManagedSection
            kind="skills"
            managed={managed}
            staged={staged}
            onStage={onStage}
            matches={matches}
          />
        </Tabs.Panel>
      </Tabs.Root>
      <ToolsFooter
        state={footer}
        permitted={permitted}
        failure={failure}
        sending={sending}
        onRestart={() => void restart()}
      />
    </section>
  );
}

function ManagedSection({
  kind,
  managed,
  staged,
  onStage,
  matches,
}: {
  kind: "mcpServers" | "skills";
  managed: ReturnType<typeof managedToolsForThread>;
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
        {visible.map(({ name, enabled }) => (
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
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              {typeof staged[kind]?.[name] === "boolean" && (
                <span className="shrink-0 text-xs text-muted-foreground">Set for this thread</span>
              )}
            </label>
          </li>
        ))}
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
  saved,
  staged,
  onStage,
  matches,
}: {
  canList: boolean;
  inventory: AsyncResult.AsyncResult<OrchestrationV2ListThreadMcpServersResult, unknown>;
  onRetry: () => void;
  provider: Pick<ClaudeSettings, "claudeAiConnectors" | "onRequestMcpServers">;
  measured: ProviderTurnContextBreakdown | null;
  saved: ThreadToolOverrides;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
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
  const measuredTokens = new Map(
    (measured?.mcpServers ?? []).map((server) => [server.name, server.tokens]),
  );
  const measuredConnectors = measured?.mcpServers.filter((server) => server.connector) ?? [];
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
      {sections.servers.length === 0 ? null : (
        <ul className="divide-y" aria-label="MCP servers">
          {sections.servers
            .filter((row) => matches(row.name))
            .map((row) => (
              <McpServerModeRow
                key={row.name}
                row={row}
                measuredTokens={measuredTokens.get(row.name)}
                onModeChange={(mode) =>
                  onStage(
                    mode === "request"
                      ? withMcpServerOnRequest(staged, row.name, group)
                      : withMcpServerSwitched(staged, row.name, mode === "on", group),
                  )
                }
              />
            ))}
        </ul>
      )}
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
      {sections.connectors.length === 0 ? null : (
        <ul aria-label="claude.ai connectors" className="pb-1">
          {sections.connectors
            .filter((row) => matches(row.name))
            .map((row) => (
              <McpServerModeRow
                key={row.name}
                row={row}
                nested
                measuredTokens={measuredTokens.get(row.name)}
                onModeChange={(mode) =>
                  onStage(
                    mode === "request"
                      ? withMcpServerOnRequest(staged, row.name, group)
                      : withMcpServerSwitched(staged, row.name, mode === "on", group),
                  )
                }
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
        {...(measuredTokens === undefined
          ? { estimatedTokens: CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS }
          : { measuredTokens })}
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
  measuredTokens,
  onModeChange,
}: {
  row: McpServerRow;
  nested?: boolean;
  measuredTokens: number | undefined;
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
        {measuredTokens === undefined ? null : <MeasuredTokens tokens={measuredTokens} />}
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
  estimatedTokens,
  measuredTokens,
  on,
  onChange,
  asListItem = true,
}: {
  label: string;
  description: string;
  estimatedTokens?: number;
  measuredTokens?: number;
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
      {measuredTokens !== undefined ? (
        <MeasuredTokens tokens={measuredTokens} className="pt-0.5" />
      ) : estimatedTokens === undefined ? null : (
        <span className="pt-0.5 font-mono text-muted-foreground text-xs tabular-nums">
          ~{formatTokenEstimate(estimatedTokens)}
        </span>
      )}
    </label>
  );
  return asListItem ? <li>{content}</li> : content;
}

/** A count Claude measured, so it carries no "~" and says where it came from on hover. */
function MeasuredTokens({ tokens, className }: { tokens: number; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className={cn("font-mono text-muted-foreground text-xs tabular-nums", className)} />
        }
      >
        {formatTokenEstimate(tokens)}
      </TooltipTrigger>
      <TooltipPopup side="top">Measured by Claude after the latest turn</TooltipPopup>
    </Tooltip>
  );
}

function ToolsFooter({
  state,
  permitted,
  failure,
  sending,
  onRestart,
}: {
  state: ToolsFooterState;
  permitted: boolean;
  failure: string | null;
  sending: boolean;
  onRestart: () => void;
}) {
  const blocked = state.kind === "running" || state.kind === "background";
  return (
    <footer className="sticky bottom-0 flex shrink-0 items-center gap-3 border-t bg-card px-3 py-2.5">
      <div className="min-w-0 flex-1 text-xs" aria-live="polite">
        {state.kind === "running" ? (
          <p className="text-warning-foreground">
            A turn is running. Stop it or wait for it to finish, then restart the agent session.
            Your switches are kept.
          </p>
        ) : state.kind === "background" ? (
          <p className="text-warning-foreground">
            This session is running background agents or commands that a restart would end. Wait for
            them, or press Stop.
          </p>
        ) : state.kind === "unchanged" ? (
          <>
            <p>Nothing changed</p>
            <p className="text-muted-foreground">
              Restart the agent session to pick up changed settings, skills or MCP servers.
            </p>
          </>
        ) : (
          <>
            <p>{toolsChangedSummary(state)}</p>
            <p className="text-muted-foreground">
              The session restarts before the next message and keeps the conversation. That message
              can raise the uncached input.
            </p>
          </>
        )}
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
