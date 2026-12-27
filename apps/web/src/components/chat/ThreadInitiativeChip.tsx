import { openInitiative } from "../initiative/openInitiative";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { goalInitiative } from "@weave/client-runtime/goals";
import { CommandId, type GroupId, type ScopedThreadRef } from "@weave/contracts";
import { TargetIcon, PlusIcon, FolderIcon, XIcon } from "lucide-react";

import { randomUUID } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { groupEnvironment, groupProjectionsAtom } from "../../state/groups";
import { useGroupMutation } from "../sidebar/useGroupMutation";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ThreadInitiativeChip({ thread }: { thread: ScopedThreadRef }) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const groups = useAtomValue(groupProjectionsAtom).get(thread.environmentId);
  const canEdit = useAtomValue(groupEnvironment.dispatch.permissionAtom(thread.environmentId));
  const dispatch = useGroupMutation();
  if (groups === undefined) return null;

  const memberIds = new Set(
    groups.memberships
      .filter(
        (entry) =>
          entry.relation === "member" && scopedThreadKey(entry.thread) === scopedThreadKey(thread),
      )
      .map((entry) => entry.groupId),
  );
  const memberships = groups.groups.filter(
    (group) => memberIds.has(group.id) && group.kind !== "goal",
  );
  // A goal's thread works for the arc the goal is in, also without being added to the arc itself.
  const goals = enabled
    ? groups.groups.flatMap((goal) => {
        const arc =
          goal.kind === "goal" && memberIds.has(goal.id)
            ? goalInitiative(groups.groups, goal)
            : undefined;
        return arc && !memberIds.has(arc.id) ? [{ goal, arc }] : [];
      })
    : [];
  const goalArcIds = new Set(goals.map(({ arc }) => arc.id));
  const available =
    enabled && canEdit
      ? groups.groups.filter(
          (group) =>
            group.kind === "initiative" &&
            group.status !== "done" &&
            !memberIds.has(group.id) &&
            !goalArcIds.has(group.id),
        )
      : [];
  const first =
    (enabled ? memberships.find((group) => group.kind === "initiative") : undefined) ??
    goals[0]?.arc ??
    memberships[0];
  const places = memberships.length + goalArcIds.size;
  const firstIsInitiative = enabled && first?.kind === "initiative";
  if (!first && available.length === 0) return null;

  function edit(type: "membership.add" | "membership.remove", groupId: GroupId) {
    void dispatch({
      environmentId: thread.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        commands: [{ type, groupId, threadId: thread.threadId }],
      },
    });
  }

  return (
    <Menu>
      <MenuTrigger
        aria-label={first ? `${first.name}${places > 1 ? ` +${places - 1}` : ""}` : "Add to an arc"}
        render={<Button size="xs" variant="ghost-muted" />}
      >
        {firstIsInitiative ? (
          <TargetIcon aria-hidden />
        ) : first ? (
          <FolderIcon aria-hidden />
        ) : (
          <PlusIcon aria-hidden />
        )}
        <span className="hidden max-w-36 truncate min-[600px]:inline">
          {first?.name ?? "Add to an arc"}
        </span>
        {places > 1 ? <span>+{places - 1}</span> : null}
      </MenuTrigger>
      <MenuPopup align="start">
        {memberships.length > 0 && (
          <MenuGroup>
            <MenuGroupLabel>{firstIsInitiative ? "Arcs" : "Thread folders"}</MenuGroupLabel>
            {memberships.map((group) => {
              const parent = groups.groups.find((candidate) => candidate.id === group.parentId);
              const path = parent ? `${parent.name} / ${group.name}` : group.name;
              const removeLabel = `Remove from ${group.name}`;
              return (
                <div key={group.id} className="group/membership flex min-w-0 items-center">
                  <MenuItem
                    className="min-w-0 flex-1"
                    onClick={() => openInitiative(thread.environmentId, group.id)}
                    disabled={group.kind !== "initiative" || !enabled}
                  >
                    <MenuItemLabel title={path}>{path}</MenuItemLabel>
                  </MenuItem>
                  {canEdit && (
                    <div className="pointer-events-none shrink-0 opacity-0 group-hover/membership:pointer-events-auto group-hover/membership:opacity-100 group-focus-within/membership:pointer-events-auto group-focus-within/membership:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <MenuItem
                              variant="icon"
                              aria-label={removeLabel}
                              onClick={() => edit("membership.remove", group.id)}
                            />
                          }
                        >
                          <XIcon aria-hidden />
                        </TooltipTrigger>
                        <TooltipPopup side="right">{removeLabel}</TooltipPopup>
                      </Tooltip>
                    </div>
                  )}
                </div>
              );
            })}
          </MenuGroup>
        )}
        {goals.length > 0 && (
          <MenuGroup>
            <MenuGroupLabel>{goals.length === 1 ? "Goal" : "Goals"}</MenuGroupLabel>
            {goals.map(({ goal, arc }) => (
              <MenuItem
                key={goal.id}
                onClick={() => openInitiative(thread.environmentId, arc.id, { goalId: goal.id })}
              >
                <MenuItemLabel title={`${arc.name} / ${goal.name}`}>
                  {arc.name} / {goal.name}
                </MenuItemLabel>
              </MenuItem>
            ))}
          </MenuGroup>
        )}
        {places > 0 && available.length > 0 && <MenuSeparator />}
        {available.map((group) => (
          <MenuItem key={group.id} onClick={() => edit("membership.add", group.id)}>
            <PlusIcon aria-hidden />
            Add to {group.name}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
