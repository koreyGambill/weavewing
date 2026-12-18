import { scopedThreadKey } from "@weave/client-runtime/environment";
import { goalInitiative } from "@weave/client-runtime/goals";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";

import { openInitiative } from "../components/initiative/openInitiative";
import { useGroupProjection, useInitiativesEnabled } from "../components/initiative/state";
import { openWaitingTile } from "../components/questions/openThreadQuestions";
import { revealQuestionInChat } from "../components/questions/questionReveal";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { threadWorkspaceGet } from "../state/threadWorkspace";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { threadTickets } from "../threadTickets";

export function ContextSources({
  threadRef,
  active,
}: {
  threadRef: ScopedThreadRef;
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="border-t border-border pt-2 text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer rounded-sm py-1 font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Sources
      </summary>
      {open && active && <SourceList threadRef={threadRef} />}
    </details>
  );
}

function SourceList({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    readable ? threadWorkspaceGet({ environmentId, input: { threadId } }) : null,
  );
  const groupsEnabled = useInitiativesEnabled();
  const groupQuery = useGroupProjection(readable ? environmentId : null);
  const workspace =
    readable && !query.error && query.data?.threadId === threadId ? query.data : null;
  const projection = readable && groupsEnabled && !groupQuery.error ? groupQuery.data : null;
  const key = scopedThreadKey(threadRef);
  const attached = new Map(
    projection?.memberships
      .filter((link) => scopedThreadKey(link.thread) === key)
      .map((link) => [link.groupId, link]),
  );
  const linked = (projection?.groups ?? []).filter(
    (group) =>
      group.homeProject.environmentId === environmentId &&
      (attached.has(group.id) || (group.leadThread && scopedThreadKey(group.leadThread) === key)),
  );
  const tickets = threadTickets(workspace?.items ?? [], []);
  const groupTickets = linked.flatMap((group) =>
    group.trackerLinks.filter((link) => link.target === "ticket").map((link) => ({ group, link })),
  );
  const hasSources =
    linked.length ||
    tickets.length ||
    groupTickets.length ||
    workspace?.artifacts.length ||
    workspace?.questions.length;
  return (
    <div className="space-y-2 pt-1">
      {!workspace && (
        <p role="status" className="text-muted-foreground">
          {readable && query.isPending ? "Loading saved sources…" : "Saved sources unavailable."}
        </p>
      )}
      {!projection && (
        <p role="status" className="text-muted-foreground">
          {readable && groupsEnabled && groupQuery.isPending
            ? "Loading linked goals…"
            : "Linked goals unavailable."}
        </p>
      )}
      {!hasSources && workspace && projection && (
        <p className="text-muted-foreground">No sources linked to this thread.</p>
      )}
      {projection && linked.length > 0 && (
        <SourceGroup label="Goals and groups">
          {linked.map((group) => {
            const initiative =
              group.kind === "initiative" ? group : goalInitiative(projection.groups, group);
            const link = attached.get(group.id);
            return (
              <li key={group.id}>
                <SourceName
                  onOpen={
                    initiative ? () => openInitiative(environmentId, initiative.id) : undefined
                  }
                >
                  {group.name}
                </SourceName>
                <p className="text-muted-foreground">
                  {group.kind[0]?.toUpperCase()}
                  {group.kind.slice(1)}
                  {group.status ? ` · ${group.status.replaceAll("_", " ")}` : ""}
                  {link
                    ? ` · ${link.relation === "watches" ? "Watch added" : "Linked"} by ${link.addedBy.kind === "user" ? "a person" : "a thread"}`
                    : " · Lead thread"}
                </p>
              </li>
            );
          })}
        </SourceGroup>
      )}
      {(tickets.length > 0 || groupTickets.length > 0) && (
        <SourceGroup label="Tickets">
          {groupTickets.map(({ group, link }) => (
            <li key={`${group.id}:${link.id}`}>
              <span>{link.title ? `${link.key} · ${link.title}` : link.key}</span>
              <p className="text-muted-foreground">
                {group.name} · {link.tracker}
              </p>
            </li>
          ))}
          {tickets.map((ticket) => (
            <li key={ticket.key}>
              <SourceName
                onOpen={() =>
                  useThreadContextSidebarStore.getState().show("links", {
                    section: "links:links",
                    thread: threadRef,
                  })
                }
              >
                {ticket.key}
              </SourceName>
              <p className="text-muted-foreground">Thread link</p>
            </li>
          ))}
        </SourceGroup>
      )}
      {workspace && workspace.artifacts.length > 0 && (
        <SourceGroup label="Artifacts">
          {workspace.artifacts.map((artifact) => (
            <li key={artifact.id}>
              <SourceName
                onOpen={() =>
                  useThreadContextSidebarStore.getState().show("links", {
                    section: "links:artifacts",
                    artifactId: artifact.id,
                    thread: threadRef,
                  })
                }
              >
                {artifact.title}
              </SourceName>
              <p className="text-muted-foreground">
                {artifact.versions.length
                  ? artifact.versions.map(({ version }) => `v${version}`).join(", ")
                  : "Version unavailable"}
              </p>
            </li>
          ))}
        </SourceGroup>
      )}
      {workspace && workspace.questions.length > 0 && (
        <SourceGroup label="Questions">
          {workspace.questions.map((question) => {
            const goal = linked.find((group) => group.id === question.targetGroupId);
            return (
              <li key={question.id}>
                <SourceName
                  onOpen={() =>
                    revealQuestionInChat(key, question.id, () => openWaitingTile(threadRef))
                  }
                >
                  {question.id} · {question.prompt}
                </SourceName>
                <p className="text-muted-foreground">
                  {question.state}
                  {goal ? ` · ${goal.name}` : ""}
                  {question.answeredBy
                    ? ` · Answered by ${question.answeredBy === "user" ? "a person" : "an agent"}`
                    : ""}
                </p>
              </li>
            );
          })}
        </SourceGroup>
      )}
    </div>
  );
}

function SourceGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="min-w-0 wrap-anywhere">
      <h3 className="font-medium">{label}</h3>
      <ul className="space-y-1.5 pt-1">{children}</ul>
    </section>
  );
}

function SourceName({
  children,
  onOpen,
}: {
  children: ReactNode;
  onOpen?: (() => void) | undefined;
}) {
  return onOpen ? (
    <button
      type="button"
      className="max-w-full min-h-6 rounded-sm text-left underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
      onClick={onOpen}
    >
      {children}
    </button>
  ) : (
    <span>{children}</span>
  );
}
