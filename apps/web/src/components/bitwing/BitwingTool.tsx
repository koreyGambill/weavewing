import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  BitwingTicketKey,
  type BitwingTicketDetail,
  type BitwingTicketSummary,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { ChevronLeftIcon, FolderTreeIcon, RefreshCwIcon, TicketIcon, XIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import {
  bitwingGroups,
  bitwingThreadTickets,
  bitwingTicket,
  bitwingTickets,
} from "../../state/bitwing";
import { useThreadLinkableMessages } from "../../state/entities";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { sidebarWorkspaceGet } from "../../state/threadWorkspace";
import { threadTickets } from "../../threadTickets";
import { useGlobalViewEnvironmentId } from "../../views/globalViewEnvironment";
import ChatMarkdown from "../ChatMarkdown";
import {
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTable,
  SideToolTabs,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { ToolHeaderButton } from "../threadToolsHost";
import { CheckedLabel, ToolFilterMenuTrigger } from "../ToolFilterMenuTrigger";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MenuCheckboxItem, MenuItem, MenuPopup, Menu } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  bitwingUnavailableReason,
  groupRows,
  statusBadge,
  ticketMatches,
  type BitwingTab,
} from "./bitwingTool.logic";

const isBitwingTicketKey = Schema.is(BitwingTicketKey);

/** Below this width a ticket's details replace the list instead of sitting beside it. */
const SPLIT_MIN_WIDTH_PX = 720;

const TABS: ReadonlyArray<{ value: BitwingTab; label: string }> = [
  { value: "thread", label: "This thread" },
  { value: "groups", label: "Groups" },
  { value: "tickets", label: "Tickets" },
];

/** A row's title that opens it, with the full title on hover when the column cuts it short. */
function RowButton({
  label,
  expanded,
  onClick,
}: {
  label: string;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onClick}
            className="min-w-0 max-w-full truncate rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function StatusBadge({ status }: { status: string }) {
  const badge = statusBadge(status);
  return (
    <Badge size="sm" variant={badge.variant}>
      {badge.label}
    </Badge>
  );
}

function failureText(query: { error: string | null }) {
  return query.error ?? "Bitwing could not answer.";
}

/** Bitwing tickets and groups from this environment's ledger, beside the thread on screen. */
export function BitwingTool({
  threadRef,
  width,
}: {
  threadRef: ScopedThreadRef | null;
  width: number;
}) {
  const environmentId = useGlobalViewEnvironmentId(threadRef);
  if (environmentId === null) {
    return <SideToolEmpty>Connect to an environment to see its Bitwing tickets.</SideToolEmpty>;
  }
  return <BitwingGate environmentId={environmentId} threadRef={threadRef} width={width} />;
}

/** Reads nothing until this environment has Bitwing on and the connection may read it. */
function BitwingGate({
  environmentId,
  threadRef,
  width,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  width: number;
}) {
  const permitted = useAtomValue(bitwingTickets.permissionAtom(environmentId));
  const view = useAtomValue(serverEnvironment.wingTools(environmentId));
  const reason = bitwingUnavailableReason(view, permitted);
  if (reason !== null) return <SideToolEmpty icon={<TicketIcon />}>{reason}</SideToolEmpty>;
  return <BitwingBrowser environmentId={environmentId} threadRef={threadRef} width={width} />;
}

