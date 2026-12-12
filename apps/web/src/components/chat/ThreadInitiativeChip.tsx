import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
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
  const available =
    enabled && canEdit
      ? groups.groups.filter(
          (group) =>
            group.kind === "initiative" && group.status !== "done" && !memberIds.has(group.id),
        )
      : [];
  const first =
    (enabled ? memberships.find((group) => group.kind === "initiative") : undefined) ??
    memberships[0];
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
        aria-label={
          first
            ? `${first.name}${memberships.length > 1 ? ` +${memberships.length - 1}` : ""}`
            : "Add to initiative"
        }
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
          {first?.name ?? "Add to initiative"}
        </span>
        {memberships.length > 1 ? <span>+{memberships.length - 1}</span> : null}
      </MenuTrigger>
      <MenuPopup align="start">
        {memberships.length > 0 && (
          <MenuGroup>
            <MenuGroupLabel>{firstIsInitiative ? "Initiatives" : "Groups"}</MenuGroupLabel>
            {memberships.map((group) => {
              const parent = groups.groups.find((candidate) => candidate.id === group.parentId);
              const path = parent ? `${parent.name} / ${group.name}` : group.name;
              const removeLabel = `Remove from ${group.name}`;
              return (
                <div key={group.id} className="group/membership flex min-w-0 items-center">
                  <MenuItem
                    className="min-w-0 flex-1"
                    render={
                      group.kind === "initiative" && enabled ? (
                        <Link
                          to="/initiatives/$groupId"
                          params={{ groupId: group.id }}
                          search={{ initiativeEnvironment: thread.environmentId }}
                        />
                      ) : undefined
                    }
                    nativeButton={false}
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
        {memberships.length > 0 && available.length > 0 && <MenuSeparator />}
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
