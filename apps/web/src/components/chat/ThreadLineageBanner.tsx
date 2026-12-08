import type { OrchestrationV2DelegateRole, ProviderDriverKind, ThreadId } from "@weave/contracts";
import { ArrowLeftIcon, BotIcon, GitBranchIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { ThreadGlyph } from "../ThreadGlyph";
import { Button } from "../ui/button";
import { DelegateRoleChip } from "./DelegateRoleChip";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export interface ThreadLineageBannerProps {
  readonly kind: "subagent" | "fork";
  readonly threadId: ThreadId;
  readonly glyphSeed?: number | undefined;
  readonly working?: boolean | undefined;
  readonly delegateRole?: OrchestrationV2DelegateRole | undefined;
  readonly provider?: {
    readonly driverKind: ProviderDriverKind;
    readonly displayName: string;
    readonly accentColor?: string | undefined;
    readonly acpRegistryAgentId?: string | undefined;
    readonly acpRegistryIconUrl?: string | undefined;
  } | null;
  readonly parentTitle: string;
  readonly parentEnvironmentLabel?: string | undefined;
  readonly onOpenParent?: (() => void) | undefined;
  readonly onBringBack?: (() => void) | undefined;
}

export function ThreadLineageBanner({
  kind,
  threadId,
  glyphSeed,
  working = false,
  delegateRole,
  provider,
  parentTitle,
  parentEnvironmentLabel,
  onOpenParent,
  onBringBack,
}: ThreadLineageBannerProps) {
  const isSubagent = kind === "subagent";
  return (
    <div
      role="status"
      data-thread-lineage-banner={kind}
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-2 border-t-2 border-b px-3 py-1.5 text-xs text-foreground",
        isSubagent
          ? "border-t-warning border-b-warning/40 bg-warning/15"
          : "border-t-info border-b-info/40 bg-info/15",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-3xs font-bold tracking-wider uppercase",
            isSubagent ? "bg-warning text-warning-foreground" : "bg-info text-info-foreground",
          )}
        >
          {isSubagent ? (
            provider ? (
              <ProviderInstanceIcon
                driverKind={provider.driverKind}
                displayName={provider.displayName}
                accentColor={provider.accentColor}
                acpRegistryAgentId={provider.acpRegistryAgentId}
                acpRegistryIconUrl={provider.acpRegistryIconUrl}
                size="compact"
                iconClassName="size-3 shrink-0"
                className="z-auto"
              />
            ) : (
              <BotIcon aria-hidden="true" className="size-3 shrink-0" />
            )
          ) : (
            <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
          )}
          {isSubagent ? "Subagent" : "Fork"}
        </span>
        <ThreadGlyph
          threadId={threadId}
          seed={glyphSeed}
          working={working}
          className="size-4 shrink-0"
        />
        {isSubagent ? <DelegateRoleChip role={delegateRole} /> : null}
        <div className="flex min-w-0 items-center gap-1 whitespace-nowrap">
          <span className="shrink-0 text-foreground/80">
            {isSubagent ? "Viewing subagent of" : "Viewing fork of"}
          </span>
          {parentEnvironmentLabel ? (
            <span className="shrink-0 text-foreground/75">{parentEnvironmentLabel} ·</span>
          ) : null}
          {onOpenParent ? (
            <button
              type="button"
              onClick={onOpenParent}
              className="min-w-0 truncate font-semibold underline decoration-current/60 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
            >
              {parentTitle}
            </button>
          ) : (
            <span className="min-w-0 truncate font-semibold">{parentTitle}</span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {!isSubagent && onBringBack ? (
          <Button size="xs" variant="outline" onClick={onBringBack}>
            Bring back
          </Button>
        ) : null}
        {onOpenParent ? (
          <Button size="xs" variant="outline" onClick={onOpenParent}>
            <ArrowLeftIcon aria-hidden="true" className="size-3" />
            {isSubagent ? "Back to parent" : "Open parent"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
