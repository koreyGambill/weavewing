import { Link } from "@tanstack/react-router";
import type { ContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import {
  AuthSettingsWriteScope,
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
  settings,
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
  readonly settings: UnifiedSettings;
  readonly onCompact: () => void;
}) {
  const claude =
    providerInstanceId === null
      ? Option.none()
      : claudeInstanceSettings(settings, providerInstanceId);
  const idleMode =
    providerInstanceId === null || Option.isNone(claude)
      ? null
      : resolveIdleCompaction(settings, providerInstanceId);
  const codexConfig = usage.codexCompactionConfig;
  const claudeConfig = usage.claudeCompactionConfig;
  const sessionStartedAt = (codexConfig ?? claudeConfig)?.sessionStartedAt;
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
      {sessionStartedAt === undefined ? null : (
        <p className="text-muted-foreground">
          Reporting session started{" "}
          {formatFullTimestamp(sessionStartedAt, settings.timestampFormat)}.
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
        <ConnectionCompactionControls
          key={`${threadRef.environmentId}:${providerInstanceId}`}
          environmentId={threadRef.environmentId}
          instanceId={providerInstanceId}
          settings={settings}
          codexReport={codexConfig}
          claudeReport={claudeConfig}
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

function ConnectionCompactionControls({
  environmentId,
  instanceId,
  settings,
  codexReport,
  claudeReport,
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly instanceId: ProviderInstanceId;
  readonly settings: UnifiedSettings;
  readonly codexReport: ContextWindowSnapshot["codexCompactionConfig"];
  readonly claudeReport: ContextWindowSnapshot["claudeCompactionConfig"];
}) {
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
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
  const codexSetting = Option.getOrUndefined(codex)?.autoCompaction;
  if (driver === "codex" && codexReport === undefined && codexSetting === undefined) return null;
  const saved =
    Option.getOrUndefined(claude)?.autoCompactWindow ?? String(codexSetting?.limit ?? "");
  const scope = scopeDraft ?? codexSetting?.scope ?? codexReport?.scope ?? "total";
  const value = draft ?? saved;
  const limit = Number(value);
  const valid =
    /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(limit) &&
    (driver === "codex" ? limit > 0 : limit >= 100_000 && limit <= 1_000_000);
  const pending =
    driver === "codex"
      ? codexSetting?.limit !== codexReport?.launchOverride?.limit ||
        codexSetting?.scope !== codexReport?.launchOverride?.scope ||
        (codexSetting !== undefined &&
          (codexSetting.limit !== codexReport?.limit || codexSetting.scope !== codexReport?.scope))
      : (Number(saved) || null) !== (claudeReport?.launchWindow ?? null);
  const save = async (reset: boolean) => {
    if (saving || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    if (!reset && !valid) return;
    const config = { ...currentConfig };
    if (driver === "claudeAgent") {
      Object.assign(config, { autoCompactWindow: reset ? "" : value });
    } else if (reset) {
      Reflect.deleteProperty(config, "autoCompaction");
    } else {
      Object.assign(config, { autoCompaction: { limit, scope } });
    }
    setSaving(true);
    setError(false);
    try {
      const result = await persist({
        operation: "upsert",
        instanceId,
        instance: { ...instance, driver: ProviderDriverKind.make(driver), config },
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
      {pending ? (
        <p className="text-muted-foreground">
          This session hasn’t reported the saved connection setting yet.
        </p>
      ) : null}
      <label className="block">
        <span>
          {driver === "claudeAgent" ? "Connection window (tokens)" : "Connection limit (tokens)"}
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
          onValueChange={(value) => {
            if (value === "total" || value === "body_after_prefix") setScopeDraft(value);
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
        Applies to threads using this connection when their provider session next starts.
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
          Apply to all threads on this connection
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!canWrite || saving || saved === ""}
          onClick={() => void save(true)}
        >
          Reset connection override
        </Button>
      </div>
      {!canWrite ? (
        <p className="text-muted-foreground">Settings write permission is required.</p>
      ) : null}
      {error ? <p role="alert">Couldn’t save the connection setting.</p> : null}
    </div>
  );
}
