import {
  GroupDocumentLinkId,
  GroupDocumentSource,
  MAX_GROUP_DOCUMENT_LINKS,
  type EnvironmentId,
  type Group,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useGoalMutation } from "./state";

const isDocumentSource = Schema.is(GroupDocumentSource);
const choiceLabels = { reference: "Reference only", summary: "Summary", full: "Full text" };

export function GroupDocuments({
  environmentId,
  group,
  initiative = false,
}: {
  environmentId: EnvironmentId;
  group: Group;
  initiative?: boolean;
}) {
  const mutation = useGoalMutation(environmentId);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const links = group.documentLinks ?? [];
  const source = { ...group.homeProject, kind: "project", path: path.trim() } as const;
  const canEdit = mutation.allowed && group.homeProject.environmentId === environmentId;
  const canAttach = canEdit && links.length < MAX_GROUP_DOCUMENT_LINKS;
  const Heading = initiative ? "h3" : "h4";

  if (!canAttach && links.length === 0) return null;
  return (
    <section
      aria-label={initiative ? "Documents" : `${group.name} documents`}
      className={
        initiative
          ? "order-6 border-b border-border px-4 py-3 @3xl/initiative:order-none"
          : "min-w-0 space-y-1"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Heading className="text-xs font-semibold">Documents</Heading>
        {canAttach && (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={adding}
            disabled={mutation.pending}
            onClick={() => setAdding(!adding)}
          >
            {adding ? "Cancel" : "Add document"}
          </Button>
        )}
      </div>
      {adding && canAttach && (
        <form
          className="flex flex-wrap items-center gap-1"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!isDocumentSource(source)) return;
            if (
              await mutation.change({
                type: "group.attach-document",
                groupId: group.id,
                linkId: GroupDocumentLinkId.make(randomUUID()),
                source,
                choice: "reference",
              })
            ) {
              setPath("");
              setAdding(false);
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label="Project-relative Markdown path"
              placeholder="docs/design.md"
              value={path}
              onChange={(event) => setPath(event.currentTarget.value)}
            />
          </div>
          <Button type="submit" size="xs" disabled={mutation.pending || !isDocumentSource(source)}>
            Attach
          </Button>
        </form>
      )}
      {links.length > 0 && (
        <ul className="space-y-1">
          {links.map((link) => {
            const target = { groupId: group.id, linkId: link.id, expectedRevision: link.revision };
            const choice = link.userChoice ?? link.choice;
            const name = link.source.kind === "project" ? link.source.path : link.source.id;
            return (
              <li
                key={link.id}
                className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="block break-words">{name}</span>
                  <span className="text-muted-foreground">
                    {link.source.kind === "project" ? "Project file" : "Artifact"}
                    {" · "}
                    {link.userChoice === undefined ? "Agent choice" : "Your choice"}
                    {` · ${choiceLabels[choice]}`}
                    {link.userPinned && " · Full text pinned"}
                  </span>
                </div>
                {canEdit && (
                  <Menu>
                    <MenuTrigger
                      render={<Button size="xs" variant="ghost-muted" />}
                      aria-label={`Manage ${name}`}
                      disabled={mutation.pending}
                    >
                      Loading
                    </MenuTrigger>
                    <MenuPopup>
                      {(["reference", "full"] as const).map((next) => (
                        <MenuItem
                          key={next}
                          disabled={link.userChoice === next}
                          onClick={() =>
                            void mutation.change({
                              type: "group.set-document-loading",
                              ...target,
                              choice: next,
                            })
                          }
                        >
                          {choiceLabels[next]}
                        </MenuItem>
                      ))}
                      <MenuItem disabled>Summary loading unavailable</MenuItem>
                      <MenuItem
                        aria-label={`${link.userPinned ? "Unpin" : "Pin"} full text for ${name}`}
                        onClick={() =>
                          void mutation.change({
                            type: "group.set-document-loading",
                            ...target,
                            choice,
                            userPinned: !link.userPinned,
                          })
                        }
                      >
                        {link.userPinned ? "Unpin full text" : "Pin full text"}
                      </MenuItem>
                      <MenuItem
                        aria-label={`Detach ${name}`}
                        onClick={() =>
                          void mutation.change({ type: "group.detach-document", ...target })
                        }
                      >
                        Detach link
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {links.some((link) => (link.userChoice ?? link.choice) === "summary") && (
        <p className="text-xs text-muted-foreground">Summary loading is unavailable.</p>
      )}
      {mutation.error && (
        <p role="alert" className="text-xs text-destructive">
          {mutation.error}
        </p>
      )}
    </section>
  );
}
