import type {
  PullRequestActor,
  PullRequestMergeability,
  PullRequestState,
  ScopedThreadRef,
} from "@weave/contracts";
import { findProjectForChangeRequest } from "@weave/client-runtime/change-request-links";
import { visibleThreadPullRequests } from "@weave/client-runtime/thread-pull-requests";
import { ArrowRightIcon, SearchIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProjects, useThreadShell } from "~/state/entities";
import { usePullRequestList } from "~/state/pullRequests";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SideToolEmpty } from "../SideToolFrame";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PullRequestListGhost } from "./PullRequestGhosts";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowAuthor,
  PullRequestRowBranches,
  PullRequestRowGlyph,
  PullRequestRowLines,
} from "./PullRequestListRow";
import { PullRequestGlyph } from "./pullRequestIcons";
import {
  filterPickerPullRequests,
  type PickedPullRequest,
  pickedPullRequestFromReference,
} from "./pullRequestPicker.logic";

const OPEN_PULL_REQUEST_LIMIT = 100;
const PICKER_ROW_CLASS = cn(
  PULL_REQUEST_ROW_CLASS,
  "px-2 outline-none hover:bg-accent/60 focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
);

interface PickerRow {
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly author: PullRequestActor | null;
  readonly headBranch: string;
  readonly baseBranch: string | null;
  readonly state: PullRequestState | null;
  readonly isDraft: boolean;
  readonly mergeability: PullRequestMergeability | undefined;
  readonly updatedAt: string | null;
  readonly target: PickedPullRequest;
}

/** Moves focus between the input and the rows with the arrow keys. */
function moveRowFocus(event: KeyboardEvent<HTMLElement>, list: HTMLElement | null) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...(list?.querySelectorAll<HTMLButtonElement>("[data-picker-row]") ?? [])];
  if (rows.length === 0) return;
  event.preventDefault();
  const index = rows.indexOf(event.currentTarget as HTMLButtonElement);
  const next = event.key === "ArrowDown" ? index + 1 : index - 1;
  if (next < 0) {
    list?.closest("[data-pull-request-picker]")?.querySelector<HTMLInputElement>("input")?.focus();
    return;
  }
  rows[Math.min(next, rows.length - 1)]?.focus();
}

