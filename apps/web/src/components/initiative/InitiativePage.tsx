import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, Group, GroupId, ThreadId, GroupCommand } from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { isElectron } from "../../env";
import { connectedGroupReadStatesAtom, groupReadStateAtom } from "../../state/groups";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { useId, useState } from "react";
import { useProjects, useThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { GoalHistory } from "./GoalHistory";
import { GoalEditor, ThreadLink } from "./GoalRows";
import { InitiativeTrackerLinks } from "./InitiativeTrackerLinks";
import { GoalList } from "./GoalsStrip";
import { goalLinkedThreads, initiativeGoals, sameThread } from "./goals";
import {
  useCanEditGoals,
  useGoalMutation,
  useInitiativesEnabled,
  useLinkedThreadFamilies,
  useLiveShellEnvironments,
} from "./state";

const initiativeStatuses = [
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "done", label: "Done" },
];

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
      <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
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
  const mutation = useGoalMutation(environmentId);
  const [editing, setEditing] = useState(false);
  const status = initiative.status ?? "active";
  const [adding, setAdding] = useState(false);
  const [history, setHistory] = useState(false);
  const live = useLiveShellEnvironments();
  useLinkedThreadFamilies(goalLinkedThreads(projection, initiative), threads, live);
  const rows = initiativeGoals(projection, initiative, threads, live);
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
          {(!canEdit || status === "done") && (
            <span className="text-sm capitalize text-muted-foreground">{status}</span>
          )}
          {canEdit && (
            <>
              <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
                Edit initiative
              </Button>
              {status === "done" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={mutation.pending}
                  onClick={() =>
                    void mutation.change({
                      type: "group.set-status",
                      groupId: initiative.id,
                      status: "active",
                    })
                  }
                >
                  Reopen initiative
                </Button>
              ) : (
                <div className="w-fit">
                  <Select<string>
                    items={initiativeStatuses}
                    value={status}
                    disabled={mutation.pending}
                    onValueChange={(value) => {
                      if (value === "active" || value === "paused" || value === "done")
                        void mutation.change({
                          type: "group.set-status",
                          groupId: initiative.id,
                          status: value,
                        });
                    }}
                  >
                    <SelectTrigger size="xs" aria-label="Initiative status">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {initiativeStatuses.map(({ value, label }) => (
                        <SelectItem value={value} key={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              )}
            </>
          )}
        </div>
        {initiative.notes && <p className="whitespace-pre-wrap break-words">{initiative.notes}</p>}
        {lead && (
          <p className="text-sm">
            Lead · <ThreadLink thread={lead} title={leadTitle ?? "Open lead thread"} />
          </p>
        )}

        {mutation.error && <p role="alert">{mutation.error}</p>}
        {editing && canEdit && (
          <InitiativeEditor
            {...{ environmentId, initiative }}
            candidates={members.flatMap(({ member, shell }) =>
              member.relation === "member" &&
              shell &&
              shell.environmentId === environmentId &&
              shell.lineage.parentThreadId === null &&
              !shell.lineage.sideChat &&
              !shell.delegatedFrom
                ? [shell]
                : [],
            )}
            onClose={() => setEditing(false)}
          />
        )}
      </header>
      <InitiativeTrackerLinks {...{ environmentId, initiative }} />
      <section aria-labelledby="initiative-goals-title">
        <div className="flex items-center justify-between gap-2">
          <h2 id="initiative-goals-title" className="font-medium">
            Goals
          </h2>
          {canEdit && (
            <Button size="sm" onClick={() => setAdding(true)}>
              Add goal
            </Button>
          )}
        </div>
        <GoalList
          environmentId={environmentId}
          initiative={initiative}
          threads={threads}
          rows={rows}
          allRows={rows}
          onAdd={undefined}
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

function InitiativeEditor({
  environmentId,
  initiative,
  candidates,
  onClose,
}: {
  environmentId: EnvironmentId;
  initiative: Group;
  candidates: readonly EnvironmentThreadShell[];
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [initial] = useState(initiative);
  const [name, setName] = useState(initial.name);
  const [notes, setNotes] = useState(initial.notes);
  const [lead, setLead] = useState<ThreadId | null>(initial.leadThread?.threadId ?? null);
  const leadId = useId();
  const leadItems = [
    { value: "", label: "No lead" },
    ...candidates.map((thread) => ({ value: thread.id, label: thread.title })),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            const groupId = initiative.id;
            const commands: GroupCommand[] = [];
            if (name.trim() !== initial.name)
              commands.push({ type: "group.rename", groupId, name: name.trim() });
            if (notes !== initial.notes) commands.push({ type: "group.set-notes", groupId, notes });
            if (lead !== (initial.leadThread?.threadId ?? null))
              commands.push({ type: "group.set-lead", groupId, threadId: lead });
            if (commands.length === 0 || (await mutation.change(...commands))) onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit initiative</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <label className="grid gap-1.5 text-sm">
              Name
              <Input
                required
                maxLength={512}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              Objective
              <Textarea
                maxLength={2000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </label>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={leadId}>Lead thread</label>
              <Select<string>
                items={leadItems}
                value={lead ?? ""}
                onValueChange={(value) =>
                  setLead(candidates.find((thread) => thread.id === value)?.id ?? null)
                }
              >
                <SelectTrigger id={leadId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {leadItems.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {mutation.error && <p role="alert">{mutation.error}</p>}
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || !mutation.allowed || mutation.pending}>
              Save initiative
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
