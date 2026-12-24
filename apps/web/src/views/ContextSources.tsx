import { scopedThreadKey } from "@weave/client-runtime/environment";
import { goalInitiative } from "@weave/client-runtime/goals";
import { questionCorrectionChains } from "@weave/client-runtime/state/thread-questions";
import { systemActorLabel, type ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";

import { openInitiative } from "../components/initiative/openInitiative";
import { useGroupProjection, useInitiativesEnabled } from "../components/initiative/state";
import { openWaitingTile } from "../components/questions/openThreadQuestions";
import { revealQuestionInChat } from "../components/questions/questionReveal";
import { useBriefWorkspace } from "../state/useBriefWorkspace";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { threadTickets } from "../threadTickets";

const KIND_LABEL = { goal: "Goal", initiative: "Arc", group: "Thread folder" } as const;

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
  const { readable, query } = useBriefWorkspace(threadRef);
  const groupsEnabled = useInitiativesEnabled();
  const groupQuery = useGroupProjection(readable && groupsEnabled ? environmentId : null);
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
  const tickets = new Map(
    threadTickets(workspace?.items ?? [], []).map(({ key }) => [
      key,
      { title: undefined as string | undefined, threadLink: true, sources: new Set<string>() },
    ]),
  );
  for (const group of linked) {
    for (const link of group.trackerLinks) {
      if (link.target !== "ticket") continue;
      const ticket = tickets.get(link.key) ?? {
        title: link.title,
        threadLink: false,
        sources: new Set<string>(),
      };
      if (ticket.title === undefined) ticket.title = link.title;
      ticket.sources.add(`${group.name} · ${link.tracker}`);
      tickets.set(link.key, ticket);
    }
  }
  const corrections = questionCorrectionChains(workspace?.questions ?? []);
  const hasSources =
    linked.length || tickets.size || workspace?.artifacts.length || workspace?.questions.length;
  return (
    <div className="space-y-2 pt-1">
      {!workspace && (
        <p role="status" className="text-muted-foreground">
          {readable && query.isPending ? "Loading saved sources…" : "Saved sources unavailable."}
        </p>
      )}
      {groupsEnabled && !projection && (
        <p role="status" className="text-muted-foreground">
          {readable && groupQuery.isPending ? "Loading linked goals…" : "Linked goals unavailable."}
        </p>
      )}
      {!hasSources && workspace && (!groupsEnabled || projection) && (
        <p className="text-muted-foreground">No sources linked to this thread.</p>
      )}
      {projection && linked.length > 0 && (
        <SourceGroup label="Goals, arcs and thread folders">
          {linked.map((group) => {
            const initiative =
              group.kind === "initiative" ? group : goalInitiative(projection.groups, group);
            const link = attached.get(group.id);
            return (
              <li key={group.id}>
                <SourceName
                  onOpen={
                    initiative
                      ? () =>
                          openInitiative(environmentId, initiative.id, {
                            goalId: group === initiative ? null : group.id,
                          })
                      : undefined
                  }
                >
                  {group.name}
                </SourceName>
                <p className="text-muted-foreground">
                  {KIND_LABEL[group.kind]}
                  {group.status ? ` · ${group.status.replaceAll("_", " ")}` : ""}
                  {group.leadThread && scopedThreadKey(group.leadThread) === key
                    ? " · Lead thread"
                    : link
                      ? ` · ${link.relation === "watches" ? "Watch added" : "Linked"} by ${link.addedBy.kind === "user" ? "a person" : link.addedBy.kind === "thread" ? "a thread" : systemActorLabel(link.addedBy, "the transfer")}`
                      : ""}
                </p>
              </li>
            );
          })}
        </SourceGroup>
      )}
      {tickets.size > 0 && (
        <SourceGroup label="Tickets">
          {[...tickets].map(([ticketKey, ticket]) => (
            <li key={ticketKey}>
              <SourceName
                onOpen={
                  ticket.threadLink
                    ? () =>
                        useThreadContextSidebarStore.getState().show("links", {
                          section: "links:links",
                          thread: threadRef,
                        })
                    : undefined
                }
              >
                {ticket.title ? `${ticketKey} · ${ticket.title}` : ticketKey}
              </SourceName>
              {ticket.threadLink && <p className="text-muted-foreground">Thread link</p>}
              {[...ticket.sources].map((source) => (
                <p key={source} className="text-muted-foreground">
                  {source}
                </p>
              ))}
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
          {workspace.questions.map((original) => {
            const correction = corrections.get(original.id);
            if (correction !== undefined && correction.prior[0]?.id !== original.id) return null;
            const question = correction?.latest ?? original;
            const goal = linked.find((group) => group.id === question.targetGroupId);
            return (
              <li key={original.id}>
                <SourceName
                  onOpen={() =>
                    revealQuestionInChat(key, original.id, () => openWaitingTile(threadRef))
                  }
                >
                  {original.id} · {question.prompt}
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
