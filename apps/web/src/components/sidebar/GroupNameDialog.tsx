import { useAtomValue } from "@effect/atom-react";
import { CommandId, GroupId, type ScopedProjectRef } from "@weave/contracts";
import { useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";

import { groupEnvironment } from "../../state/groups";
import { useGroupMutation } from "./useGroupMutation";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";

export interface GroupCreationTarget {
  readonly kind: "group" | "initiative";
  readonly project: ScopedProjectRef;
}

export function GroupNameDialog(props: { target: GroupCreationTarget; onClose: () => void }) {
  const { kind, project } = props.target;
  const canCreate = useAtomValue(groupEnvironment.dispatch.permissionAtom(project.environmentId));
  const dispatch = useGroupMutation(`Could not create ${kind}`);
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
          <DialogTitle>{kind === "group" ? "New group" : "New arc"}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="flex gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!canCreate || !trimmedName || saving) return;
              setSaving(true);
              const result = await dispatch({
                environmentId: project.environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  commands: [
                    {
                      type: "group.create",
                      groupId: GroupId.make(randomUUID()),
                      homeProjectId: project.projectId,
                      kind,
                      name: trimmedName,
                    },
                  ],
                },
              });
              setSaving(false);
              if (result._tag === "Success") props.onClose();
            }}
          >
            <Input
              ref={inputRef}
              aria-label={kind === "group" ? "Group name" : "Arc name"}
              value={name}
              readOnly={saving}
              maxLength={MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button type="submit" disabled={!canCreate || !trimmedName || saving}>
              Create
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
