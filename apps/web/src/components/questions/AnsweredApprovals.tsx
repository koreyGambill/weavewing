import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import {
  type AnsweredApproval,
  APPROVAL_KIND_LABEL,
  type ApprovalOutcome,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  RUNTIME_MODE_LABELS,
  type ScopedThreadRef,
} from "@weave/contracts";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { environmentConnected, useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { formatElapsedDurationLabel, formatShortTimestamp } from "../../timestampFormat";
import { formatSideToolDay, SideToolEmpty } from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { revealAnsweredApprovalInChat } from "./questionReveal";

const OUTCOME: Record<
  ApprovalOutcome,
  { readonly label: string; readonly variant: "success" | "error" | "secondary" }
> = {
  approved: { label: "Approved", variant: "success" },
  "approved-session": { label: "Approved for the session", variant: "success" },
  "approved-always": { label: "Always approved", variant: "success" },
  refused: { label: "Refused", variant: "error" },
  discussed: { label: "Discussed first", variant: "secondary" },
  answered: { label: "Answered", variant: "secondary" },
  cancelled: { label: "Cancelled", variant: "secondary" },
  expired: { label: "Expired", variant: "secondary" },
};

const DAY_MS = 86_400_000;
const dayOf = (at: string) => new Date(at).toDateString();

function dayLabel(at: string, now: number) {
  const day = formatSideToolDay(new Date(at), false);
  if (dayOf(at) === new Date(now).toDateString()) return `Today, ${day}`;
  return dayOf(at) === new Date(now - DAY_MS).toDateString() ? `Yesterday, ${day}` : day;
}

/**
 * Approvals that no longer wait: those of `thread` and its helpers, or of every thread. A row holds
 * the start of what was asked; the click shows the request in its chat, where all of it stands.
 */
export function AnsweredApprovals({
  thread,
  query,
  waiting,
  onOpenThread,
  onClose,
}: {
  readonly thread: ScopedThreadRef | null;
  readonly query: string;
  /** Changes as an approval starts or stops waiting, when the list may have a new row. */
  readonly waiting: string;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly onClose: () => void;
}) {
  const { environments } = useEnvironments();
  const asked = environments.filter(
    (environment) =>
      environment.entry.enabled &&
      (thread === null || environment.environmentId === thread.environmentId),
  );
  const canList = asked.filter(
    (environment) =>
      environmentConnected(environment) &&
      environment.serverConfig?.environment.capabilities.approvalHistory === true,
  );
  const missing = asked.filter((environment) => !canList.includes(environment));
  return (
    <section aria-label="Answered approvals" className="flex flex-col">
      <div className="flex items-start gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">Answered approvals</h3>
          <p className="text-xs text-muted-foreground">
            Only the start of a command shows here. Values that look like secrets are hidden, but
            this does not catch everything.
          </p>
        </div>
        <Button size="xs" variant="outline" onClick={onClose}>
          Back
        </Button>
      </div>
      {canList.map((environment) => (
        <section key={environment.environmentId} aria-label={environment.label}>
          {asked.length > 1 ? (
            <h4 className="px-3 pt-2 text-xs font-medium">{environment.label}</h4>
          ) : null}
          <EnvironmentApprovals
            key={`${thread?.threadId ?? ""}\n${query}`}
            environmentId={environment.environmentId}
            thread={thread}
            query={query}
            waiting={waiting}
            onOpenThread={onOpenThread}
          />
        </section>
      ))}
      {missing.length > 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          Not listed, because they are offline or need an update:{" "}
          {missing.map(({ label }) => label).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}

interface PageProps {
  readonly environmentId: EnvironmentId;
  readonly thread: ScopedThreadRef | null;
  readonly query: string;
  readonly waiting: string;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly cursor?: string;
  /** The day the page above ended on, whose heading already stands there. */
  readonly dayAbove?: string;
}

function EnvironmentApprovals(props: PageProps) {
  const { environmentId } = props;
  // Asked before the rights are known, it would be refused and not ask again.
  const allowed = useAtomValue(
    orchestrationEnvironment.approvalHistory.permissionAtom(environmentId),
  );
  const session = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  if (allowed) return <ApprovalPage {...props} />;
  return (
    <SideToolEmpty>
      {sessionDeniesScope(session, AuthOrchestrationReadScope)
        ? "This connection may not read threads here."
        : "Loading answered approvals…"}
    </SideToolEmpty>
  );
}

function ApprovalPage(props: PageProps) {
  const { environmentId, thread, query, waiting, cursor, dayAbove, onOpenThread } = props;
  const [older, setOlder] = useState(false);
  const now = minuteTickMs(useNowMinute());
  const page = useEnvironmentQuery(
    orchestrationEnvironment.approvalHistory({
      environmentId,
      input: {
        ...(thread === null ? {} : { threadId: thread.threadId }),
        ...(query.trim() === "" ? {} : { query: query.trim() }),
        ...(cursor === undefined ? {} : { cursor }),
      },
    }),
  );
  const listedFor = useRef(waiting);
  const { refresh } = page;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the server again once an approval has been answered elsewhere, which only the thread list reports
  useEffect(() => {
    if (listedFor.current === waiting) return;
    listedFor.current = waiting;
    if (cursor === undefined) refresh();
  }, [cursor, refresh, waiting]);
  if (page.data === null)
    return (
      <SideToolEmpty
        action={
          page.error === null ? null : (
            <Button size="xs" variant="outline" onClick={page.refresh}>
              Try again
            </Button>
          )
        }
      >
        {page.error ?? "Loading answered approvals…"}
      </SideToolEmpty>
    );
  const { approvals, nextCursor } = page.data;
  if (approvals.length === 0 && cursor === undefined)
    return (
      <SideToolEmpty>
        {query.trim() !== ""
          ? `No thread or kind of action matches “${query.trim()}”. Commands are not searched.`
          : thread === null
            ? "No approvals have been answered yet."
            : "No approvals have been answered in this thread or its helpers."}
      </SideToolEmpty>
    );
  const lastDay = approvals.at(-1);
  return (
    <>
      <ul className="divide-y divide-border">
        {approvals.map((approval, index) => {
          const above = index === 0 ? dayAbove : dayOf(approvals[index - 1]!.endedAt);
          return (
            <li key={approval.requestId}>
              {dayOf(approval.endedAt) === above ? null : (
                <h4 className="bg-muted/40 px-3 py-1 text-xs font-medium text-muted-foreground">
                  {dayLabel(approval.endedAt, now)}
                </h4>
              )}
              <ApprovalRow
                approval={approval}
                onOpen={() => {
                  const ref = { environmentId, threadId: approval.threadId };
                  onOpenThread(ref);
                  revealAnsweredApprovalInChat(scopedThreadKey(ref), approval);
                }}
              />
            </li>
          );
        })}
      </ul>
      {nextCursor === null ? null : older ? (
        <ApprovalPage
          {...props}
          cursor={nextCursor}
          {...(lastDay === undefined ? {} : { dayAbove: dayOf(lastDay.endedAt) })}
        />
      ) : (
        <div className="border-t border-border p-2 text-center">
          <Button size="xs" variant="ghost-muted" onClick={() => setOlder(true)}>
            Show older
          </Button>
        </div>
      )}
    </>
  );
}

function ApprovalRow({
  approval,
  onOpen,
}: {
  readonly approval: AnsweredApproval;
  readonly onOpen: () => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { label, variant } = OUTCOME[approval.outcome];
  const waited = formatElapsedDurationLabel(approval.askedAt, Date.parse(approval.endedAt));
  const kept = [
    approval.runtimeMode === undefined
      ? null
      : `${RUNTIME_MODE_LABELS[approval.runtimeMode]} at the time`,
    approval.answeredBy === undefined
      ? null
      : approval.answeredBy === "app"
        ? "Answered in the app"
        : "Answered by a program",
  ].filter((part) => part !== null);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-xs text-muted-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <Badge variant={variant} size="sm">
          {label}
        </Badge>
        <span className="text-sm text-foreground">{APPROVAL_KIND_LABEL[approval.kind]}</span>
        <span className="ml-auto">
          {formatShortTimestamp(approval.endedAt, timestampFormat)}
          {waited === "just now" ? null : `, waited ${waited}`}
        </span>
      </span>
      {approval.action === undefined ? null : (
        <code className="font-mono text-foreground wrap-anywhere">{approval.action}</code>
      )}
      <span className="wrap-anywhere">
        {approval.lead === undefined
          ? approval.threadTitle
          : `Helper “${approval.threadTitle}”, for “${approval.lead.title}”`}
      </span>
      <span className="wrap-anywhere">
        {approval.reason === undefined ? "The provider gave no reason." : `Why: ${approval.reason}`}
      </span>
      {kept.length === 0 ? null : <span>{kept.join(" · ")}</span>}
    </button>
  );
}
