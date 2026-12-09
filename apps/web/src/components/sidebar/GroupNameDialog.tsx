import { useAtomValue } from "@effect/atom-react";
import { CommandId, GroupId, type ScopedProjectRef } from "@weave/contracts";
import { useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";

import { groupEnvironment } from "../../state/groups";
import { useAtomCommand } from "../../state/use-atom-command";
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
  const dispatch = useAtomCommand(groupEnvironment.dispatch);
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
          <DialogTitle>New {kind}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canCreate || !trimmedName) return;
              void dispatch({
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
              props.onClose();
            }}
          >
            <Input
              ref={inputRef}
              aria-label={kind === "group" ? "Group name" : "Initiative name"}
              value={name}
              maxLength={MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Button type="submit" disabled={!canCreate || !trimmedName}>
              Create
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
