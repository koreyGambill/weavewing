import {
  measuredContextSegments,
  type MeasuredContextSegment,
  toolSearchOffNotice,
} from "@weave/client-runtime/state/context-window";
import type { ProviderTurnContextBreakdown } from "@weave/contracts";
import { formatContextWindowTokens } from "@weave/shared/usageFormat";

import { cn } from "../../lib/utils";
import { MiddleTruncate } from "../ui/middle-truncate";

const SEGMENT_COLORS: Record<MeasuredContextSegment["key"], string> = {
  mcp: "bg-warning",
  tools: "bg-info",
  instructions: "bg-fuchsia-500",
  systemPrompt: "bg-muted-foreground",
  skills: "bg-success",
  agents: "bg-update",
  other: "bg-border",
  conversation: "bg-foreground/25",
};

/** What fills the window, as Claude measured it after the latest turn. */
export function ComposerMeasuredContext({
  breakdown,
}: {
  readonly breakdown: ProviderTurnContextBreakdown;
}) {
  const segments = measuredContextSegments(breakdown);
  const toolSearchNotice = toolSearchOffNotice(breakdown.toolSearch);
  const servers = breakdown.mcpServers.filter(
    (server) => server.tokens > 0 || server.deferredTokens > 0,
  );
  return (
    <section className="mt-3 text-xs" aria-label="Measured context">
      <div className="flex items-baseline justify-between gap-3">
        <span>What's using it</span>
        <span className="text-muted-foreground">Measured by Claude</span>
      </div>
      <div
        className="mt-1.5 flex h-2 gap-px overflow-hidden rounded-sm"
        role="img"
        aria-label={segments
          .map((segment) => `${segment.label} ${formatContextWindowTokens(segment.tokens)}`)
          .join(", ")}
      >
        {segments.map((segment) => (
          <span
            key={segment.key}
            className={cn("min-w-0.5", SEGMENT_COLORS[segment.key])}
            style={{ flexGrow: segment.tokens }}
          />
        ))}
      </div>
      <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5">
        {segments.map((segment) => (
          <div key={segment.key} className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn("size-2 shrink-0 rounded-xs", SEGMENT_COLORS[segment.key])}
            />
            <dt className="min-w-0 truncate">{segment.label}</dt>
            <dd className="ml-auto text-muted-foreground tabular-nums">
              {formatContextWindowTokens(segment.tokens)}
            </dd>
          </div>
        ))}
      </dl>
      {servers.length > 0 ? (
        <>
          <p className="mt-2 text-muted-foreground">MCP servers</p>
          <ul className="mt-0.5 flex max-h-32 flex-col overflow-y-auto" aria-label="MCP servers">
            {servers.map((server) => (
              <li key={server.name} className="flex items-baseline gap-2">
                <MiddleTruncate className="min-w-0 flex-1" value={server.name} />
                <span className="shrink-0 text-muted-foreground">
                  {server.connector ? "claude.ai · " : ""}
                  {server.loadedTools} of {server.tools} loaded
                </span>
                <span className="w-12 shrink-0 text-right tabular-nums">
                  {formatContextWindowTokens(server.tokens)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {breakdown.deferredTokens > 0 ? (
        <p className="mt-1.5 text-muted-foreground">
          {formatContextWindowTokens(breakdown.deferredTokens)} more in tool definitions wait behind
          tool search and count only once Claude loads them.
        </p>
      ) : null}
      {toolSearchNotice === null ? null : (
        <p className="mt-1.5 text-warning-foreground">{toolSearchNotice}</p>
      )}
    </section>
  );
}
