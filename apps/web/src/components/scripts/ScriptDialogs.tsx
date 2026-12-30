import type { EnvironmentId, ScriptFolder } from "@weave/contracts";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { useScriptActions } from "../../state/scripts";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

export function ScriptFoldersDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly folders: ReadonlyArray<ScriptFolder>;
  readonly onClose: () => void;
}) {
  const { environmentId, folders } = props;
  const [path, setPath] = useState("~/");
  const actions = useScriptActions(environmentId);
  const browse = useEnvironmentQuery(
    path.trim() === ""
      ? null
      : filesystemEnvironment.browse({ environmentId, input: { partialPath: path } }),
  );
  const add = async () => {
    if (await actions.update({ _tag: "addFolder", path: path.trim() })) setPath("~/");
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Script folders</DialogTitle>
          <DialogDescription>
            Files in subfolders are not listed. Add a subfolder here to list its scripts too.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="mb-3 text-sm">
            {folders.map((folder) => (
              <li key={folder.path} className="flex min-w-0 items-center gap-2 py-1">
                <span className="min-w-0 flex-1 break-all font-mono text-xs">{folder.path}</span>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Remove ${folder.path}`}
                  onClick={() => void actions.update({ _tag: "removeFolder", path: folder.path })}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
              Folder on that computer
              <Input
                autoFocus
                value={path}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPath(event.target.value)}
              />
            </label>
            <Button type="submit" disabled={path.trim() === ""}>
              Add folder
            </Button>
          </form>
          <div className="mt-2 h-40 overflow-y-auto text-xs">
            {browse.data?.entries.map((entry) => (
              <button
                key={entry.fullPath}
                type="button"
                className="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent focus-visible:outline focus-visible:outline-ring"
                onClick={() => setPath(`${entry.fullPath}/`)}
              >
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{entry.name}</span>
              </button>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Lists a file that has no header, under a name the user gives it. */
export function AddScriptDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly file: string;
  readonly onClose: () => void;
}) {
  const { folder, file } = props;
  const [name, setName] = useState(file.replace(/\.[^.]+$/, ""));
  const [outputFile, setOutputFile] = useState("");
  const actions = useScriptActions(props.environmentId);
  const add = async () => {
    const added = await actions.update({
      _tag: "addFile",
      path: `${folder}${folder.includes("\\") ? "\\" : "/"}${file}`,
      name: name.trim(),
      ...(outputFile.trim() === "" ? {} : { outputFile: outputFile.trim() }),
    });
    if (added) props.onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add {file}</DialogTitle>
            <DialogDescription>
              A line “Weavewing: Name” at the top of the file does the same and stays with it when
              it moves.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3 text-sm">
              <label className="flex flex-col gap-1.5">
                Name
                <Input
                  autoFocus
                  value={name}
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                File it writes its result to
                <Input
                  value={outputFile}
                  placeholder="Empty: the result is what it prints"
                  spellCheck={false}
                  onChange={(event) => setOutputFile(event.target.value)}
                />
              </label>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={name.trim() === ""}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