function BitwingBrowser({
  environmentId,
  threadRef,
  width,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  width: number;
}) {
  const preferences = useSideToolPreferences();
  const [tab, setTab] = useState<BitwingTab>(threadRef ? "thread" : "groups");
  const [search, setSearch] = useState("");
  const [includeClosed, setIncludeClosed] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const serverSearch = useDebouncedValue(search.trim(), 250);

  const thread = useThreadTicketKeys(threadRef);
  const linkedKeys = new Set(thread.tickets.map((ticket) => ticket.key));
  const threadResults = useAtomValue(
    bitwingThreadTickets(
      tab === "thread" && thread.tickets.length > 0
        ? { environmentId, keys: thread.tickets.map((ticket) => ticket.key) }
        : null,
    ),
  );
  const groups = useEnvironmentQuery(
    tab === "groups" && openGroup === null ? bitwingGroups({ environmentId, input: {} }) : null,
  );
  const ticketList = useEnvironmentQuery(
    tab === "tickets" || (tab === "groups" && openGroup !== null)
      ? bitwingTickets({
          environmentId,
          input: {
            ...(serverSearch ? { search: serverSearch } : {}),
            ...(tab === "groups" && openGroup ? { group: openGroup } : {}),
            ...(includeClosed ? { includeClosed: true } : {}),
          },
        })
      : null,
  );
  const openGroupRecord = useEnvironmentQuery(
    openGroup !== null ? bitwingGroups({ environmentId, input: {} }) : null,
  ).data?.groups.find((group) => group.key === openGroup);

  const selectTab = (value: string) => {
    const next = TABS.find((entry) => entry.value === value);
    if (!next) return;
    setTab(next.value);
    setSearch("");
  };
  const openGroupTickets = (key: string) => {
    setTab("groups");
    setOpenGroup(key);
    setSearch("");
  };
  const toggleTicket = (key: string) => setSelected((current) => (current === key ? null : key));
  const refresh = () => {
    thread.refresh();
    groups.refresh();
    ticketList.refresh();
  };

  const split = width >= SPLIT_MIN_WIDTH_PX;
  const detail =
    selected === null ? null : (
      <TicketDetail
        environmentId={environmentId}
        ticketKey={selected}
        linked={linkedKeys.has(selected)}
        utc={preferences.utc}
        onClose={() => setSelected(null)}
        onOpenGroup={openGroupTickets}
      />
    );

  const searchLabel =
    tab === "thread"
      ? "Filter this thread's tickets"
      : tab === "groups" && openGroup === null
        ? "Filter groups"
        : openGroup
          ? `Search tickets in ${openGroup}`
          : "Search all tickets";

  let list: ReactNode;
  if (tab === "thread") {
    const rows = thread.tickets
      .map((ticket, index) => ({ ...ticket, result: threadResults[index] }))
      .filter((row) => ticketMatches({ key: row.key, title: row.result?.ticket?.title }, search));
    list =
      threadRef === null ? (
        <SideToolEmpty icon={<TicketIcon />}>
          Open a thread to see the tickets it links.
        </SideToolEmpty>
      ) : thread.tickets.length === 0 ? (
        <SideToolEmpty icon={<TicketIcon />}>
          {thread.pending
            ? "Loading this thread's tickets…"
            : "This thread has no ticket in its checklist links or messages yet."}
        </SideToolEmpty>
      ) : rows.length === 0 ? (
        <SideToolEmpty>No tickets match.</SideToolEmpty>
      ) : (
        <TicketTable
          label="Tickets linked to this thread"
          selected={selected}
          utc={preferences.utc}
          onSelect={toggleTicket}
          rows={rows.map((row) =>
            row.result?.ticket
              ? { kind: "ticket", ticket: row.result.ticket }
              : {
                  kind: "placeholder",
                  key: row.key,
                  note: row.result?.pending !== false ? "Loading…" : row.result.error,
                },
          )}
        />
      );
  } else if (tab === "groups" && openGroup === null) {
    const rows = groupRows(groups.data?.groups ?? [], { includeClosed, search });
    list = groups.data ? (
      rows.length === 0 ? (
        <SideToolEmpty>
          {search.trim() ? "No groups match." : "Bitwing has no open groups."}
        </SideToolEmpty>
      ) : (
        <SideToolTable
          label="Bitwing groups"
          className="table-fixed [&_[data-column=key]]:w-16 [&_[data-column=open]]:w-14 [&_[data-column=status]]:hidden [&_[data-column=updated]]:hidden @min-[500px]/side-tool:[&_[data-column=status]]:table-cell @min-[500px]/side-tool:[&_[data-column=status]]:w-24 @min-[640px]/side-tool:[&_[data-column=updated]]:table-cell @min-[640px]/side-tool:[&_[data-column=updated]]:w-28"
          headings={{
            key: "Group",
            title: "Title",
            status: "Status",
            open: "Open",
            updated: "Updated",
          }}
        >
          {rows.map(({ group, depth }) => (
            <tr key={group.key}>
              <td data-column="key" className="font-mono text-muted-foreground">
                {group.key}
              </td>
              <td data-column="title">
                <div className="flex min-w-0" style={{ paddingLeft: `${depth * 0.75}rem` }}>
                  <RowButton label={group.title} onClick={() => openGroupTickets(group.key)} />
                </div>
              </td>
              <td data-column="status">
                <StatusBadge status={group.status} />
              </td>
              <td data-column="open" className="tabular-nums text-muted-foreground">
                {group.openTicketCount}
              </td>
              <td data-column="updated" className="text-muted-foreground">
                <SideToolTime value={group.updatedAt} utc={preferences.utc} />
              </td>
            </tr>
          ))}
        </SideToolTable>
      )
    ) : (
      <QueryState query={groups} loading="Loading groups…" />
    );
  } else {
    list = ticketList.data ? (
      ticketList.data.tickets.length === 0 ? (
        <SideToolEmpty icon={<TicketIcon />}>
          {serverSearch
            ? "No tickets match."
            : openGroup
              ? includeClosed
                ? "This group has no tickets."
                : "This group has no open tickets."
              : "Bitwing has no open tickets."}
        </SideToolEmpty>
      ) : (
        <TicketTable
          label={openGroup ? `Tickets in ${openGroup}` : "Bitwing tickets"}
          selected={selected}
          utc={preferences.utc}
          onSelect={toggleTicket}
          rows={ticketList.data.tickets.map((ticket) => ({ kind: "ticket", ticket }))}
        />
      )
    ) : (
      <QueryState query={ticketList} loading="Loading tickets…" />
    );
  }

  const shownCount = ticketList.data?.tickets.length ?? 0;
  const context =
    tab === "groups" && openGroup !== null ? (
      <>
        <Button
          variant="ghost"
          size="icon-micro"
          aria-label="Back to groups"
          onClick={() => setOpenGroup(null)}
        >
          <ChevronLeftIcon />
        </Button>
        <span className="shrink-0 font-mono">{openGroup}</span>
        {openGroupRecord ? (
          <Tooltip>
            <TooltipTrigger render={<span className="min-w-0 truncate text-foreground" />}>
              {openGroupRecord.title}
            </TooltipTrigger>
            <TooltipPopup>{openGroupRecord.title}</TooltipPopup>
          </Tooltip>
        ) : null}
        {ticketList.data ? (
          <span className="ml-auto shrink-0 tabular-nums">
            {countLabel(shownCount, ticketList.data.total, includeClosed)}
          </span>
        ) : null}
      </>
    ) : tab === "tickets" && ticketList.data ? (
      <span className="tabular-nums">
        {countLabel(shownCount, ticketList.data.total, includeClosed)}
        {serverSearch ? ` matching “${serverSearch}”` : ""}
      </span>
    ) : null;

  return (
    <Tabs.Root
      className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col"
      value={tab}
      onValueChange={selectTab}
    >
      <SideToolStrip
        name="Bitwing"
        views={
          <SideToolTabs
            label="Bitwing views"
            value={tab}
            onChange={selectTab}
            tabs={TABS.map((entry) =>
              entry.value === "thread" && threadRef
                ? { ...entry, count: thread.tickets.length }
                : entry,
            )}
          />
        }
        search={{ label: searchLabel, value: search, onChange: setSearch }}
        filter={
          <Menu>
            <ToolFilterMenuTrigger
              label="Bitwing filters"
              tooltip="Closed tickets and groups"
              active={includeClosed}
            />
            <MenuPopup align="end">
              <MenuCheckboxItem checked={includeClosed} onCheckedChange={setIncludeClosed}>
                <CheckedLabel>Include done and cancelled</CheckedLabel>
              </MenuCheckboxItem>
            </MenuPopup>
          </Menu>
        }
        actions={
          <>
            <SideToolUtcToggle utc={preferences.utc} onChange={preferences.setUtc} />
            <ToolHeaderButton label="Refresh from Bitwing" onClick={refresh}>
              <RefreshCwIcon />
            </ToolHeaderButton>
          </>
        }
        overflowActions={
          <>
            <MenuCheckboxItem checked={preferences.utc} onCheckedChange={preferences.setUtc}>
              Show times in UTC
            </MenuCheckboxItem>
            <MenuItem onClick={refresh}>Refresh from Bitwing</MenuItem>
          </>
        }
      />
      {context ? (
        <div className="flex min-w-0 items-center gap-1.5 border-b px-2 py-1 text-xs text-muted-foreground">
          {context}
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1">
        {split || detail === null ? (
          <Tabs.Panel
            value={tab}
            className={cn("min-h-0 min-w-0 flex-1 overflow-auto", split && detail && "border-r")}
          >
            {list}
          </Tabs.Panel>
        ) : null}
        {detail ? (
          <div
            className={cn(
              "min-h-0 min-w-0 overflow-auto",
              split ? "w-[min(28rem,45%)] shrink-0" : "flex-1",
            )}
          >
            {detail}
          </div>
        ) : null}
      </div>
    </Tabs.Root>
  );
}

function countLabel(shown: number, total: number, includeClosed: boolean) {
  const noun = includeClosed ? "tickets" : "open tickets";
  return shown < total ? `Showing ${shown} of ${total} ${noun}` : `${total} ${noun}`;
}

function QueryState({
  query,
  loading,
}: {
  query: { error: string | null; refresh: () => void };
  loading: string;
}) {
  if (query.error === null) return <SideToolEmpty>{loading}</SideToolEmpty>;
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-2 p-4 text-center text-xs text-muted-foreground"
    >
      <p>{failureText(query)}</p>
      <Button variant="outline" size="sm" onClick={query.refresh}>
        Try again
      </Button>
    </div>
  );
}

/** The thread's linked and mentioned tickets, from the checklist and the loaded messages. */
function useThreadTicketKeys(threadRef: ScopedThreadRef | null) {
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  const workspace = useEnvironmentQuery(
    threadRef && canRead
      ? sidebarWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const messages = useThreadLinkableMessages(threadRef);
  return {
    tickets: threadTickets(workspace.data?.items ?? [], messages).filter((ticket) =>
      isBitwingTicketKey(ticket.key),
    ),
    pending: workspace.isPending,
    refresh: workspace.refresh,
  };
}

type TicketRow =
  | { readonly kind: "ticket"; readonly ticket: BitwingTicketSummary }
  | { readonly kind: "placeholder"; readonly key: string; readonly note: string | null };

function TicketTable({
  label,
  rows,
  selected,
  utc,
  onSelect,
}: {
  label: string;
  rows: ReadonlyArray<TicketRow>;
  selected: string | null;
  utc: boolean;
  onSelect: (key: string) => void;
}) {
  return (
    <SideToolTable
      label={label}
      className="table-fixed [&_[data-column=key]]:w-20 [&_[data-column=status]]:hidden [&_[data-column=updated]]:hidden @min-[500px]/side-tool:[&_[data-column=status]]:table-cell @min-[500px]/side-tool:[&_[data-column=status]]:w-24 @min-[640px]/side-tool:[&_[data-column=updated]]:table-cell @min-[640px]/side-tool:[&_[data-column=updated]]:w-28"
      headings={{ key: "Key", title: "Title", status: "Status", updated: "Updated" }}
    >
      {rows.map((row) => {
        const key = row.kind === "ticket" ? row.ticket.key : row.key;
        return (
          <tr
            key={key}
            data-selected={selected === key || undefined}
            className="data-selected:bg-accent"
          >
            <td data-column="key" className="font-mono text-muted-foreground">
              {key}
            </td>
            <td data-column="title">
              {row.kind === "ticket" ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <RowButton
                    label={row.ticket.title}
                    expanded={selected === key}
                    onClick={() => onSelect(key)}
                  />
                  <span className="shrink-0 @min-[500px]/side-tool:hidden">
                    <StatusBadge status={row.ticket.status} />
                  </span>
                </div>
              ) : (
                <span className="text-muted-foreground">{row.note ?? "Unavailable"}</span>
              )}
            </td>
            <td data-column="status">
              {row.kind === "ticket" ? <StatusBadge status={row.ticket.status} /> : "–"}
            </td>
            <td data-column="updated" className="text-muted-foreground">
              {row.kind === "ticket" ? (
                <SideToolTime value={row.ticket.updatedAt} utc={utc} />
              ) : (
                "–"
              )}
            </td>
          </tr>
        );
      })}
    </SideToolTable>
  );
}

function TicketDetail({
  environmentId,
  ticketKey,
  linked,
  utc,
  onClose,
  onOpenGroup,
}: {
  environmentId: EnvironmentId;
  ticketKey: string;
  linked: boolean;
  utc: boolean;
  onClose: () => void;
  onOpenGroup: (key: string) => void;
}) {
  const query = useEnvironmentQuery(bitwingTicket({ environmentId, input: { key: ticketKey } }));
  const { copy, isCopied } = useSideToolCopy();
  const ticket = query.data;
  return (
    <article
      aria-label={`Ticket ${ticketKey}`}
      className="flex flex-col gap-3 p-3 text-xs"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="flex min-w-0 items-start gap-1">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <span className="font-mono">{ticketKey}</span>
            <SideToolCopyButton
              label="Copy ticket key"
              size="icon-tiny"
              copied={isCopied(ticketKey)}
              onCopy={() => copy(ticketKey)}
            />
          </div>
          <h3 className="mt-0.5 text-sm font-medium text-foreground">
            {ticket?.title ?? ticketKey}
          </h3>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close ticket details" onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      {ticket ? (
        <TicketBody ticket={ticket} linked={linked} utc={utc} onOpenGroup={onOpenGroup} />
      ) : (
        <QueryState query={query} loading="Loading ticket…" />
      )}
    </article>
  );
}

