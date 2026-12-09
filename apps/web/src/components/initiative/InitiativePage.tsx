import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, GroupId } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { isElectron } from "../../env";
import { connectedGroupReadStatesAtom, groupReadStateAtom } from "../../state/groups";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useProjects, useThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { GoalHistory } from "./GoalHistory";
import { GoalEditor, ThreadLink, TrackerLinks } from "./GoalRows";
import { GoalList } from "./GoalsStrip";
import { initiativeGoals, sameThread } from "./goals";
import { useCanEditGoals, useInitiativesEnabled } from "./state";

const noConnections = Atom.make<never[]>([]);

export function InitiativePage({
  groupId,
  environmentId,
  add,
  onCloseAdd,
}: {
  groupId: GroupId | null;
  environmentId: EnvironmentId | undefined;
  add: boolean;
  onCloseAdd: () => void;
}) {
  const enabled = useInitiativesEnabled();
  const explicit = useAtomValue(
    groupReadStateAtom(enabled && groupId ? (environmentId ?? null) : null),
  );
  const connected = useAtomValue(
    enabled && groupId && !environmentId ? connectedGroupReadStatesAtom : noConnections,
  );
  const candidates = environmentId ? [{ environmentId, state: explicit }] : connected;
  const match = candidates.flatMap(({ environmentId: id, state }) => {
    if (state.kind !== "readable") return [];
    const projection = AsyncResult.getOrElse(state.result, () => null);
    const initiative = projection?.groups.find(
      (group) => group.kind === "initiative" && group.id === groupId,
    );
    return projection && initiative ? [{ environmentId: id, projection, initiative }] : [];
  })[0];
  const loading =
    candidates.length === 0 ||
    candidates.some(
      ({ state }) =>
        state.kind === "loading" || (state.kind === "readable" && state.result._tag === "Initial"),
    );
  const readable = candidates.some(({ state }) => state.kind === "readable");
  const failed = candidates.some(
    ({ state }) => state.kind === "readable" && state.result._tag === "Failure",
  );
  const message = !enabled
    ? "Initiatives are turned off."
    : !groupId
      ? "Initiative not found."
      : loading
        ? "Loading initiative…"
        : !readable
          ? "You need read access to view this initiative."
          : failed
            ? "Could not load the initiative."
            : "Initiative not found.";

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="min-w-0 break-words text-lg font-semibold">
          {match?.initiative.name ?? "Initiative"}
        </h1>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        {match ? (
          <InitiativeContent
            key={`${match.environmentId}:${match.initiative.id}`}
            {...match}
            {...{ add, onCloseAdd }}
          />
        ) : (
          <p role="status" className="mx-auto max-w-4xl px-4 py-6 text-sm text-muted-foreground">
            {message}
          </p>
        )}
      </div>
    </SidebarInset>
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
