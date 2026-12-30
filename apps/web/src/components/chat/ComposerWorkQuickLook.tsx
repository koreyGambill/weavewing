import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type VcsStatusResult,
} from "@weave/contracts";
import { Boxes, BriefcaseIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useEnvironmentScope } from "~/state/session";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { NESTED_TAB_COUNT_CLASS } from "~/views/viewTabs";
import { SideToolSearch } from "../SideToolFrame";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { useThreadEnvironmentUsage } from "../xwing/ThreadEnvironments";
import { xwingEnvironmentLabel } from "../xwing/xwingEnvironments.logic";
import { ComposerLocalArea } from "./ComposerLocalArea";
import { useComposerLocalArea } from "./composerLocalAreaState";
import { useComposerWorkPullRequests } from "./useComposerWorkPullRequests";

const ROW_LIMIT = 48;
const QUERY_LIMIT = 120;
const ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:outline focus-visible:outline-ring";

function WorkTabLabel({ label, count }: { label: string; count?: number | undefined }) {
  return (
    <>
      {label}
      {count === undefined ? null : <span className={NESTED_TAB_COUNT_CLASS}>{count}</span>}
    </>
  );
}

function WorkNotice({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1.5 text-xs text-muted-foreground">{children}</p>;
}

function filterWorkRows<Row extends { readonly search: string }>(
  rows: ReadonlyArray<Row>,
  query: string,
) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return rows.filter(({ search }) => terms.every((term) => search.includes(term)));
}