function TicketBody({
  ticket,
  linked,
  utc,
  onOpenGroup,
}: {
  ticket: BitwingTicketDetail;
  linked: boolean;
  utc: boolean;
  onOpenGroup: (key: string) => void;
}) {
  const fields: ReadonlyArray<[string, ReactNode]> = [
    ["Status", <StatusBadge key="status" status={ticket.status} />],
    ["Stage", ticket.stage],
    ...(ticket.priority ? [["Priority", ticket.priority] as [string, ReactNode]] : []),
    ...(ticket.repo ? [["Repo", ticket.repo] as [string, ReactNode]] : []),
    ...(ticket.group
      ? [
          [
            "Group",
            <Button
              key="group"
              variant="ghost-muted"
              size="micro"
              onClick={() => ticket.group && onOpenGroup(ticket.group)}
            >
              <FolderTreeIcon />
              {ticket.group}
            </Button>,
          ] as [string, ReactNode],
        ]
      : []),
    ...(ticket.turn ? [["Waits on", ticket.turn] as [string, ReactNode]] : []),
    ...(ticket.labels.length ? [["Labels", ticket.labels.join(", ")] as [string, ReactNode]] : []),
    ["Updated", <SideToolTime key="updated" value={ticket.updatedAt} utc={utc} />],
    ["Created", <SideToolTime key="created" value={ticket.createdAt} utc={utc} />],
  ];
  return (
    <>
      {linked ? <p className="text-muted-foreground">Linked to this thread.</p> : null}
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1">
        {fields.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {ticket.body.trim() ? (
        <section aria-label="Description" className="min-w-0 border-t pt-2">
          <ChatMarkdown text={ticket.body} cwd={undefined} parseRawHtml={false} />
        </section>
      ) : null}
      <section aria-label="Comments" className="flex min-w-0 flex-col gap-2 border-t pt-2">
        <h4 className="font-medium text-muted-foreground">
          {ticket.comments.length === 0
            ? "No comments"
            : `${ticket.comments.length} ${ticket.comments.length === 1 ? "comment" : "comments"}`}
        </h4>
        {ticket.comments.map((comment) => (
          <div key={comment.id} className="min-w-0 rounded-md bg-muted/40 p-2">
            <div className="mb-1 flex items-center gap-2 text-muted-foreground">
              <span className="font-medium text-foreground">{comment.author}</span>
              <SideToolTime value={comment.createdAt} utc={utc} />
            </div>
            <ChatMarkdown text={comment.body} cwd={undefined} parseRawHtml={false} />
          </div>
        ))}
      </section>
    </>
  );
}
