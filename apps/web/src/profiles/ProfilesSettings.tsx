import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type KeybindingCommand,
  PROFILE_NAME_MAX_LENGTH,
  PROFILES_LIMIT,
  type Profile,
  type ProfileId,
} from "@weave/contracts";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { SettingsPageContainer, SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Kbd } from "../components/ui/kbd";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { useVisibleThreadShells } from "../state/entities";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerKeybindingsAtom } from "../state/server";
import { CreateProfileDialog } from "./CreateProfileDialog";
import { LookPicker } from "./LookPicker";
import { profilesUpdate, useProfilesUpdate } from "./profileCommands";
import { useProfiles } from "./profiles";
import { homeOf } from "./profiles.logic";

/** Creates, names and orders the user's profiles, which only this computer's server knows. */
export function ProfilesSettings() {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  return (
    <SettingsPageContainer>
      {environmentId === null ? null : <Profiles environmentId={environmentId} />}
      <p className="px-3 text-xs leading-relaxed text-muted-foreground sm:px-4">
        Profiles sort your work and keep agents to their own threads and arcs. They are not a lock:
        an agent that may run commands can read every file on this computer, reach your other
        profiles and change these settings. The built-in browser is signed in to the same websites
        in every profile, also for agents that may use it. The phone shows everything.
      </p>
    </SettingsPageContainer>
  );
}

function Profiles({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { profiles } = useProfiles();
  const [isCreating, setIsCreating] = useState(false);
  const canEdit = useAtomValue(profilesUpdate.permissionAtom(environmentId));
  return (
    <>
      {profiles.length === 0 ? (
        <SettingsSection title="Profiles">
          <div className="flex flex-wrap items-center gap-4 px-4 py-5">
            <div className="min-w-56 flex-1 space-y-1">
              <h3 className="text-sm font-medium">Keep Work and Personal apart</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Each profile has its own threads, arcs, automations and Notes page. One click
                switches between them. Agents only see the threads of their own profile.
              </p>
            </div>
            <Button size="sm" disabled={!canEdit} onClick={() => setIsCreating(true)}>
              Create a profile
            </Button>
          </div>
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Your profiles"
          headerAction={
            <Button
              size="xs"
              variant="outline"
              disabled={!canEdit || profiles.length >= PROFILES_LIMIT}
              onClick={() => setIsCreating(true)}
            >
              <PlusIcon />
              New profile
            </Button>
          }
        >
          <ProfileRows environmentId={environmentId} profiles={profiles} canEdit={canEdit} />
        </SettingsSection>
      )}
      {canEdit ? null : (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          The settings permission is required to change profiles.
        </p>
      )}
      {isCreating ? (
        <CreateProfileDialog environmentId={environmentId} onClose={() => setIsCreating(false)} />
      ) : null}
    </>
  );
}

function ProfileRows(props: {
  readonly environmentId: EnvironmentId;
  readonly profiles: ReadonlyArray<Profile>;
  readonly canEdit: boolean;
}) {
  const { profiles } = props;
  const { update, problem } = useProfilesUpdate(props.environmentId);
  // The new order shows at once, until the server's list says the same or something else.
  const [moved, setMoved] = useState<{
    readonly from: ReadonlyArray<Profile>;
    readonly ids: ReadonlyArray<ProfileId>;
  } | null>(null);
  const shown =
    moved?.from === profiles
      ? moved.ids.flatMap((id) => profiles.find((profile) => profile.id === id) ?? [])
      : profiles;
  const threads = useVisibleThreadShells();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = async (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || to >= shown.length) return;
    const ids = arrayMove(
      shown.map(({ id }) => id),
      from,
      to,
    );
    setMoved({ from: profiles, ids });
    if ((await update({ _tag: "order", ids })) === null) setMoved(null);
  };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    const place = (id: unknown) => shown.findIndex((profile) => profile.id === id);
    if (over !== null) void move(place(active.id), place(over.id));
  };
  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={shown.map(({ id }) => id)}
          strategy={verticalListSortingStrategy}
          disabled={!props.canEdit}
        >
          <ol aria-label="Profiles" className="divide-y divide-border/60">
            {shown.map((profile, index) => (
              <ProfileRow
                key={profile.id}
                environmentId={props.environmentId}
                profile={profile}
                place={index}
                count={shown.length}
                threads={threads.filter((thread) => homeOf(thread, profiles) === profile).length}
                canEdit={props.canEdit}
                onMove={(steps) => void move(index, index + steps)}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      {problem === null ? null : <Problem>{problem}</Problem>}
    </>
  );
}

const Problem = ({ children }: { readonly children: string }) => (
  <p role="alert" className="px-4 py-2 text-xs text-destructive">
    {children}
  </p>
);

function ProfileRow(props: {
  readonly environmentId: EnvironmentId;
  readonly profile: Profile;
  readonly place: number;
  readonly count: number;
  readonly threads: number;
  readonly canEdit: boolean;
  readonly onMove: (steps: number) => void;
}) {
  const { profile, place, canEdit } = props;
  const { update, problem, isPending, clearProblem } = useProfilesUpdate(props.environmentId);
  const [name, setName] = useState<string | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(
    keybindings,
    `profile.open.${place + 1}` as KeybindingCommand,
    navigator.platform,
  );
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: profile.id });
  const stop = () => {
    setName(null);
    clearProblem();
  };
  const rename = async () => {
    const next = name?.trim() ?? "";
    if (next === "" || next === profile.name) return stop();
    if ((await update({ _tag: "edit", id: profile.id, name: next })) !== null) setName(null);
  };
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "relative z-10 rounded-lg bg-background shadow-md")}
    >
      <div className="group/profile flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <span
          ref={setActivatorNodeRef}
          {...(canEdit ? listeners : {})}
          aria-hidden
          className="flex cursor-grab touch-none text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
        >
          <GripVerticalIcon className="size-4" />
        </span>
        <LookPicker
          of={profile.name}
          look={profile}
          disabled={!canEdit}
          onChange={(change) => void update({ _tag: "edit", id: profile.id, ...change })}
        />
        {name === null ? (
          <>
            <div className="min-w-32 flex-1">
              <p className="truncate text-sm font-medium">{profile.name}</p>
              <p className="text-xs text-muted-foreground">
                {props.threads} {props.threads === 1 ? "thread" : "threads"}
              </p>
            </div>
            {shortcut ? <Kbd>{shortcut}</Kbd> : null}
            <Button
              size="xs"
              variant="ghost"
              disabled={!canEdit}
              onClick={() => setName(profile.name)}
            >
              Rename
            </Button>
            <span className="flex opacity-0 group-hover/profile:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canEdit || place === 0}
                aria-label={`Move ${profile.name} up`}
                onClick={() => props.onMove(-1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canEdit || place === props.count - 1}
                aria-label={`Move ${profile.name} down`}
                onClick={() => props.onMove(1)}
              >
                <ArrowDownIcon />
              </Button>
            </span>
          </>
        ) : (
          <form
            className="flex min-w-48 flex-1 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void rename();
            }}
          >
            <Input
              autoFocus
              aria-label={`New name for ${profile.name}`}
              aria-invalid={problem !== null}
              maxLength={PROFILE_NAME_MAX_LENGTH}
              value={name}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                // Escape would close Settings too.
                event.preventDefault();
                event.stopPropagation();
                stop();
              }}
            />
            <Button type="button" size="xs" variant="outline" onClick={stop}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={isPending || name.trim() === ""}>
              Save
            </Button>
          </form>
        )}
      </div>
      {problem === null ? null : <Problem>{problem}</Problem>}
    </li>
  );
}
