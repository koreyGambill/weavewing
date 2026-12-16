import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  connectorsDescription,
  connectorsOn,
  connectorsPartial,
  connectorsResetPending,
  type ConnectorsGroup,
  EMPTY_TOOL_OVERRIDES,
  formatTokenEstimate,
  isRowOn,
  mcpServerSections,
  type McpServerRow,
  onRequestDefaults,
  sameToolOverrides,
  threadTurnRunning,
  toolRows,
  toolsChangedSummary,
  toolsFooterState,
  toolsLabel,
  withConnectorsMaster,
  withMcpServerSwitched,
  withRowSwitched,
} from "@weave/client-runtime/thread-tools";
import {
  CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS,
  type ClaudeSettings,
  type EnvironmentId,
  type ProviderInstanceId,
  type ThreadId,
  type ThreadToolOverrides,
  threadToolOverridesNotice,
} from "@weave/contracts";
import { useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

/** The thread fields the control reads, all on the thread shell. */
export interface ThreadToolsThread {
  readonly id: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly toolOverrides?: ThreadToolOverrides | undefined;
  readonly runtime: { readonly status: string } | null;
  readonly pendingBackgroundTasks: ReadonlyArray<unknown>;
}

type ToolsProvider = Pick<
  ClaudeSettings,
  "omittedBuiltinTools" | "claudeAiConnectors" | "onRequestMcpServers"
>;

/** The tabs of the composer's Context quick look. */
export type ContextQuickLookTab = "usage" | "tools";

/** The Context quick look the wrench opens on its Tools tab, beside the context usage. */
export interface ContextQuickLook {
  readonly tab: ContextQuickLookTab | null;
  readonly onTab: (tab: ContextQuickLookTab | null) => void;
  readonly usage: ReactNode;
}

/**
 * The Context quick look's open tab, held by a composer that outlives the thread it shows. It
 * closes once `owner`, such as the thread, changes or turns null because the thread has no tools,
 * so the sheet never opens again on its own when they come back.
 */
export function useContextQuickLookTab(owner: string | null) {
  const [look, setLook] = useState<{
    readonly owner: string;
    readonly tab: ContextQuickLookTab;
  } | null>(null);
  if (look !== null && look.owner !== owner) setLook(null);
  const tab = look?.owner === owner ? look.tab : null;
  const setTab = (next: ContextQuickLookTab | null) =>
    setLook(next === null || owner === null ? null : { owner, tab: next });
  return [tab, setTab] as const;
}

type ApplyState =
  | { readonly token: object; readonly status: "sending" }
  | { readonly token: object; readonly status: "failed"; readonly message: string }
  | { readonly token: object; readonly status: "applied"; readonly notice: string };

/**
 * A composer control for the thread's tools. Switches stage here, keyed to the environment,
 * thread and provider instance, and reach the server only through Reload session. With `look`,
 * its sheet is the Context quick look, whose tabs switch between usage and tools.
 */
export function ThreadToolsControl(props: {
  readonly size: "regular" | "large";
  readonly environmentId: EnvironmentId;
  readonly thread: ThreadToolsThread;
  readonly provider: ToolsProvider;
  /** False when this connection cannot control the thread. */
  readonly canOperate: boolean;
  readonly look?: ContextQuickLook;
}) {
  const { environmentId, thread, provider } = props;
  const scope = `${scopedThreadKey(environmentId, thread.id)}\u0000${thread.providerInstanceId}`;
  const [ownOpen, setOwnOpen] = useState(false);
  const look = props.look;
  const tab = look === undefined ? (ownOpen ? "tools" : null) : look.tab;
  const setTab = (next: ContextQuickLookTab | null) =>
    look === undefined ? setOwnOpen(next !== null) : look.onTab(next);
  // Staged switches outlive a closed sheet, so stopping a turn does not lose them.
  const [stage, setStage] = useState<{
    readonly scope: string;
    readonly value: ThreadToolOverrides;
  } | null>(null);
  const [apply, setApply] = useState<ApplyState | null>(null);
  // Switching the group off drops connectors chosen one by one; say so before reloading.
  const [droppedUnsaved, setDroppedUnsaved] = useState(false);
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setStage(null);
    setApply(null);
    setDroppedUnsaved(false);
  }
  // State lags a fast second tap, so the request in flight is also held here.
  const inFlight = useRef<{ readonly scope: string; readonly token: object } | null>(null);
  const setToolOverrides = useAtomCommand(orchestrationEnvironment.setThreadToolOverrides, {
    reportFailure: false,
  });

  const saved = thread.toolOverrides ?? EMPTY_TOOL_OVERRIDES;
  const staged = stage?.scope === scope ? stage.value : saved;
  const pending = !sameToolOverrides(saved, staged);
  const label = toolsLabel(provider, thread.toolOverrides);
  const sending = apply?.status === "sending";

  const onStage = (value: ThreadToolOverrides) => {
    if (sending) return;
    setStage({ scope, value });
    setApply(null);
  };

  const reload = async () => {
    if (inFlight.current?.scope === scope) return;
    const token = {};
    const requestScope = scope;
    const value = staged;
    inFlight.current = { scope, token };
    setApply({ token, status: "sending" });
    const result = await setToolOverrides({
      environmentId,
      input: { threadId: thread.id, toolOverrides: value },
    });
    if (inFlight.current?.token === token) inFlight.current = null;
    // A reset for another thread or provider drops this answer.
    const own = (current: ApplyState | null) => current?.token === token;
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) {
        setApply((current) => (own(current) ? null : current));
        return;
      }
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : "Could not reload the session.";
      setApply((current) => (own(current) ? { token, status: "failed", message } : current));
      return;
    }
    setStage((current) =>
      current?.scope === requestScope && current.value === value ? null : current,
    );
    setApply((current) =>
      own(current)
        ? { token, status: "applied", notice: threadToolOverridesNotice(value) }
        : current,
    );
  };

  return (
    <>
      <ComposerInlineControl
        size={props.size}
        icon="wrench.and.screwdriver"
        iconOnly
        showChevron={false}
        emphasized={pending}
        label={label.text}
        accessibilityLabel={`${label.text}${pending ? ", changes not applied" : ""}`}
        accessibilityHint="Change tools for this thread"
        onPress={() => setTab("tools")}
      />
      {tab === null ? null : (
        <Sheet
          title={look === undefined ? "Tools for this thread" : "Context"}
          onClose={() => setTab(null)}
        >
          <ThreadToolsSheetContent
            key={scope}
            tabs={look === undefined ? null : <ContextTabs selected={tab} onSelect={setTab} />}
            usage={look !== undefined && tab === "usage" ? look.usage : null}
            environmentId={environmentId}
            thread={thread}
            provider={provider}
            saved={saved}
            staged={staged}
            apply={apply}
            droppedUnsaved={droppedUnsaved}
            onDroppedUnsaved={setDroppedUnsaved}
            canOperate={props.canOperate}
            onStage={onStage}
            onReload={() => void reload()}
          />
        </Sheet>
      )}
    </>
  );
}

