import type { EnvironmentId, GroupId } from "@weave/contracts";
import { useState } from "react";
import { useProjects, useThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { GoalHistory } from "./GoalHistory";
import { GoalEditor, ThreadLink, TrackerLinks } from "./GoalRows";
import { GoalList } from "./GoalsStrip";
import { initiativeGoals, sameThread } from "./goals";
import { useCanEditGoals, useGroupProjection } from "./state";

export function InitiativePage({
  groupId,
  environmentId,
  add,
  onCloseAdd,
}: {
  groupId: GroupId;
  environmentId: EnvironmentId | undefined;
  add: boolean;
  onCloseAdd: () => void;
}) {
  const environments = useConnectedEnvironmentIds();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-auto">
      {(environmentId ? [environmentId] : environments).map((id) => (
        <InitiativeInEnvironment key={id} environmentId={id} {...{ groupId, add, onCloseAdd }} />
      ))}
    </SidebarInset>
  );
}

function InitiativeInEnvironment({
  environmentId,
  groupId,
  add,
  onCloseAdd,
}: {
  environmentId: EnvironmentId;
  groupId: GroupId;
  add: boolean;
  onCloseAdd: () => void;
}) {
  const { data } = useGroupProjection(environmentId);
  const initiative = data?.groups.find(
    (group) => group.kind === "initiative" && group.id === groupId,
  );
  if (!data || !initiative) return null;
  return (
    <InitiativeContent
      key={initiative.id}
      environmentId={environmentId}
      projection={data}
      initiative={initiative}
      {...{ add, onCloseAdd }}
    />
  );
}

function InitiativeContent({
  environmentId,
  initiative,
  projection,
  add,
  onCloseAdd,
}: {
  environmentId: EnvironmentId;
  initiative: Parameters<typeof initiativeGoals>[1];
  projection: Parameters<typeof initiativeGoals>[0];
  add: boolean;
  onCloseAdd: () => void;
}) {
  const threads = useThreadShells();
  const projects = useProjects();
  const canEdit = useCanEditGoals(environmentId);
  const [adding, setAdding] = useState(false);
  const [history, setHistory] = useState(false);
  const rows = initiativeGoals(projection, initiative, threads);
  const members = projection.memberships
    .filter((member) => member.groupId === initiative.id)
    .toSorted((a, b) => a.order - b.order)
    .map((member) => ({
      member,
      shell: threads.find((thread) =>
        sameThread(member.thread, { environmentId: thread.environmentId, threadId: thread.id }),
      ),
    }));
  const projectsToMembers = new Map<(typeof projects)[number] | undefined, typeof members>();
  for (const member of members) {
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === member.shell?.environmentId &&
        candidate.id === member.shell.projectId,
    );
    const existing = projectsToMembers.get(project);
    if (existing) existing.push(member);
    else projectsToMembers.set(project, [member]);
  }
  const lead = initiative.leadThread;
  const leadTitle =
    lead &&
    threads.find((thread) =>
      sameThread(lead, { environmentId: thread.environmentId, threadId: thread.id }),
    )?.title;
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="break-words text-xl font-semibold">{initiative.name}</h1>
          <span className="text-sm capitalize text-muted-foreground">
            {initiative.status ?? "active"}
          </span>
        </div>
        {initiative.notes && <p className="whitespace-pre-wrap break-words">{initiative.notes}</p>}
        {lead && (
          <p className="text-sm">
            Lead · <ThreadLink thread={lead} title={leadTitle ?? "Open lead thread"} />
          </p>
        )}
        <TrackerLinks links={initiative.trackerLinks} />
      </header>
      <section aria-labelledby="initiative-goals-title">
        <h2 id="initiative-goals-title" className="font-medium">
          Goals
        </h2>
        <GoalList
          environmentId={environmentId}
          initiative={initiative}
          threads={threads}
          rows={rows}
          allRows={rows}
          onAdd={canEdit ? () => setAdding(true) : undefined}
        />
      </section>
      <section aria-labelledby="initiative-threads-title">
        <h2 id="initiative-threads-title" className="font-medium">
          Threads
        </h2>
        {members.length === 0 && (
          <p className="text-sm text-muted-foreground">No member threads.</p>
        )}
        {[...projectsToMembers].map(([project, projectMembers]) => (
          <div
            className="mt-2"
            key={project ? `${project.environmentId}:${project.id}` : "unavailable"}
          >
            <h3 className="text-xs text-muted-foreground">
              {project?.title ?? "Project unavailable"}
            </h3>
            <ul className="space-y-1 text-sm">
              {projectMembers.map(({ member, shell }) => (
                <li key={member.id}>
                  <ThreadLink thread={member.thread} title={shell?.title ?? "Open thread"} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <section aria-label="Initiative history">
        <Button
          size="sm"
          variant="outline"
          aria-expanded={history}
          onClick={() => setHistory(!history)}
        >
          History
        </Button>
        {history && (
          <GoalHistory
            environmentId={environmentId}
            initiativeId={initiative.id}
            threads={threads}
          />
        )}
      </section>
      {(adding || add) && canEdit && (
        <GoalEditor
          environmentId={environmentId}
          initiative={initiative}
          onClose={() => {
            setAdding(false);
            if (add) onCloseAdd();
          }}
        />
      )}
    </div>
  );
}