function PickerRowButton({
  row,
  onChoose,
  onKeyDown,
}: {
  row: PickerRow;
  onChoose: (target: PickedPullRequest) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      data-picker-row
      className={PICKER_ROW_CLASS}
      onClick={() => onChoose(row.target)}
      onKeyDown={onKeyDown}
    >
      {row.state === null ? (
        <PullRequestGlyph.pullRequest
          aria-label="Waiting for host state"
          className="size-4 shrink-0 text-muted-foreground"
        />
      ) : (
        <PullRequestRowGlyph
          state={row.state}
          isDraft={row.isDraft}
          mergeability={row.mergeability}
          {...(row.baseBranch === null ? {} : { baseBranch: row.baseBranch })}
        />
      )}
      <PullRequestRowLines
        number={<span className={PULL_REQUEST_ROW_NUMBER_CLASS}>#{row.number}</span>}
        title={row.title}
        meta={
          <>
            {row.author ? <PullRequestRowAuthor actor={row.author} className="shrink-0" /> : null}
            {row.headBranch && row.baseBranch ? (
              <PullRequestRowBranches head={row.headBranch} base={row.baseBranch} />
            ) : (
              <span className="truncate">{row.target.repository}</span>
            )}
          </>
        }
        updatedAt={row.updatedAt}
      />
    </button>
  );
}

function PickerSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number | null;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-0.5 pb-2">
      <h3 className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
        {title}
        {count === null ? null : (
          <span className="tabular-nums text-muted-foreground/70">{count}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

/**
 * Chooses the pull request a tab shows: paste a URL or number, or pick one linked to the thread or
 * open in its project. Choosing only opens it; linking to the thread stays a separate action.
 */
export function PullRequestPickerPanel({
  threadRef,
  surfaceId,
}: {
  threadRef: ScopedThreadRef;
  surfaceId: string;
}) {
  const thread = useThreadShell(threadRef);
  const projects = useProjects();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const environmentProjects = projects.filter(
    (project) => project.environmentId === threadRef.environmentId,
  );
  const projectId = thread?.projectId ?? null;
  const project = environmentProjects.find((entry) => entry.id === projectId) ?? null;
  const list = usePullRequestList(
    projectId === null
      ? []
      : [
          {
            environmentId: threadRef.environmentId,
            input: { state: "open", projectId, limit: OPEN_PULL_REQUEST_LIMIT },
          },
        ],
  );

  const choose = (target: PickedPullRequest) =>
    useRightPanelStore.getState().choosePullRequest(threadRef, surfaceId, target);
  const reference = pickedPullRequestFromReference({
    reference: query,
    environmentId: threadRef.environmentId,
    projectId,
    projects: environmentProjects,
  });

  const linkedRows: PickerRow[] = visibleThreadPullRequests(thread?.pullRequests ?? []).flatMap(
    (link) => {
      const linkProjectId = findProjectForChangeRequest(environmentProjects, link)?.id ?? projectId;
      if (linkProjectId === null) return [];
      const snapshot = link.snapshot;
      return [
        {
          key: `linked:${link.host}/${link.repository}#${link.number}`,
          number: link.number,
          title: snapshot?.title ?? link.repository,
          author: snapshot?.author ?? null,
          headBranch: snapshot?.headBranch ?? "",
          baseBranch: snapshot?.baseBranch ?? null,
          state: snapshot?.state ?? null,
          isDraft: snapshot?.isDraft ?? false,
          mergeability: snapshot?.mergeability,
          updatedAt: snapshot?.updatedAt ?? null,
          target: {
            projectId: linkProjectId,
            host: link.host,
            repository: link.repository,
            number: link.number,
            url: link.url,
          },
        },
      ];
    },
  );
  const linkedKeys = new Set(
    linkedRows.map((row) => `${row.target.repository.toLowerCase()}#${row.number}`),
  );
  const openRows: PickerRow[] = (list.data?.entries ?? [])
    .filter((entry) => !linkedKeys.has(`${entry.repository.toLowerCase()}#${entry.number}`))
    .map((entry) => ({
      key: `open:${entry.host}/${entry.repository}#${entry.number}`,
      number: entry.number,
      title: entry.title,
      author: entry.author,
      headBranch: entry.headBranch,
      baseBranch: entry.baseBranch,
      state: entry.state,
      isDraft: entry.isDraft,
      mergeability: entry.mergeability,
      updatedAt: entry.updatedAt,
      target: {
        projectId: entry.projectId,
        host: entry.host,
        repository: entry.repository,
        number: entry.number,
        url: entry.url,
      },
    }));
  // A pasted reference is not a search, so it leaves the lists whole.
  const search = reference === null ? query : "";
  const linkedMatches = filterPickerPullRequests(linkedRows, search);
  const openMatches = filterPickerPullRequests(openRows, search);
  const firstMatch = linkedMatches[0] ?? openMatches[0] ?? null;
  const repositoryName = project?.repositoryIdentity?.displayName ?? project?.title ?? null;

  const rowKeyDown = (event: KeyboardEvent<HTMLButtonElement>) =>
    moveRowFocus(event, listRef.current);

  return (
    <div data-pull-request-picker className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            autoFocus
            aria-label="Search pull requests, or paste a URL or number"
            placeholder="Search, or paste a pull request URL or #number"
            size="compact"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                listRef.current?.querySelector<HTMLButtonElement>("[data-picker-row]")?.focus();
                return;
              }
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (reference !== null && "target" in reference) choose(reference.target);
              else if (reference === null && firstMatch) choose(firstMatch.target);
            }}
          />
          {query ? (
            <InputGroupAddon align="inline-end">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-micro"
                      aria-label="Clear search"
                      onClick={() => {
                        setQuery("");
                        inputRef.current?.focus();
                      }}
                    />
                  }
                >
                  <XIcon />
                </TooltipTrigger>
                <TooltipPopup side="top">Clear search</TooltipPopup>
              </Tooltip>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        {projectId !== null ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Refresh open pull requests"
                  onClick={() => list.refresh()}
                />
              }
            >
              <RefreshIcon size="sm" refreshing={list.isPending && list.data !== null} />
            </TooltipTrigger>
            <TooltipPopup side="top">Refresh open pull requests</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {reference !== null ? (
          "target" in reference ? (
            <button
              type="button"
              data-picker-row
              className={cn(PICKER_ROW_CLASS, "mb-1")}
              onClick={() => choose(reference.target)}
              onKeyDown={rowKeyDown}
            >
              <PullRequestGlyph.pullRequest
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                Open {reference.target.repository}{" "}
                <span className="font-mono text-muted-foreground">#{reference.target.number}</span>
              </span>
              <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ) : (
            <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
              {reference.error}
            </p>
          )
        ) : null}
        {linkedRows.length > 0 ? (
          <PickerSection title="Linked to this thread" count={linkedMatches.length}>
            {linkedMatches.map((row) => (
              <PickerRowButton key={row.key} row={row} onChoose={choose} onKeyDown={rowKeyDown} />
            ))}
          </PickerSection>
        ) : null}
        {projectId !== null ? (
          <PickerSection
            title={repositoryName ? `Open in ${repositoryName}` : "Open pull requests"}
            count={list.data ? openMatches.length : null}
          >
            {list.data === null && list.isPending ? (
              <PullRequestListGhost rows={4} />
            ) : list.error !== null && list.data === null ? (
              <SideToolEmpty
                action={
                  <Button size="xs" variant="outline" onClick={() => list.refresh()}>
                    Try again
                  </Button>
                }
              >
                {list.error.message}
              </SideToolEmpty>
            ) : openMatches.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                {search.trim()
                  ? "No open pull requests match. Paste a URL or number to open any other."
                  : "No other open pull requests. Paste a URL or number to open a closed one."}
              </p>
            ) : (
              openMatches.map((row) => (
                <PickerRowButton key={row.key} row={row} onChoose={choose} onKeyDown={rowKeyDown} />
              ))
            )}
            {list.data?.truncated && openMatches.length > 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                Showing the {OPEN_PULL_REQUEST_LIMIT} most recent. Paste a URL or number to open an
                older one.
              </p>
            ) : null}
          </PickerSection>
        ) : linkedRows.length === 0 ? (
          <SideToolEmpty icon={<PullRequestGlyph.pullRequest />}>
            Paste a pull request URL to open it here.
          </SideToolEmpty>
        ) : null}
      </div>
    </div>
  );
}