function ContextTabs(props: {
  readonly selected: ContextQuickLookTab;
  readonly onSelect: (tab: ContextQuickLookTab) => void;
}) {
  return (
    <SegmentedControl
      role="tab"
      size="compact"
      selected={props.selected}
      onSelect={props.onSelect}
      options={[
        { value: "usage", label: "Usage" },
        { value: "tools", label: "Tools" },
      ]}
    />
  );
}

/**
 * The tools sheet's body. With `usage`, the Context quick look's Usage tab shows in its place, in
 * the same scroll view under the same tabs, so switching tabs remounts neither.
 */
function ThreadToolsSheetContent(props: {
  /** Tabs to show above the tools, such as the Context quick look's. */
  readonly tabs: ReactNode;
  readonly usage: ReactNode;
  readonly environmentId: EnvironmentId;
  readonly thread: ThreadToolsThread;
  readonly provider: ToolsProvider;
  readonly saved: ThreadToolOverrides;
  readonly staged: ThreadToolOverrides;
  readonly apply: ApplyState | null;
  /** The connectors group was switched off over connectors chosen one by one. */
  readonly droppedUnsaved: boolean;
  readonly onDroppedUnsaved: (dropped: boolean) => void;
  readonly canOperate: boolean;
  readonly onStage: (value: ThreadToolOverrides) => void;
  readonly onReload: () => void;
}) {
  const { environmentId, thread, provider, saved, staged, apply } = props;
  // Read only while open, so a closed control costs no permission lookups or inventory reads.
  const permitted = useAtomValue(
    orchestrationEnvironment.setThreadToolOverrides.permissionAtom(environmentId),
  );
  const canList = useAtomValue(
    orchestrationEnvironment.threadMcpServers.permissionAtom(environmentId),
  );
  const inventory = useEnvironmentQuery(
    canList
      ? orchestrationEnvironment.threadMcpServers({ environmentId, input: { threadId: thread.id } })
      : null,
  );
  const sending = apply?.status === "sending";
  const servers = inventory.data?.servers ?? [];
  const rows = toolRows(provider);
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
  const footer = toolsFooterState({
    provider,
    rows,
    saved,
    staged,
    ordinaryServerNames: servers.filter((server) => !server.connector).map((server) => server.name),
    turnRunning: threadTurnRunning(thread.runtime?.status),
    backgroundWork: thread.pendingBackgroundTasks.length > 0,
  });
  const blocked = footer.kind === "running" || footer.kind === "background";
  const reset = props.droppedUnsaved || connectorsResetPending(group, saved, staged);
  const groupOn = connectorsOn(provider, staged);
  const connectorResetBlocked =
    groupOn &&
    staged.omittedMcpServers.length > 0 &&
    (!canList || inventory.data === null || inventory.isPending || inventory.error !== null);
  const switchServer = (row: McpServerRow) => (on: boolean) =>
    props.onStage(withMcpServerSwitched(staged, row.name, on, group));

  const footerView = (
    <View className="gap-3">
      <View className="gap-1" accessibilityLiveRegion="polite">
        {footer.kind === "running" ? (
          <AppText className="text-sm text-foreground">
            A turn is running. Stop it or wait for it to finish, then reload. Your switches are
            kept.
          </AppText>
        ) : footer.kind === "background" ? (
          <AppText className="text-sm text-foreground">
            This session is running background agents or commands that a reload would end. Wait for
            them, or press Stop.
          </AppText>
        ) : footer.kind === "unchanged" ? (
          apply?.status === "applied" ? null : (
            <>
              <AppText className="text-sm text-foreground">Nothing changed</AppText>
              <AppText className="text-xs text-foreground-muted">
                Reload anyway to pick up changed settings, skills or MCP servers.
              </AppText>
            </>
          )
        ) : (
          <>
            <AppText className="text-sm text-foreground">{toolsChangedSummary(footer)}</AppText>
            <AppText className="text-xs text-foreground-muted">
              The session restarts before the next message and keeps the conversation. That message
              can raise the uncached input.
            </AppText>
          </>
        )}
        {permitted ? null : (
          <AppText className="text-xs text-foreground-muted">
            Your access can't change this thread's tools.
          </AppText>
        )}
      </View>
      {apply?.status === "failed" ? (
        <Notice tone="danger" icon="exclamationmark.triangle" message={apply.message} />
      ) : apply?.status === "applied" ? (
        <Notice icon="checkmark.circle" message={apply.notice} />
      ) : null}
      <Button
        label={apply?.status === "failed" ? "Try reload again" : "Reload session"}
        tone={footer.kind === "changed" ? "primary" : "secondary"}
        fullWidth
        loading={sending}
        disabled={blocked || sending || !permitted || !props.canOperate}
        onPress={props.onReload}
      />
    </View>
  );
  const usageShown = props.usage !== null && props.usage !== undefined;
  return (
    <FitSheet
      header={null}
      contentContainerClassName={usageShown ? "gap-4 px-5 pt-2" : "gap-5 px-5 pt-2"}
      footer={usageShown ? undefined : footerView}
    >
      {props.tabs}
      {usageShown ? (
        props.usage
      ) : (
        <>
          <AppText className="text-sm text-foreground-muted">
            Switch a left-out tool on, or a server off, for this thread only. Token figures are
            estimates of the context each adds.
          </AppText>
          <ListSection title="Built-in tools">
            {rows.length === 0 ? (
              <AppText className="px-4 py-3 text-sm text-foreground-muted">
                No built-in tools are left out for this provider.
              </AppText>
            ) : (
              rows.map((row) => (
                <ListToggleRow
                  key={row.key}
                  label={row.label}
                  description={`${row.description} · ~${formatTokenEstimate(row.estimatedTokens)} tokens`}
                  value={isRowOn(row, staged)}
                  disabled={sending}
                  onValueChange={(on) => props.onStage(withRowSwitched(staged, row.key, on))}
                />
              ))
            )}
          </ListSection>
          <ListSection
            title="MCP servers"
            footer="Off keeps a server's tools out of the model's context; the server may still connect."
          >
            {!canList ? (
              <AppText className="px-4 py-3 text-sm text-foreground-muted">
                Your access can't list this thread's MCP servers.
              </AppText>
            ) : inventory.error !== null ? (
              <View className="flex-row items-center gap-3 px-4 py-3">
                <AppText className="min-w-0 flex-1 text-sm text-danger-foreground">
                  Could not list this thread's MCP servers.
                </AppText>
                <Button label="Retry" size="compact" onPress={inventory.refresh} />
              </View>
            ) : inventory.data === null ? (
              <AppText className="px-4 py-3 text-sm text-foreground-muted">
                Loading MCP servers…
              </AppText>
            ) : sections.servers.length === 0 ? (
              <AppText className="px-4 py-3 text-sm text-foreground-muted">
                No MCP servers to switch for this thread.
              </AppText>
            ) : null}
            {sections.servers.map((row) => (
              <ListToggleRow
                key={row.name}
                label={row.name}
                description={serverRowDescription(row)}
                value={row.on}
                disabled={sending}
                onValueChange={switchServer(row)}
              />
            ))}
          </ListSection>
          <ListSection title="claude.ai connectors">
            <ListToggleRow
              label="claude.ai connectors"
              description={
                connectorResetBlocked
                  ? "Switching off requires the MCP server list to reset individual connector choices."
                  : `${connectorsDescription(group, staged, reset)} · ~${formatTokenEstimate(CLAUDE_AI_CONNECTORS_ESTIMATED_TOKENS)} tokens`
              }
              value={groupOn}
              disabled={sending || connectorResetBlocked}
              onValueChange={(on) => {
                props.onDroppedUnsaved(!on && connectorsPartial(group, staged));
                props.onStage(withConnectorsMaster(staged, on, group));
              }}
            />
            {sections.connectors.map((row) => (
              <ListToggleRow
                key={row.name}
                label={row.name}
                description={serverRowDescription(row)}
                value={row.on}
                disabled={sending}
                onValueChange={switchServer(row)}
              />
            ))}
          </ListSection>
        </>
      )}
    </FitSheet>
  );
}

// A server on request is left out like an off one, but the agent may ask for it.
function serverRowDescription(row: McpServerRow): string | undefined {
  if (row.onRequest) return "On request: left out until the agent asks for it";
  return row.active ? undefined : "Not loaded in this session";
}
