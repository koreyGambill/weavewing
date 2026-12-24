import {
  CommandId,
  CreateDesignDocumentError,
  DESIGN_DOCUMENT_STARTER,
  ExternalGroupDocumentPath,
  GroupDocumentLinkId,
  GroupError,
  GroupDocumentSource,
  MAX_GROUP_DOCUMENT_LINKS,
  type EnvironmentId,
  type Group,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { readPrimaryEnvironmentTarget } from "../../environments/primary/target";
import { randomUUID } from "../../lib/utils";
import { groupEnvironment } from "../../state/groups";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { groupMissingDocuments, useGoalMutation } from "./state";

const isDocumentSource = Schema.is(GroupDocumentSource);
const isExternalPath = Schema.is(ExternalGroupDocumentPath);
const isCreateError = Schema.is(CreateDesignDocumentError);
const isGroupError = Schema.is(GroupError);
const choiceLabels = { reference: "Reference only", summary: "Summary", full: "Full text" };

function readLocalMacSave() {
  if (
    typeof window === "undefined" ||
    !window.navigator.platform.startsWith("Mac") ||
    typeof window.desktopBridge?.saveDesignDocument !== "function"
  ) {
    return undefined;
  }
  try {
    return readPrimaryEnvironmentTarget()?.source === "desktop-managed"
      ? window.desktopBridge.saveDesignDocument
      : undefined;
  } catch {
    return undefined;
  }
}

function saveErrorMessage(error: unknown): string {
  return (
    (error instanceof Error &&
      error.message
        .replace(
          /^Error invoking remote method 'desktop:save-design-document':\s*(?:(?:Error|SaveDesignDocumentError):\s*)*/u,
          "",
        )
        .trim()) ||
    "Could not save the design document."
  );
}

export function GroupDocuments({
  environmentId,
  group,
}: {
  environmentId: EnvironmentId;
  group: Group;
}) {
  const mutation = useGoalMutation(environmentId);
  const attachExternal = useAtomCommand(groupEnvironment.attachExternalDocument, {
    reportFailure: false,
    reportDefect: false,
  });
  const externalAllowed = useAtomValue(
    groupEnvironment.attachExternalDocument.permissionAtom(environmentId),
  );
  const createDesignDocument = useAtomCommand(groupEnvironment.createDesignDocument, {
    reportFailure: false,
    reportDefect: false,
  });
  const createAllowed = useAtomValue(
    groupEnvironment.createDesignDocument.permissionAtom(environmentId),
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [filename, setFilename] = useState<string | null>(null);
  const [externalPending, setExternalPending] = useState(false);
  const [externalError, setExternalError] = useState<string | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<{ path: string } | { error: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const links = group.documentLinks ?? [];
  const canRead = useAtomValue(groupMissingDocuments.permissionAtom(environmentId));
  const missing = useEnvironmentQuery(
    canRead && links.length > 0
      ? groupMissingDocuments({ environmentId, input: { groupId: group.id } })
      : null,
  ).data;
  const source = { ...group.homeProject, kind: "project", path: path.trim() } as const;
  const external = source.path.startsWith("/") || source.path.startsWith("~/");
  const externalClosed = group.status === "done" || group.status === "dropped";
  const validPath = external
    ? externalAllowed && !externalClosed && isExternalPath(source.path)
    : isDocumentSource(source);
  const pending = mutation.pending || externalPending;
  const canEdit = mutation.allowed && group.homeProject.environmentId === environmentId;
  const canAttach = canEdit && links.length < MAX_GROUP_DOCUMENT_LINKS;
  const saveDocument =
    environmentId === primaryEnvironmentId && group.homeProject.environmentId === environmentId
      ? readLocalMacSave()
      : undefined;
  const canCreate =
    createAllowed &&
    serverConfig?.designDocumentCreation === true &&
    group.homeProject.environmentId === environmentId;

  if (!saveDocument && !canCreate && !canAttach && links.length === 0) return null;
  return (
    <section aria-label={`${group.name} documents`} className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h4 className="text-xs font-semibold">Documents</h4>
        <div className="flex flex-wrap items-center gap-1">
          {(saveDocument || canCreate) && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={saving || (canCreate && filename !== null)}
              onClick={async () => {
                setSaveResult(null);
                if (!saveDocument) {
                  setFilename("Design.md");
                  return;
                }
                setSaving(true);
                try {
                  const savedPath = await saveDocument(DESIGN_DOCUMENT_STARTER);
                  if (savedPath !== null) setSaveResult({ path: savedPath });
                } catch (error) {
                  setSaveResult({ error: saveErrorMessage(error) });
                }
                setSaving(false);
              }}
            >
              New design document
            </Button>
          )}
          {canAttach && (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={adding}
              disabled={pending}
              onClick={() => setAdding(!adding)}
            >
              {adding ? "Cancel" : "Add document"}
            </Button>
          )}
        </div>
      </div>
      {canCreate && !saveDocument && filename !== null && (
        <form
          className="flex flex-wrap items-center gap-1"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || filename.trim() === "") return;
            setSaving(true);
            setSaveResult(null);
            const result = await createDesignDocument({ environmentId, input: { filename } });
            setSaving(false);
            if (result._tag === "Success") {
              setFilename(null);
              setSaveResult({ path: result.value.path });
            } else if (result._tag === "Failure") {
              const error = Option.getOrNull(Cause.findErrorOption(result.cause));
              setSaveResult({
                error: isCreateError(error) ? error.message : "Could not save the design document.",
              });
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label="Markdown filename"
              value={filename}
              maxLength={123}
              disabled={saving}
              onChange={(event) => {
                setFilename(event.currentTarget.value);
                setSaveResult(null);
              }}
            />
          </div>
          <Button type="submit" size="xs" disabled={saving || filename.trim() === ""}>
            {saving ? "Creating…" : "Create"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={saving}
            onClick={() => {
              setFilename(null);
              setSaveResult(null);
            }}
          >
            Cancel
          </Button>
        </form>
      )}
      {saveResult &&
        ("path" in saveResult ? (
          <p role="status" className="break-words text-xs text-muted-foreground">
            Saved to {saveResult.path}. To link it here, choose Add document and enter the saved
            path.
          </p>
        ) : (
          <p role="alert" className="text-xs text-destructive">
            {saveResult.error}
          </p>
        ))}
      {adding && canAttach && (
        <form
          className="flex flex-wrap items-center gap-1"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!validPath || pending) return;
            const linkId = GroupDocumentLinkId.make(randomUUID());
            setExternalError(null);
            let attached;
            if (external) {
              setExternalPending(true);
              const result = await attachExternal({
                environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  groupId: group.id,
                  linkId,
                  path: source.path,
                },
              });
              setExternalPending(false);
              attached = result._tag === "Success";
              if (result._tag === "Failure") {
                const failure = Option.getOrNull(Cause.findErrorOption(result.cause));
                setExternalError(
                  isGroupError(failure)
                    ? failure.message
                    : "Could not attach the external document. Check the hosting environment’s connection, permissions, and server version.",
                );
              }
            } else {
              attached = await mutation.change({
                type: "group.attach-document",
                groupId: group.id,
                linkId,
                source,
                choice: "reference",
              });
            }
            if (attached) {
              setPath("");
              setAdding(false);
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label="Markdown path"
              aria-describedby={`document-scope-${group.id}`}
              placeholder="docs/design.md"
              value={path}
              onChange={(event) => {
                setPath(event.currentTarget.value);
                setExternalError(null);
              }}
            />
          </div>
          <Button type="submit" size="xs" disabled={pending || !validPath}>
            Attach
          </Button>
          <p id={`document-scope-${group.id}`} className="basis-full text-xs text-muted-foreground">
            {external
              ? externalClosed
                ? "Reopen this work to attach an external file."
                : externalAllowed
                  ? "External file on the hosting machine. Automatic loading normally requires Codex in Full access mode on Linux or Mac."
                  : "Attaching a file from the hosting machine requires filesystem read access."
              : "Home project. Enter a project-relative Markdown path or use an absolute or ~/ path for the hosting machine."}
          </p>
          {externalError && (
            <p role="alert" className="basis-full text-xs text-destructive">
              {externalError}
            </p>
          )}
        </form>
      )}
      {links.length > 0 && (
        <ul className="space-y-1">
          {links.map((link) => {
            const target = { groupId: group.id, linkId: link.id, expectedRevision: link.revision };
            const choice = link.userChoice ?? link.choice;
            const { source } = link;
            const [name, sourceType] =
              source.kind === "project"
                ? [source.path, "Project file"]
                : source.kind === "external-reference"
                  ? [source.label ?? "External Markdown file", "External file"]
                  : [source.id, "Artifact"];
            const supportsSummary = source.kind !== "external-reference";
            return (
              <li
                key={link.id}
                className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="block break-words">{name}</span>
                  <span className="text-muted-foreground">
                    {sourceType}
                    {" · "}
                    {link.userPinned
                      ? `Full text pinned · ${choiceLabels[choice]} when unpinned`
                      : `${link.userChoice === undefined ? "Agent choice" : "Your choice"} · ${choiceLabels[choice]}`}
                  </span>
                  {missing?.includes(link.id) && (
                    <span className="block text-destructive">
                      File missing. It was moved, deleted or can’t be read.
                    </span>
                  )}
                </div>
                {canEdit && (
                  <Menu>
                    <MenuTrigger
                      render={<Button size="xs" variant="ghost-muted" />}
                      aria-label={`Manage ${name}`}
                      disabled={pending}
                    >
                      Manage
                    </MenuTrigger>
                    <MenuPopup>
                      {(["reference", "summary", "full"] as const).map((next) => (
                        <MenuItem
                          key={next}
                          disabled={
                            link.userChoice === next || (next === "summary" && !supportsSummary)
                          }
                          onClick={() =>
                            void mutation.change({
                              type: "group.set-document-loading",
                              ...target,
                              choice: next,
                            })
                          }
                        >
                          {next === "summary" && !supportsSummary
                            ? "Summary unavailable for external files"
                            : choiceLabels[next]}
                        </MenuItem>
                      ))}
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
      {links.some(
        (link) =>
          !link.userPinned &&
          link.source.kind !== "external-reference" &&
          (link.userChoice ?? link.choice) === "summary",
      ) && (
        <p className="text-xs text-muted-foreground">
          Summary mode uses a saved summary while the original is current. Ask your agent to save or
          refresh it.
        </p>
      )}
      {mutation.error && (
        <p role="alert" className="text-xs text-destructive">
          {mutation.error}
        </p>
      )}
    </section>
  );
}
