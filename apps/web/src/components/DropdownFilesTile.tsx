import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ResolvedKeybindingsConfig, ScopedThreadRef } from "@weave/contracts";
import { isWindowsAbsolutePath } from "@weave/shared/path";
import { FolderIcon, HouseIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { chooseDropdownFolder, useDropdownFilesStore } from "../dropdownFilesStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../rightPanelStore";
import { useProjects, useThreadShells } from "../state/entities";
import { filesystemEnvironment } from "../state/filesystem";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { filesRootBrowsePath } from "./files/filesRoot";
import { fileTargetIn } from "./files/fileTarget";
import { getUnsavedProjectFileQueryData } from "./files/projectFilesQueryState";
import { focusTileContent } from "./chat/viewTileActions";
import { sortScopedProjectsForSidebar } from "./Sidebar.logic";
import { Button } from "./ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "./ui/command";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";

const FilePreviewPanel = lazy(() => import("./files/FilePreviewPanel"));

export type FilesSurface = Extract<RightPanelSurface, { kind: "files" | "file" }>;

const folderName = (folder: string) => folder.split(/[\\/]/).findLast(Boolean) ?? folder;

/** The computer's home folder and its projects, those used last first, or any folder by its path. */
function FolderChoice({
  owner,
  home,
  onChoose,
}: {
  readonly owner: ScopedThreadRef;
  readonly home: string;
  /** Returns why the folder cannot be shown now, or null once it is. */
  readonly onChoose: (folder: string) => string | null;
}) {
  const [query, setQuery] = useState("");
  const projects = useProjects();
  const threads = useThreadShells();
  const search = query.trim().toLocaleLowerCase();
  const typedPath =
    /^[/~]/.test(search) || isWindowsAbsolutePath(query.trim()) ? query.trim() : null;
  const browseFolder = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const openTypedPath = async (path: string) => {
    const result = await browseFolder({
      environmentId: owner.environmentId,
      input: { partialPath: filesRootBrowsePath(path, false) ?? path, cwd: home },
    });
    setProblem(
      result._tag === "Success"
        ? onChoose(result.value.parentPath)
        : "This folder does not exist or cannot be read.",
    );
  };
  const folders = [
    { path: home, title: "Home folder", icon: HouseIcon },
    ...sortScopedProjectsForSidebar(
      projects.filter(
        (project) => project.environmentId === owner.environmentId && !project.isScratch,
      ),
      threads,
      "updated_at",
    ).map((project) => ({ path: project.workspaceRoot, title: project.title, icon: FolderIcon })),
  ].filter(({ path, title }) => `${title} ${path}`.toLocaleLowerCase().includes(search));
  return (
    <Command
      mode="none"
      value={query}
      onValueChange={(value) => {
        setQuery(value);
        setProblem(null);
      }}
      aria-label="Choose a folder"
    >
      <CommandInput autoFocus placeholder="Search projects or type a path..." />
      <CommandList className="max-h-80 overflow-y-auto">
        {typedPath ? (
          <CommandItem value={`open:${typedPath}`} onClick={() => void openTypedPath(typedPath)}>
            <FolderIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 truncate">Open {typedPath}</span>
          </CommandItem>
        ) : null}
        {problem ? (
          <p role="alert" className="px-3 py-2 text-sm text-destructive-foreground">
            {problem}
          </p>
        ) : null}
        {folders.length === 0 ? (
          typedPath ? null : (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              No projects found.
            </p>
          )
        ) : (
          folders.map(({ path, title, icon: Icon }) => (
            <CommandItem
              key={path}
              value={path}
              title={path}
              onClick={() => setProblem(onChoose(path))}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="shrink-0">{title}</span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">{path}</span>
            </CommandItem>
          ))
        )}
      </CommandList>
    </Command>
  );
}

/**
 * Finds where files of `environmentId` are saved. One in no project is asked for from the folder for
 * threads without a project, or else from the oldest project, so the place does not move about.
 */
function useFileTargetIn(environmentId: ScopedThreadRef["environmentId"]) {
  const projects = useProjects()
    .filter((project) => project.environmentId === environmentId)
    .toSorted(
      (left, right) =>
        Number(right.isScratch === true) - Number(left.isScratch === true) ||
        left.createdAt.localeCompare(right.createdAt),
    );
  const worktrees = useThreadShells().flatMap((thread) =>
    thread.environmentId === environmentId && thread.worktreePath ? [thread.worktreePath] : [],
  );
  const workspaces = [...projects.map((project) => project.workspaceRoot), ...worktrees];
  return (folder: string, path: string) =>
    fileTargetIn(folder, path, workspaces, projects[0]?.workspaceRoot ?? null);
}

/** Files of the session's computer in a drop-down tile, in a folder chosen there. */
export function DropdownFilesTile({
  owner,
  surface,
  home,
  active,
  keybindings,
}: {
  readonly owner: ScopedThreadRef;
  readonly surface: FilesSurface;
  readonly home: string;
  readonly active: boolean;
  readonly keybindings: ResolvedKeybindingsConfig;
}) {
  const folder = useDropdownFilesStore((state) => state.shown[scopedThreadKey(owner)]);
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const store = useRightPanelStore.getState;
  const targetIn = useFileTargetIn(owner.environmentId);
  const choose = (next: string) => {
    const { surfaces } = selectThreadRightPanelState(store().byThreadKey, owner);
    // Edits save within a second, so one still unsaved may be failing, and closing it could lose it.
    const unsaved =
      folder !== undefined &&
      next !== folder &&
      surfaces.find((open) => {
        if (open.kind !== "file") return false;
        const { cwd, relativePath } = targetIn(folder, open.relativePath);
        return getUnsavedProjectFileQueryData(owner.environmentId, cwd, relativePath);
      });
    if (unsaved && unsaved.kind === "file")
      return `${unsaved.relativePath} is not saved yet, so this folder stays open.`;
    setChoosing(false);
    if (next === folder) return null;
    // Open files are named relative to the folder, so this tile returns to its tree and others close.
    for (const other of surfaces)
      if (other.id !== surface.id && (other.kind === "file" || other.kind === "files"))
        store().closeSurface(owner, other.id);
    if (surface.kind === "file") store().navigateFolder(owner, surface.id, "", "");
    else store().setFilesRoot(owner, surface.id, null);
    chooseDropdownFolder(owner, next);
    // The choice that had the focus is gone, and the drop-down's keys only work from inside it.
    focusTileContent(owner, surface.kind === "file" ? "files" : surface.id);
    return null;
  };
  if (folder === undefined)
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-md flex-col gap-1 p-3">
        <p className="text-sm font-medium">Files of which folder?</p>
        <FolderChoice owner={owner} home={home} onChoose={choose} />
      </div>
    );
  const fileTarget = surface.kind === "file" ? targetIn(folder, surface.relativePath) : undefined;
  const folderPicker = (
    <Popover open={choosing} onOpenChange={setChoosing}>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Folder: ${folderName(folder)}. Choose another`}
            title="Choose another folder"
          >
            {folder === home ? <HouseIcon /> : <FolderIcon />}
          </Button>
        }
      />
      <PopoverPopup align="start" width="lg" padding="compact" aria-label="Choose a folder">
        <FolderChoice owner={owner} home={home} onChoose={choose} />
      </PopoverPopup>
    </Popover>
  );
  return (
    <Suspense fallback={null}>
      <FilePreviewPanel
        key={`${owner.environmentId}:${folder}`}
        environmentId={owner.environmentId}
        cwd={folder}
        projectName={folder === home ? "Home folder" : folderName(folder)}
        threadRef={owner}
        composerDraftTarget={null}
        keybindings={keybindings}
        availableEditors={[]}
        openInShortcutEnabled={active}
        relativePath={surface.kind === "file" ? surface.relativePath : null}
        revealLine={surface.kind === "file" ? surface.revealLine : null}
        revealEndLine={surface.kind === "file" ? (surface.revealEndLine ?? null) : null}
        revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
        onOpenFile={(path) => store().openFile(owner, path)}
        onNavigateFolder={(path, trail, keepSource) =>
          store().navigateFolder(owner, surface.id, path, trail, keepSource)
        }
        folderTrail={surface.folderTrail}
        {...(surface.kind === "files"
          ? {
              filesRoot: surface.root,
              onChangeFilesRoot: (root: string | null) =>
                store().setFilesRoot(owner, surface.id, root),
            }
          : {})}
        onOpenFilesTab={(root) => store().openFilesAt(owner, root)}
        onPendingChange={(path, isPending) =>
          setPending((current) => {
            if (current.has(path) === isPending) return current;
            const next = new Set(current);
            if (isPending) next.add(path);
            else next.delete(path);
            return next;
          })
        }
        selectedFilePending={fileTarget !== undefined && pending.has(fileTarget.relativePath)}
        workspaceMutationId={null}
        folderPicker={folderPicker}
        fileTarget={fileTarget}
      />
    </Suspense>
  );
}
