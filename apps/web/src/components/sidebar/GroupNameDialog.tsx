import { OnlyIn } from "../../profiles/OnlyIn";
import { useOnlyProfileOn } from "../../profiles/otherComputers";
import { homeForNew } from "../../profiles/profiles";
import { useAtomValue } from "@effect/atom-react";
import { CommandId, GroupId, type ScopedProjectRef, type ThreadId } from "@weave/contracts";
import { useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";

import { useSidebarList } from "../../hooks/useSidebarList";
import { groupEnvironment } from "../../state/groups";
import { useGroupMutation } from "./useGroupMutation";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";

export interface GroupCreationTarget {
  readonly kind: "group" | "initiative";
  readonly project: ScopedProjectRef;
  /** A thread to put in it. */
  readonly threadId?: ThreadId;
  /** An arc to put in it. */
  readonly arcId?: GroupId;
}

export function GroupNameDialog(props: { target: GroupCreationTarget; onClose: () => void }) {
  const { kind, project, threadId, arcId } = props.target;
  const noun = kind === "group" ? "folder" : "arc";
  const onlyIn = useOnlyProfileOn()(project.environmentId);
  const permitted = useAtomValue(groupEnvironment.dispatch.permissionAtom(project.environmentId));
  const canCreate = permitted && onlyIn === null;
  const dispatch = useGroupMutation(`Could not create ${noun}`);
  const { list, choose } = useSidebarList();
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmedName = name.trim();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>New {noun}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="flex gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canCreate || !trimmedName || saving) return;
              setSaving(true);
              const groupId = GroupId.make(randomUUID());
              const result = await dispatch({
                environmentId: project.environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  commands: [
                    {
                      type: "group.create",
                      groupId,
                      homeProjectId: project.projectId,
                      ...homeForNew(project.environmentId),
                      kind,
                      name: trimmedName,
                    },
                    ...(threadId === undefined
                      ? []
                      : [{ type: "membership.add" as const, groupId, threadId }]),
                    ...(arcId === undefined
                      ? []
                      : [
                          {
                            type: "group.move" as const,
                            groupId: arcId,
                            parentId: groupId,
                            order: 0,
                          },
                        ]),
                  ],
                },
              });
              setSaving(false);
              if (result._tag !== "Success") return;
              // A new folder made while folders are hidden would otherwise never appear.
              if (kind === "group" && !list.folders) choose({ folders: true });
              props.onClose();
            }}
          >
            <Input
              ref={inputRef}
              aria-label={kind === "group" ? "Folder name" : "Arc name"}
              value={name}
              readOnly={saving}
              maxLength={MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button type="submit" disabled={!canCreate || !trimmedName || saving}>
              Create
            </Button>
          </form>
          <OnlyIn profileName={onlyIn} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
