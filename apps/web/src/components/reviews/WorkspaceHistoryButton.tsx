import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { resolveEnvironmentMachineKind, type ScopedThreadRef } from "@weave/contracts";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { BotIcon, Clock3Icon, GitBranchIcon } from "lucide-react";
import { resolveThreadActivityTimestamp } from "@weave/client-runtime/state/thread-sort";
import {
  useDelegatedUnderParent,
  useProject,
  useQuietThreadShell,
  useQuietThreadShells,
} from "../../state/entities";
import { ThreadGlyph } from "../ThreadGlyph";
import { useThreadActivity } from "../../state/threadStandings";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { useWorkspaceNavigation, type WorkspaceVisit } from "./workspaceNavigation";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { orderThreadsByRecentActivity, type RecentThreadsView } from "./recentThreads.logic";

export function useWorkspaceVisit(threadRef: ScopedThreadRef | null, title: string) {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- records route visits from every entry point in recent thread history
  useEffect(() => {
    if (environmentId && threadId)
      useWorkspaceNavigation.getState().visit({ ref: { environmentId, threadId }, title });
  }, [environmentId, threadId, title]);
}

export function WorkspaceHistoryButton({
  overflowAnchor,
  onCloseOverflow,
}: {
  overflowAnchor: HTMLElement | null;
  onCloseOverflow: () => void;
}) {
  const navigate = useNavigate();
  const [historyOpen, setHistoryOpen] = useState(false);
  const view = useWorkspaceNavigation((state) => state.view);
  const changeOpen = (open: boolean) => {
    setHistoryOpen(open);
    if (!open) onCloseOverflow();
  };
  const openThread = (visit: WorkspaceVisit) => {
    changeOpen(false);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(visit.ref) });
  };
  return (
    <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
      <Popover open={historyOpen || overflowAnchor !== null} onOpenChange={changeOpen}>
        <PopoverTrigger
          render={
            <Button size="icon-sm" variant="ghost-muted" aria-label="Recent Threads">
              <Clock3Icon className="size-4" />
            </Button>
          }
        />
        <PopoverPopup
          anchor={overflowAnchor ?? undefined}
          initialFocus={overflowAnchor ? true : undefined}
          finalFocus={overflowAnchor ? () => overflowAnchor : undefined}
          aria-label="Recent Threads"
          side="bottom"
          align="start"
          className="w-[min(36rem,calc(100vw-1rem))]"
        >
          <h2 className="mb-1 border-b border-border px-2 py-2 text-center text-xs font-medium">
            Recent Threads
          </h2>
          <div className="flex justify-center px-2 pb-1">
            <ToggleGroup
              aria-label="Order recent threads"
              variant="segmented"
              value={[view]}
              onValueChange={(next) => {
                const selected = next[0];
                if (selected === "visited" || selected === "activity") {
                  useWorkspaceNavigation.getState().setView(selected);
                }
              }}
            >
              <ToggleGroupItem value="visited">Last visited</ToggleGroupItem>
              <ToggleGroupItem value="activity">Recent activity</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {view === "activity" ? (
            <RecentActivityList onSelect={openThread} />
          ) : (
            <RecentVisitList onSelect={openThread} />
          )}
        </PopoverPopup>
      </Popover>
    </div>
  );
}

function RecentVisitList({ onSelect }: { readonly onSelect: (visit: WorkspaceVisit) => void }) {
  const recent = useWorkspaceNavigation((state) => state.recent);
  return <HistoryThreadList visits={recent} view="visited" onSelect={onSelect} />;
}

function RecentActivityList({ onSelect }: { readonly onSelect: (visit: WorkspaceVisit) => void }) {
  const visits = orderThreadsByRecentActivity(useQuietThreadShells(), useDelegatedUnderParent());
  return <HistoryThreadList visits={visits} view="activity" onSelect={onSelect} />;
}

