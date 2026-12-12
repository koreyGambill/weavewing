import { Link } from "@tanstack/react-router";
import type { ContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import {
  AuthProvidersManageScope,
  AuthOrchestrationOperateScope,
  type ProviderCompactionOverride,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderTurnContextBreakdown,
  type ScopedThreadRef,
} from "@weave/contracts";
import {
  claudeInstanceSettings,
  ClaudeSettings,
  CodexSettings,
  resolveIdleCompaction,
  type UnifiedSettings,
} from "@weave/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { formatFullTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { PopoverClose } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

export function ComposerCompaction({
  threadRef,
  usage,
  measured,
  compactDisabledReason,
  providerInstanceId,
  reportingInstanceId,
  settings,
  threadOverride,
  onCompact,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly usage: Pick<
    ContextWindowSnapshot,
    "autoCompactThreshold" | "codexCompactionConfig" | "claudeCompactionConfig"
  >;
  readonly measured: ProviderTurnContextBreakdown | null;
  readonly compactDisabledReason: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly reportingInstanceId: ProviderInstanceId | null;
  readonly settings: UnifiedSettings;
  readonly threadOverride: ProviderCompactionOverride | undefined;
  readonly onCompact: () => void;
}) {
  const claude =
    reportingInstanceId === null
      ? Option.none()
      : claudeInstanceSettings(settings, reportingInstanceId);
  const idleMode =
    reportingInstanceId === null || Option.isNone(claude)
      ? null
      : resolveIdleCompaction(settings, reportingInstanceId);
  const reportsSelectedConnection = reportingInstanceId === providerInstanceId;
  const codexConfig = usage.codexCompactionConfig;
  const claudeConfig = usage.claudeCompactionConfig;
  const startedAt = codexConfig?.threadLoadedAt ?? (codexConfig ?? claudeConfig)?.sessionStartedAt;
  const tokensUntilCompaction =
    measured?.autoCompactThreshold === undefined || measured.autoCompactEnabled === false
      ? null
      : Math.max(0, measured.autoCompactThreshold - measured.totalTokens);
  return (
    <section aria-label="Compaction" className="mt-3 space-y-2 border-t pt-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Compaction</h3>
        <PopoverClose
          render={<Button size="xs" variant="outline" />}
          disabled={compactDisabledReason !== null}
          onClick={onCompact}
        >
          Compact
        </PopoverClose>
      </div>
      {compactDisabledReason !== null ? (
        <p className="text-muted-foreground">{compactDisabledReason}</p>
      ) : null}
      <p className="text-muted-foreground">
        {codexConfig === undefined
          ? formatContextWindowCompactionMessage(usage.autoCompactThreshold, measured)
          : codexConfig.limit === null
            ? "Codex configuration has no custom limit. It hasn’t reported when it will compact."
            : `Codex configuration reported ${codexConfig.limit.toLocaleString("en-US")} tokens. Codex hasn’t reported the actual compaction point.`}
      </p>
      {tokensUntilCompaction === null ? null : (
        <p className="text-muted-foreground">
          Until automatic compaction: about {tokensUntilCompaction.toLocaleString("en-US")} tokens.
        </p>
      )}
      {codexConfig?.limit != null ? (
        <p className="text-muted-foreground">
          {codexConfig.scope === "total"
            ? "The limit counts the full active context."
            : codexConfig.scope === "body_after_prefix"
              ? "The limit counts generated tokens and context growth after the carried prefix."
              : "Codex hasn’t reported what counts toward this limit."}
        </p>
      ) : null}
      {startedAt === undefined ? null : (
        <p className="text-muted-foreground">
          {codexConfig?.threadLoadedAt === undefined
            ? "Reporting session started"
            : "Thread last loaded"}{" "}
          {formatFullTimestamp(startedAt, settings.timestampFormat)}.
        </p>
      )}
      {Option.isNone(claude) ? null : (
        <div className="space-y-1 text-muted-foreground">
          <p>
            {claudeConfig?.launchWindow != null
              ? `This session launched with a ${claudeConfig.launchWindow.toLocaleString("en-US")} token window, including Claude’s compaction reserve.`
              : "The latest report has no Weave launch override for Claude’s compaction window."}
          </p>
          <p>
            {claude.value.idleCompaction === "default" ? "Inherits environment settings. " : ""}
            {idleMode === "off"
              ? "Weave won’t compact this session because it was idle."
              : "Claude can ask whether to compact when you return."}
          </p>
        </div>
      )}
      {providerInstanceId === null ? null : (
        <CompactionControls
          key={`${threadRef.environmentId}:${providerInstanceId}`}
          threadRef={threadRef}
          instanceId={providerInstanceId}
          settings={settings}
          threadOverride={threadOverride}
          codexReport={reportsSelectedConnection ? codexConfig : undefined}
          claudeReport={reportsSelectedConnection ? claudeConfig : undefined}
          reportsSelectedConnection={reportsSelectedConnection}
        />
      )}
      {providerInstanceId !== null ? (
        <Button
          size="xs"
          variant="ghost"
          render={
            <Link
              to="/settings/providers"
              search={{
                environmentId: threadRef.environmentId,
                instanceId: providerInstanceId,
              }}
            />
          }
        >
          Provider settings
        </Button>
      ) : null}
    </section>
  );
}

const CODEX_SCOPE_LABELS = {
  total: "Full active context",
  body_after_prefix: "Growth after the carried prefix",
};

const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

function CompactionControls({
  threadRef,
  instanceId,
  settings,
  threadOverride,
  codexReport,
  claudeReport,
  reportsSelectedConnection,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly instanceId: ProviderInstanceId;
  readonly settings: UnifiedSettings;
  readonly threadOverride: ProviderCompactionOverride | undefined;
  readonly codexReport: ContextWindowSnapshot["codexCompactionConfig"];
  readonly claudeReport: ContextWindowSnapshot["claudeCompactionConfig"];
  readonly reportsSelectedConnection: boolean;
}) {
  const { environmentId, threadId } = threadRef;
  const canWriteConnection = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canWriteThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const persistConnection = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const persistThread = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const [target, setTarget] = useState<"thread" | "connection">("thread");
  const [draft, setDraft] = useState<string | null>(null);
  const [scopeDraft, setScopeDraft] = useState<"total" | "body_after_prefix" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const instance = settings.providerInstances[instanceId];
  const driver = instance?.driver ?? instanceId;
  if (driver !== "claudeAgent" && driver !== "codex") return null;
  const currentConfig =
    typeof instance?.config === "object" && instance.config !== null ? instance.config : {};
  const claude = driver === "claudeAgent" ? decodeClaudeSettings(currentConfig) : Option.none();
  const codex = driver === "codex" ? decodeCodexSettings(currentConfig) : Option.none();
  if (Option.isNone(claude) && Option.isNone(codex)) return null;
  const codexConnection = Option.getOrUndefined(codex)?.autoCompaction;
  const claudeConnection = Option.getOrUndefined(claude)?.autoCompactWindow;
  const codexThread = threadOverride?.driver === "codex" ? threadOverride : undefined;
  const claudeThread = threadOverride?.driver === "claudeAgent" ? threadOverride.window : undefined;
  if (
    driver === "codex" &&
    codexReport === undefined &&
    codexConnection === undefined &&
    codexThread === undefined
  )
    return null;
  const supportsThread =
    codexReport?.threadOverride !== undefined ||
    claudeReport?.threadOverride !== undefined ||
    threadOverride !== undefined;
  const isThread = supportsThread && target === "thread";
  const canWrite = isThread ? canWriteThread : canWriteConnection;
  const codexSetting = isThread ? codexThread : codexConnection;
  const saved = isThread
    ? String(claudeThread ?? codexThread?.limit ?? "")
    : (claudeConnection ?? String(codexConnection?.limit ?? ""));
  const scope =
    scopeDraft ?? codexSetting?.scope ?? codexConnection?.scope ?? codexReport?.scope ?? "total";
  const value = draft ?? saved;
  const limit = Number(value);
  const valid =
    /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(limit) &&
    (driver === "codex" ? limit > 0 : limit >= 100_000 && limit <= 1_000_000);

  const pendingThread =
    driver === "codex"
      ? codexThread?.limit !== codexReport?.threadOverride?.limit ||
        codexThread?.scope !== codexReport?.threadOverride?.scope
      : claudeThread !== (claudeReport?.threadOverride ?? undefined);
  const pendingConnection =
    driver === "codex"
      ? codexConnection?.limit !== codexReport?.launchOverride?.limit ||
        codexConnection?.scope !== codexReport?.launchOverride?.scope
      : claudeThread === undefined &&
        (Number(claudeConnection) || null) !== (claudeReport?.launchWindow ?? null);
  const unconfirmedCodexConnection =
    !pendingConnection &&
    codexConnection !== undefined &&
    codexReport !== undefined &&
    codexReport.threadOverride == null &&
    (codexConnection.limit !== codexReport.limit || codexConnection.scope !== codexReport.scope);
  const save = async (reset: boolean) => {
    const authScope = isThread ? AuthOrchestrationOperateScope : AuthProvidersManageScope;
    if (saving || !readEnvironmentScope(environmentId, authScope) || (!reset && !valid)) return;
    setSaving(true);
    setError(false);
    try {
      const next: ProviderCompactionOverride | null = reset
        ? null
        : driver === "codex"
          ? { driver: "codex", limit, scope }
          : { driver: "claudeAgent", window: limit };
      const result = isThread
        ? await persistThread({
            environmentId,
            input: {
              threadId,
              compactionOverride: {
                instanceId,
                value: next,
              },
            },
          })
        : await persistConnection({
            operation: "setCompaction",
            instanceId,
            driver: ProviderDriverKind.make(driver),
            value: next,
          });
      if (result._tag === "Failure") {
        setError(true);
        return;
      }
      setDraft(null);
      setScopeDraft(null);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2">
      {!reportsSelectedConnection ? (
        <p className="text-muted-foreground">
          Editing {instance?.displayName ?? instanceId}. The latest usage comes from another
          connection.
        </p>
      ) : null}
      {pendingThread ? (
        <p className="text-muted-foreground">
          The saved thread setting is waiting for a safe reload.
        </p>
      ) : null}
      {pendingConnection ? (
        <p className="text-muted-foreground">
          The saved connection setting is waiting for a new session.
        </p>
      ) : null}
      {unconfirmedCodexConnection ? (
        <p className="text-muted-foreground">Codex hasn’t confirmed the saved connection limit.</p>
      ) : null}
      {supportsThread ? (
        <Select
          value={target}
          disabled={saving}
          onValueChange={(next) => {
            if (next !== "thread" && next !== "connection") return;
            setTarget(next);
            setDraft(null);
            setScopeDraft(null);
            setError(false);
          }}
        >
          <SelectTrigger aria-label="Apply compaction setting to" size="compact">
            <SelectValue>{isThread ? "This thread" : "All threads on this connection"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="thread">This thread</SelectItem>
            <SelectItem value="connection">All threads on this connection</SelectItem>
          </SelectPopup>
        </Select>
      ) : null}
      <label className="block">
        <span>
          {driver === "claudeAgent" ? "Compaction window (tokens)" : "Compaction limit (tokens)"}
        </span>
        <Input
          size="compact"
          inputMode="numeric"
          value={value}
          disabled={!canWrite || saving}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      {driver === "codex" ? (
        <Select
          value={scope}
          disabled={!canWrite || saving}
          onValueChange={(next) => {
            if (next === "total" || next === "body_after_prefix") setScopeDraft(next);
          }}
        >
          <SelectTrigger aria-label="Count toward the limit" size="compact">
            <SelectValue>{CODEX_SCOPE_LABELS[scope]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="total">{CODEX_SCOPE_LABELS.total}</SelectItem>
            <SelectItem value="body_after_prefix">
              {CODEX_SCOPE_LABELS.body_after_prefix}
            </SelectItem>
          </SelectPopup>
        </Select>
      ) : null}
      <p className="text-muted-foreground">
        {isThread
          ? "This thread remembers its override for this connection. It applies when the provider can reload the thread safely."
          : "This changes the default for new and existing threads on this connection when their session next starts. Saved thread overrides take precedence."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={
            !canWrite ||
            saving ||
            !valid ||
            (value === saved && (driver === "claudeAgent" || scope === codexSetting?.scope))
          }
          onClick={() => void save(false)}
        >
          {isThread ? "Apply to this thread" : "Apply to all threads on this connection"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!canWrite || saving || saved === ""}
          onClick={() => void save(true)}
        >
          {isThread ? "Reset thread override" : "Reset connection override"}
        </Button>
      </div>
      {!canWrite ? (
        <p className="text-muted-foreground">
          {isThread
            ? "Thread operation permission is required."
            : "Provider management permission is required."}
        </p>
      ) : null}
      {error ? (
        <p role="alert">
          Couldn’t save the compaction setting. Check the provider connection and server version.
        </p>
      ) : null}
    </div>
  );
}
