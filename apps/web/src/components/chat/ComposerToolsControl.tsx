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
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useEnvironmentProviders } from "../../state/environments";
import { useProject, useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MenuItem, MenuItemDetail } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { cn } from "~/lib/utils";
import { ComposerControl } from "./ComposerControl";
import { useComposerRowItemPlacement } from "./ComposerRow";
import { COMPOSER_ROW_PRIORITY, type ComposerRowItem } from "./composerRowItems";
import { composerFloatingLayerProps } from "./composerEventScope";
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

/**
 * The row item for a thread's tools. Hidden for threads not on Claude and on servers without
 * per-thread tools; everything it shows comes from provider settings and the thread shell.
 */
export function useComposerToolsRowItem(
  threadRef: ScopedThreadRef | null,
  measured: ProviderTurnContextBreakdown | null = null,
): ComposerRowItem {
  const environmentId = threadRef?.environmentId ?? null;
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    environmentId !== null && shell !== null ? { environmentId, projectId: shell.projectId } : null,
  );
  const configs = useServerConfigs();
  const providerCatalogs = useEnvironmentProviders();
  const config = environmentId === null ? undefined : configs.get(environmentId);
  const controlRef = useRef<ComposerToolsControlHandle>(null);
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
  const available = provider !== null || managed.length > 0;
  return {
    id: "tools",
    priority: COMPOSER_ROW_PRIORITY.tools,
    hidden: environmentId === null || shell === null || !available,
    renderRowItem: () =>
      environmentId !== null && shell !== null && available ? (
        <ComposerToolsControl
          ref={controlRef}
          environmentId={environmentId}
          thread={shell}
          provider={provider ?? NO_CLAUDE_TOOLS}
          showClaudeTools={provider !== null}
          managed={managed}
          measured={measured}
        />
      ) : null,
    renderMenuRow: ({ openPopover, setValueElement }) => (
      <MenuItem onClick={() => openPopover(() => controlRef.current?.open())}>
        <WrenchIcon />
        Tools
        <MenuItemDetail ref={setValueElement} />
      </MenuItem>
    ),
  };
}

export interface ComposerToolsControlHandle {
  readonly open: () => void;
}

