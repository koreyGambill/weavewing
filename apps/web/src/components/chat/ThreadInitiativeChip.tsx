import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { CommandId, type GroupId, type ScopedThreadRef } from "@weave/contracts";
import { TargetIcon, PlusIcon, FolderIcon } from "lucide-react";

import { randomUUID } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { groupEnvironment, groupProjectionsAtom } from "../../state/groups";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

export function ThreadInitiativeChip({ thread }: { thread: ScopedThreadRef }) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const groups = useAtomValue(groupProjectionsAtom).get(thread.environmentId);
  const canEdit = useAtomValue(groupEnvironment.dispatch.permissionAtom(thread.environmentId));
  const dispatch = useAtomCommand(groupEnvironment.dispatch);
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
        {memberships.map((group) => {
          const parent = groups.groups.find((candidate) => candidate.id === group.parentId);
          const path = parent ? `${parent.name} / ${group.name}` : group.name;
          return group.kind === "initiative" && enabled ? (
            <MenuItem
              key={group.id}
              render={
                <Link
                  to="/initiatives/$groupId"
                  params={{ groupId: group.id }}
                  search={{ initiativeEnvironment: thread.environmentId }}
                />
              }
              nativeButton={false}
            >
              {path}
            </MenuItem>
          ) : (
            <MenuItem key={group.id} disabled>
              {path}
            </MenuItem>
          );
        })}
        {memberships.length > 0 && (canEdit || available.length > 0) ? <MenuSeparator /> : null}
        {available.map((group) => (
          <MenuItem key={group.id} onClick={() => edit("membership.add", group.id)}>
            <PlusIcon aria-hidden />
            Add to {group.name}
          </MenuItem>
        ))}
        {canEdit
          ? memberships.map((group) => (
              <MenuItem
                key={`remove:${group.id}`}
                onClick={() => edit("membership.remove", group.id)}
              >
                Remove from {group.name}
              </MenuItem>
            ))
          : null}
      </MenuPopup>
    </Menu>
  );
}
