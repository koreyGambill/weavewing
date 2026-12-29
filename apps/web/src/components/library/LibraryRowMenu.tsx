import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { MoreHorizontalIcon } from "lucide-react";

import { useProject, useThreadShell } from "../../state/entities";
import { threadWorkspaceGet } from "../../state/threadWorkspace";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { FileRemoteMenuSection } from "../files/FileRemoteActions";
import type { LinkRow } from "../ThreadToolViews";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { lineLabel } from "./LinkMentions";
import type { ShownKind } from "./libraryItems.logic";

type Copy = (value: string) => void;

const mentionsLabel = (count: number) => (count === 1 ? "1 mention" : `${count} mentions`);

export function LibraryRowMenu({
  title,
  kind,
  entry,
  own,
  thread,
  mentions,
  copy,
  onShowThread,
}: {
  readonly title: string;
  readonly kind: ShownKind;
  readonly entry: ScopedLibraryEntry | undefined;
  readonly own: LinkRow | undefined;
  /** Where the entry was found. */
  readonly thread: ScopedThreadRef | null;
  readonly mentions: { readonly shown: boolean; readonly toggle: () => void } | null;
  readonly copy: Copy;
  readonly onShowThread: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={`More for ${title}`} />}
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {entry && (
          <>
            {/* Where a document came up is not recorded, and a guess could show the wrong message. */}
            <MenuItem onClick={onShowThread}>
              {entry.messageId === undefined ? "Open thread" : "Show in conversation"}
            </MenuItem>
            {mentions && (
              <MenuItem onClick={mentions.toggle}>
                {mentions.shown ? "Hide" : "Show"} {mentionsLabel(entry.mentions ?? 1)}
              </MenuItem>
            )}
            <MenuSeparator />
          </>
        )}
        {own ? own.menu : entry && <EntryItems {...{ entry, kind, title, copy }} />}
        {entry?.kind === "file" && thread && <FileItems {...{ entry, thread, copy }} />}
      </MenuPopup>
    </Menu>
  );
}

function EntryItems({
  entry,
  kind,
  title,
  copy,
}: {
  readonly entry: ScopedLibraryEntry;
  readonly kind: ShownKind;
  readonly title: string;
  readonly copy: Copy;
}) {
  const { target, pullRequest, artifactId } = entry;
  const readWorkspace = useAtomQueryRunner(threadWorkspaceGet, { reportFailure: false });
  const copyContent = async () => {
    const { environmentId, threadId } = entry;
    const read = await readWorkspace({ environmentId, input: { threadId } });
    const content =
      read._tag === "Success"
        ? read.value.artifacts.find(({ id }) => id === artifactId)?.versions.at(-1)?.content
        : undefined;
    if (content === undefined)
      toastManager.add(stackedThreadToast({ type: "error", title: "Could not read the document" }));
    else copy(content);
  };
  const name = pullRequest && `${pullRequest.repository}#${pullRequest.number}`;
  return (
    <>
      {target !== undefined && (
        <MenuItem onClick={() => copy(target)}>
          {kind === "ticket"
            ? "Copy ticket ID"
            : kind === "file" || (kind === "picture" && !/^https?:/i.test(target))
              ? "Copy path"
              : "Copy link"}
        </MenuItem>
      )}
      {artifactId !== undefined && (
        <MenuItem onClick={() => void copyContent()}>Copy content</MenuItem>
      )}
      {name !== undefined && <MenuItem onClick={() => copy(name)}>Copy {name}</MenuItem>}
      {pullRequest?.headBranch && (
        <MenuItem onClick={() => copy(pullRequest.headBranch!)}>Copy branch</MenuItem>
      )}
      {title !== target && <MenuItem onClick={() => copy(title)}>Copy name</MenuItem>}
      {artifactId !== undefined && <MenuItem onClick={() => copy(artifactId)}>Copy ID</MenuItem>}
    </>
  );
}

/** What needs the file's place on its computer, read only once its menu is open. */
function FileItems({
  entry,
  thread,
  copy,
}: {
  readonly entry: ScopedLibraryEntry;
  readonly thread: ScopedThreadRef;
  readonly copy: Copy;
}) {
  const shell = useThreadShell(thread);
  const project = useProject(shell && scopeProjectRef(thread.environmentId, shell.projectId));
  const root = shell?.worktreePath ?? project?.workspaceRoot;
  const path = entry.target!;
  const ranges = entry.range
    ? [{ line: entry.range.line, ...(entry.range.endLine ? { endLine: entry.range.endLine } : {}) }]
    : [];
  const isAbsolute = /^(?:[a-z]:)?[\\/]/i.test(path);
  return (
    <>
      {root !== undefined && !isAbsolute && (
        <MenuItem onClick={() => copy(`${root.replace(/[\\/]+$/u, "")}/${path}`)}>
          Copy absolute path
        </MenuItem>
      )}
      {entry.range && (
        <MenuItem onClick={() => copy(`${path}:${lineLabel(entry.range!).slice(1)}`)}>
          Copy path and lines
        </MenuItem>
      )}
      <FileRemoteMenuSection
        environmentId={thread.environmentId}
        cwd={root}
        path={path}
        ranges={ranges}
        formatRange={(range) => lineLabel(range).slice(1)}
        threadRef={thread}
      />
    </>
  );
}