function HistoryThreadList({
  visits,
  view,
  onSelect,
}: {
  readonly visits: ReadonlyArray<WorkspaceVisit>;
  readonly view: RecentThreadsView;
  readonly onSelect: (visit: WorkspaceVisit) => void;
}) {
  return (
    <div className="max-h-80 overflow-y-auto">
      {visits.length === 0 && (
        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
          {view === "activity" ? "No recent activity" : "No recent threads"}
        </p>
      )}
      {visits.map((visit) => (
        <HistoryThreadRow
          key={`${visit.ref.environmentId}:${visit.ref.threadId}`}
          visit={visit}
          view={view}
          onSelect={() => onSelect(visit)}
        />
      ))}
    </div>
  );
}

function HistoryThreadRow({
  visit,
  view,
  onSelect,
}: {
  readonly visit: WorkspaceVisit;
  readonly view: RecentThreadsView;
  readonly onSelect: () => void;
}) {
  const thread = useQuietThreadShell(visit.ref);
  const project = useProject(
    thread ? scopeProjectRef(visit.ref.environmentId, thread.projectId) : null,
  );
  const environment = useEnvironment(visit.ref.environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(visit.ref.environmentId));
  const entries = deriveProviderInstanceEntries(providers ?? []);
  const configured = environment?.serverConfig
    ? applyProviderInstanceSettings(entries, environment.serverConfig.settings, null)
    : entries;
  const instanceId = thread?.runtime?.providerInstanceId ?? thread?.modelSelection.instanceId;
  const provider = configured.find((entry) => entry.instanceId === instanceId);
  const title = thread?.title ?? visit.title;
  const working = useThreadActivity(thread) === "working";
  const machine = environment?.label ?? "Unavailable computer";
  const providerLabel =
    provider?.displayName ?? thread?.runtime?.providerName ?? instanceId ?? "AI";
  const details = [
    title,
    project?.title,
    thread?.branch,
    machine,
    providerLabel,
    thread?.modelSelection.model,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            className="flex h-8 w-full items-center gap-2 rounded px-2 text-left text-xs hover:bg-muted"
            aria-label={title}
            onClick={onSelect}
          />
        }
      >
        <ThreadGlyph
          threadId={visit.ref.threadId}
          seed={thread?.glyphSeed}
          working={working}
          className="size-4"
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {project && (
          <span className="hidden max-w-24 shrink truncate text-2xs text-muted-foreground sm:inline">
            {project.title}
          </span>
        )}
        {thread?.branch && (
          <span className="hidden min-w-0 max-w-24 shrink items-center gap-1 text-2xs text-muted-foreground sm:inline-flex">
            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{thread.branch}</span>
          </span>
        )}
        {thread && (
          <HistoryTime
            timestamp={
              view === "activity"
                ? (resolveThreadActivityTimestamp(thread) ?? thread.updatedAt)
                : (thread.latestUserMessageAt ?? thread.updatedAt)
            }
          />
        )}
        <span className="flex shrink-0 items-center text-muted-foreground">
          <EnvironmentMachineIcon
            role="img"
            aria-label={machine}
            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
            className="size-3.5"
          />
        </span>
        <span className="flex shrink-0 items-center" aria-label={providerLabel}>
          {provider ? (
            <ProviderInstanceIcon
              driverKind={provider.driverKind}
              displayName={provider.displayName}
              accentColor={provider.accentColor}
              acpRegistryAgentId={provider.acpRegistryAgentId}
              acpRegistryIconUrl={provider.acpRegistryIconUrl}
              size="compact"
            />
          ) : (
            <BotIcon aria-label={providerLabel} className="size-3.5 text-muted-foreground" />
          )}
        </span>
      </TooltipTrigger>
      <TooltipPopup>{details}</TooltipPopup>
    </Tooltip>
  );
}

function HistoryTime({ timestamp }: { readonly timestamp: string }) {
  const minute = useNowMinute();
  return (
    <time dateTime={timestamp} className="shrink-0 text-2xs tabular-nums text-muted-foreground">
      {formatRelativeTimeLabel(timestamp, Date.parse(`${minute}:00.000Z`))}
    </time>
  );
}
