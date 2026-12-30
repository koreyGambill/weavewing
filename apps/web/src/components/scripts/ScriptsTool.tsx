import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import type { EnvironmentId, ScopedThreadRef, ScriptFolder } from "@weave/contracts";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { environmentConnected, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { scriptsLive, updateScripts, useScriptActions } from "../../state/scripts";
import { SideToolEmpty } from "../SideToolFrame";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { ScriptDetail } from "./ScriptDetail";
import { AddScriptDialog, ScriptFoldersDialog } from "./ScriptDialogs";
import { ScriptRow } from "./ScriptRow";

interface Selection {
  readonly environmentId: EnvironmentId;
  readonly path: string;
}

/** The user's own script files on every connected computer, run by hand and without a model. */
export function ScriptsTool({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState<Selection | null>(null);
  const computers = environments.filter(
    (one) =>
      environmentConnected(one) && one.serverConfig?.environment.capabilities.scripts === true,
  );
  return (
    <div className="@container/side-tool flex min-h-0 min-w-0 flex-1 text-xs">
      {computers.length === 0 ? (
        <SideToolEmpty>
          No connected computer can run scripts here. Its Weavewing may need an update.
        </SideToolEmpty>
      ) : (
        <>
          <div
            className={cn(
              "min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-2.5",
              selected !== null && "hidden @min-[760px]/side-tool:block",
            )}
          >
            {computers.map(({ environmentId, label }) => (
              <ComputerScripts
                key={environmentId}
                environmentId={environmentId}
                label={label}
                selected={selected?.environmentId === environmentId ? selected.path : null}
                onSelect={(path) =>
                  setSelected((now) =>
                    now?.path === path && now.environmentId === environmentId
                      ? null
                      : { environmentId, path },
                  )
                }
              />
            ))}
          </div>
          {selected === null ? null : (
            <SelectedScript
              key={`${selected.environmentId}\n${selected.path}`}
              selection={selected}
              threadRef={threadRef}
              onClose={() => setSelected(null)}
            />
          )}
        </>
      )}
    </div>
  );
}

function SelectedScript(props: {
  readonly selection: Selection;
  readonly threadRef: ScopedThreadRef | null;
  readonly onClose: () => void;
}) {
  const { environmentId, path } = props.selection;
  const nowMs = minuteTickMs(useNowMinute());
  const { data } = useEnvironmentQuery(scriptsLive({ environmentId, input: {} }));
  const script = data?.folders.flatMap((folder) => folder.scripts).find((one) => one.path === path);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 @min-[760px]/side-tool:border-l">
      {script === undefined ? (
        <SideToolEmpty
          action={
            <Button size="sm" variant="outline" onClick={props.onClose}>
              Back
            </Button>
          }
        >
          This script is no longer listed.
        </SideToolEmpty>
      ) : (
        <ScriptDetail
          environmentId={environmentId}
          script={script}
          threadRef={props.threadRef}
          nowMs={nowMs}
          onClose={props.onClose}
        />
      )}
    </div>
  );
}

function ComputerScripts(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly selected: string | null;
  readonly onSelect: (path: string) => void;
}) {
  const { environmentId } = props;
  const [choosing, setChoosing] = useState(false);
  const allowed = useAtomValue(updateScripts.permissionAtom(environmentId));
  const { data, error } = useEnvironmentQuery(scriptsLive({ environmentId, input: {} }));
  const choose = (
    <Button size="xs" variant="outline" disabled={!allowed} onClick={() => setChoosing(true)}>
      Folders…
    </Button>
  );
  return (
    <section aria-label={`Scripts on ${props.label}`} className="space-y-3">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate font-medium text-muted-foreground">{props.label}</h3>
        {data?.folders.length ? choose : null}
      </div>
      {data === null ? (
        <p className="text-muted-foreground">{error ?? "Loading scripts…"}</p>
      ) : null}
      {data?.folders.length === 0 ? (
        <SideToolEmpty action={choose}>
          Choose a folder with your own scripts. A file is listed when a line at its top says
          “Weavewing: Name”.
        </SideToolEmpty>
      ) : null}
      {data?.folders.map((folder) => (
        <FolderScripts key={folder.path} {...props} folder={folder} allowed={allowed} />
      ))}
      {choosing ? (
        <ScriptFoldersDialog
          environmentId={environmentId}
          folders={data?.folders ?? []}
          onClose={() => setChoosing(false)}
        />
      ) : null}
    </section>
  );
}

function FolderScripts(props: {
  readonly environmentId: EnvironmentId;
  readonly folder: ScriptFolder;
  readonly allowed: boolean;
  readonly selected: string | null;
  readonly onSelect: (path: string) => void;
}) {
  const { environmentId, folder, allowed } = props;
  const [showOthers, setShowOthers] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const actions = useScriptActions(environmentId);
  const nowMs = minuteTickMs(useNowMinute());
  const others = folder.otherFiles.length;
  return (
    <div className="space-y-1">
      <h4 className="break-all px-1 font-mono text-muted-foreground">{folder.path}</h4>
      {folder.problem ? <p className="px-1">{folder.problem}</p> : null}
      <div className="rounded-md border">
        <ul>
          {folder.scripts.map((script) => (
            <ScriptRow
              key={script.path}
              script={script}
              selected={props.selected === script.path}
              allowed={allowed}
              nowMs={nowMs}
              onSelect={() => props.onSelect(script.path)}
              onRun={() => {
                if (props.selected !== script.path) props.onSelect(script.path);
                void actions.run(script.path);
              }}
              onStop={() => void actions.stop(script.path)}
            />
          ))}
        </ul>
        {folder.scripts.length === 0 && others === 0 && !folder.problem ? (
          <p className="p-2.5 text-muted-foreground">There are no scripts in this folder.</p>
        ) : null}
        {others === 0 ? null : (
          <CollapsibleSectionHeader
            expanded={showOthers}
            chevronPosition="start"
            onClick={() => setShowOthers(!showOthers)}
          >
            {others === 1 ? "1 more file" : `${others} more files`}
          </CollapsibleSectionHeader>
        )}
        {showOthers ? (
          <ul>
            {folder.otherFiles.map((file) => (
              <li key={file} className="flex min-w-0 items-center gap-2 px-2.5 py-1">
                <span className="min-w-0 flex-1 break-all font-mono">{file}</span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!allowed}
                  aria-label={`Add ${file}`}
                  onClick={() => setAdding(file)}
                >
                  Add
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {adding === null ? null : (
        <AddScriptDialog
          environmentId={environmentId}
          folder={folder.path}
          file={adding}
          onClose={() => setAdding(null)}
        />
      )}
    </div>
  );
}