export function ComposerToolsControl({
  ref,
  environmentId,
  thread,
  provider,
  showClaudeTools = true,
  managed = [],
  measured = null,
}: {
  ref?: Ref<ComposerToolsControlHandle>;
  measured?: ProviderTurnContextBreakdown | null;
  environmentId: EnvironmentId;
  thread: ComposerToolsThread;
  showClaudeTools?: boolean;
  managed?: ReturnType<typeof managedToolsForThread>;
  provider: Pick<
    ClaudeSettings,
    "omittedBuiltinTools" | "claudeAiConnectors" | "onRequestMcpServers"
  >;
}) {
  const [open, setOpen] = useState(false);
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), []);
  const rowPlacement = useComposerRowItemPlacement();
  // Staged switches outlive a closed popover, so stopping a turn does not lose them.
  const [staged, setStaged] = useState<{
    readonly threadId: ThreadId;
    readonly value: ThreadToolOverrides;
  } | null>(null);
  const saved = thread.toolOverrides ?? EMPTY_TOOL_OVERRIDES;
  const stagedValue = staged?.threadId === thread.id ? staged.value : saved;
  const label = toolsLabel(showClaudeTools ? provider : null, thread.toolOverrides);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <PopoverTrigger
            render={
              <ComposerControl
                size="xs"
                aria-label={
                  label.text
                    ? `${label.text}. Change tools for this thread`
                    : "Change tools for this thread"
                }
              />
            }
            data-thread-tools-trigger=""
          >
            <WrenchIcon aria-hidden="true" />
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipPopup>{label.text || "Tools"}</TooltipPopup>
      </Tooltip>
      {rowPlacement?.menuValue ? createPortal(label.value, rowPlacement.menuValue) : null}
      {open ? (
        <PopoverPopup
          side="top"
          align={rowPlacement?.inMenu ? "end" : "start"}
          width="lg"
          padding="none"
          aria-label="Tools for this thread"
          {...(rowPlacement?.inMenu
            ? { anchor: rowPlacement.anchor, finalFocus: rowPlacement.finalFocus }
            : {})}
          {...composerFloatingLayerProps}
        >
          <ToolsPopoverContent
            environmentId={environmentId}
            thread={thread}
            provider={provider}
            showClaudeTools={showClaudeTools}
            managed={managed}
            measured={measured}
            saved={saved}
            staged={stagedValue}
            onStage={(value) => setStaged({ threadId: thread.id, value })}
            onApplied={() => {
              setStaged(null);
              setOpen(false);
            }}
          />
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}

function ToolsPopoverContent({
  environmentId,
  thread,
  provider,
  showClaudeTools,
  managed,
  measured,
  saved,
  staged,
  onStage,
  onApplied,
}: {
  environmentId: EnvironmentId;
  thread: ComposerToolsThread;
  showClaudeTools: boolean;
  managed: ReturnType<typeof managedToolsForThread>;
  measured: ProviderTurnContextBreakdown | null;
  provider: Pick<
    ClaudeSettings,
    "omittedBuiltinTools" | "claudeAiConnectors" | "onRequestMcpServers"
  >;
  saved: ThreadToolOverrides;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
  onApplied: () => void;
}) {
  // Read only while open, so a closed control costs no permission lookups.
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
  // Mounted only while the popover is open; closing it or switching threads drops the request.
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
  const [skillFilter, setSkillFilter] = useState("");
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
    onApplied();
  };
  return (
    // The popup caps its height at the space beside the anchor; the lists scroll inside that
    // cap so the footer and its Restart agent session button stay in view.
    <div className="flex max-h-[calc(var(--available-height)-2px)] flex-col">
      <header className="shrink-0 border-b px-3 pt-2.5 pb-2">
        <h2 className="font-semibold text-sm">Tools for this thread</h2>
        <p className="text-muted-foreground text-xs">
          Changes apply after the agent session restarts.
        </p>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {showClaudeTools &&
          (rows.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground text-xs">
              No built-in tools are left out for this provider.
            </p>
          ) : (
            <ul className="divide-y" aria-label="Built-in tools">
              {rows.map((row) => (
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
          ))}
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
          />
        )}
        {(["mcpServers", "skills"] as const).map((kind) => {
          const entries = managed.filter((entry) => entry.kind === kind);
          if (entries.length === 0) return null;
          const title = kind === "skills" ? "Skills" : "MCP servers from Settings";
          const query = kind === "skills" ? skillFilter.trim().toLowerCase() : "";
          const visible = entries.filter(({ name }) => name.toLowerCase().includes(query));
          return (
            <section key={kind} aria-label={title}>
              <h3 className="border-y px-3 py-2 text-sm font-medium">{title}</h3>
              {kind === "skills" && entries.length > 10 && (
                <div className="px-3 py-2">
                  <Input
                    size="sm"
                    aria-label="Filter skills"
                    placeholder="Filter skills"
                    value={skillFilter}
                    onChange={(event) => setSkillFilter(event.target.value)}
                  />
                </div>
              )}
              {visible.length === 0 && (
                <p className="px-3 py-2 text-xs text-muted-foreground">No matching skills.</p>
              )}
              <ul className="divide-y">
                {visible.map(({ name, enabled }) => (
                  <li key={name}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-accent/50">
                      <Switch
                        size="sm"
                        checked={
                          typeof staged[kind]?.[name] === "boolean" ? staged[kind][name] : enabled
                        }
                        onCheckedChange={(on) => {
                          const switches: Record<string, boolean> = { ...staged[kind] };
                          if (on === enabled) delete switches[name];
                          else switches[name] = on;
                          onStage({ ...staged, [kind]: switches });
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
                      {typeof staged[kind]?.[name] === "boolean" && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          Set for this thread
                        </span>
                      )}
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <ToolsFooter
        state={footer}
        permitted={permitted}
        failure={failure}
        sending={sending}
        onRestart={() => void restart()}
      />
    </div>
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
}: {
  canList: boolean;
  inventory: AsyncResult.AsyncResult<OrchestrationV2ListThreadMcpServersResult, unknown>;
  onRetry: () => void;
  provider: Pick<ClaudeSettings, "claudeAiConnectors" | "onRequestMcpServers">;
  measured: ProviderTurnContextBreakdown | null;
  saved: ThreadToolOverrides;
  staged: ThreadToolOverrides;
  onStage: (value: ThreadToolOverrides) => void;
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
          {sections.servers.map((row) => (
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
          {sections.connectors.map((row) => (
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
    <footer className="flex shrink-0 items-center gap-3 border-t bg-card px-3 py-2.5">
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