export function ComposerWorkQuickLook({
  id,
  threadRef,
  tab,
  branchPullRequest,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly tab: string | null;
  readonly branchPullRequest: VcsStatusResult["pr"];
}) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const current = tab === "xwing" ? "xwing" : "pull-requests";
  const [queries, setQueries] = useState({ xwing: "", "pull-requests": "" });
  const { select } = useComposerLocalArea(threadRef);
  const query = queries[current];
  const xwing = useThreadEnvironmentUsage(threadRef, canRead);
  const pullRequests = useComposerWorkPullRequests(
    canRead ? threadRef : null,
    branchPullRequest,
    xwing.environments,
  );
  const openPullRequest = useOpenPrLink(threadRef, threadRef);
  const openEnvironments = (environmentId?: string) =>
    useThreadContextSidebarStore.getState().show("work-map", {
      thread: threadRef,
      section: "work-map:map",
      ...(environmentId === undefined ? {} : { environmentId }),
    });
  const openInPanel = () => {
    if (current === "xwing") openEnvironments();
    else {
      useThreadContextSidebarStore.getState().show("work-map", {
        thread: threadRef,
        section: "work-map:pull-requests",
      });
    }
  };
  const activeEnvironmentIds = new Set(
    xwing.usage.data?.filter((row) => row.current).map((row) => row.xwingEnvironmentId),
  );
  const environmentRows = [
    ...xwing.environments.map((environment) => {
      const label = xwingEnvironmentLabel(environment);
      const status = environment.status === "archived" ? "Archived" : "Active";
      const history = !activeEnvironmentIds.has(environment.id);
      const repositories = environment.repositories.map((repo) => `${repo.name} · ${repo.branch}`);
      return {
        id: environment.id,
        label,
        status,
        history,
        detail: repositories.join(", "),
        search: [environment.id, label, status, history ? "history" : "", ...repositories]
          .join(" ")
          .toLowerCase(),
        available: true,
      };
    }),
    ...xwing.missing.map((row) => {
      const label = xwingEnvironmentLabel({ name: row.name, number: row.number ?? undefined });
      return {
        id: row.xwingEnvironmentId,
        label,
        status: "Unavailable",
        history: !activeEnvironmentIds.has(row.xwingEnvironmentId),
        detail: row.checkoutPath,
        search: `${row.xwingEnvironmentId} ${label} ${row.checkoutPath} unavailable`.toLowerCase(),
        available: false,
      };
    }),
  ];
  const prMatches = filterWorkRows(pullRequests.rows, query);
  const xwingMatches = filterWorkRows(environmentRows, query);
  const xwingReady = xwing.usage.data !== null && xwing.catalog.data !== null;
  const xwingError = xwing.usage.error ?? xwing.catalog.error;
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="PRs"
      regionLabel="Pull requests and environments"
      icon={<BriefcaseIcon />}
      tabs={{
        label: "Pull requests or environments",
        value: current,
        items: [
          {
            value: "pull-requests",
            label: (
              <WorkTabLabel label="PRs" count={canRead ? pullRequests.rows.length : undefined} />
            ),
          },
          {
            value: "xwing",
            label: (
              <WorkTabLabel label="Xwing" count={xwingReady ? environmentRows.length : undefined} />
            ),
          },
        ],
        trailing:
          canRead && (current === "pull-requests" || xwing.supported) ? (
            <SideToolSearch
              label={current === "xwing" ? "Search Xwing environments" : "Search pull requests"}
              value={query}
              onChange={(value) =>
                setQueries({ ...queries, [current]: value.slice(0, QUERY_LIMIT) })
              }
            />
          ) : null,
      }}
      onOpenInPanel={
        canRead && (current === "pull-requests" || xwing.supported) ? openInPanel : undefined
      }
    >
      {!canRead ? (
        <WorkNotice>This connection cannot read thread work.</WorkNotice>
      ) : current === "pull-requests" ? (
        <>
          {prMatches.length > 0 ? (
            <ul className="flex flex-col gap-0.5 px-1" aria-label="Pull requests">
              {prMatches.slice(0, ROW_LIMIT).map((pr) => (
                <li key={pr.key}>
                  <a
                    className={ROW_CLASS}
                    href={pr.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(event) => {
                      if (
                        !event.shiftKey &&
                        !event.altKey &&
                        openPullRequest(event, pr.url, pr.thread)
                      )
                        select(null);
                    }}
                  >
                    <PullRequestGlyph.pullRequest className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="flex font-medium">
                        <MiddleTruncate value={pr.label} />
                      </span>
                      {pr.title ? (
                        <span className="block truncate text-muted-foreground">{pr.title}</span>
                      ) : null}
                    </span>
                    <Badge
                      size="sm"
                      variant={
                        pr.state === "merged" ? "success" : pr.state === "open" ? "info" : "outline"
                      }
                    >
                      <span className="capitalize">
                        {pr.state ?? (pr.linked ? "Linked" : "Mentioned")}
                      </span>
                    </Badge>
                    <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
                  </a>
                </li>
              ))}
            </ul>
          ) : pullRequests.loading ? null : (
            <WorkNotice>
              {query.trim() ? "No matching pull requests." : "No pull requests found."}
            </WorkNotice>
          )}
          {prMatches.length > ROW_LIMIT ? (
            <WorkNotice>
              Showing {ROW_LIMIT} of {prMatches.length} matches. Narrow your search to see more.
            </WorkNotice>
          ) : null}
          {pullRequests.loading ? (
            <WorkNotice>Looking for older pull request mentions…</WorkNotice>
          ) : null}
          {pullRequests.incomplete ? (
            <div className="flex flex-wrap items-center gap-1 px-2 py-1 text-xs text-muted-foreground">
              <span>Some older mentions may be missing.</span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  useThreadContextSidebarStore
                    .getState()
                    .show("links", { thread: threadRef, section: "links:pull-requests" })
                }
              >
                Browse pull requests
              </Button>
            </div>
          ) : null}
        </>
      ) : !xwing.supported ? (
        <WorkNotice>This server does not report Xwing environments.</WorkNotice>
      ) : xwingError ? (
        <WorkNotice>{xwingError}</WorkNotice>
      ) : !xwingReady ? (
        <WorkNotice>Loading Xwing environments…</WorkNotice>
      ) : xwingMatches.length === 0 ? (
        <WorkNotice>
          {query.trim()
            ? "No matching Xwing environments."
            : "No Xwing environments linked to this work."}
        </WorkNotice>
      ) : (
        <>
          <ul className="flex flex-col gap-0.5 px-1" aria-label="Xwing environments">
            {xwingMatches.slice(0, ROW_LIMIT).map((row) => (
              <li key={row.id}>
                <WorkEnvironmentRow
                  row={row}
                  onOpen={() => {
                    openEnvironments(row.id);
                    select(null);
                  }}
                />
              </li>
            ))}
          </ul>
          {xwingMatches.length > ROW_LIMIT ? (
            <WorkNotice>
              Showing {ROW_LIMIT} of {xwingMatches.length} matches. Narrow your search to see more.
            </WorkNotice>
          ) : null}
        </>
      )}
    </ComposerLocalArea>
  );
}

function WorkEnvironmentRow({
  row,
  onOpen,
}: {
  row: { label: string; detail: string; status: string; history: boolean; available: boolean };
  onOpen: () => void;
}) {
  const content = (
    <>
      <Boxes className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{row.label}</span>
        {row.detail ? (
          <span className="block truncate text-muted-foreground">{row.detail}</span>
        ) : null}
      </span>
      {row.history ? (
        <Badge size="sm" variant="outline">
          History
        </Badge>
      ) : null}
      <Badge size="sm" variant="outline">
        {row.status}
      </Badge>
      {row.available ? (
        <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : null}
    </>
  );
  return row.available ? (
    <button type="button" className={ROW_CLASS} onClick={onOpen}>
      {content}
    </button>
  ) : (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-xs">{content}</div>
  );
}
