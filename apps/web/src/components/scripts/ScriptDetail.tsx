import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, Script, ScopedThreadRef } from "@weave/contracts";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import { ArrowLeftIcon, XIcon } from "lucide-react";

import { useOpenThreadFile } from "../../hooks/useOpenThreadFile";
import { useEnvironmentQuery } from "../../state/query";
import { scriptOutputLive, updateScripts, useScriptActions } from "../../state/scripts";
import { formatSideToolTime } from "../SideToolFrame";
import { Button } from "../ui/button";
import { RunButton, ScriptState } from "./ScriptRow";

/** One script with what its newest run printed, live while it runs. */
export function ScriptDetail(props: {
  readonly environmentId: EnvironmentId;
  readonly script: Script;
  /** The thread beside which the file opens. Without one on that computer there is no place for it. */
  readonly threadRef: ScopedThreadRef | null;
  readonly nowMs: number;
  readonly onClose: () => void;
}) {
  const { environmentId, script, threadRef } = props;
  const run = script.lastRun;
  const actions = useScriptActions(environmentId);
  const allowed = useAtomValue(updateScripts.permissionAtom(environmentId));
  const openFile = useOpenThreadFile();
  const output = useEnvironmentQuery(
    scriptOutputLive({ environmentId, input: { path: script.path } }),
  );
  const text = output.data?.text ?? "";
  return (
    <section aria-label={script.name} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <Button size="xs" variant="ghost" aria-label="Close the script" onClick={props.onClose}>
          <span className="contents @min-[760px]/side-tool:hidden">
            <ArrowLeftIcon />
            Back
          </span>
          <XIcon className="hidden @min-[760px]/side-tool:block" />
        </Button>
        <span className="flex-1" />
        <RunButton
          script={script}
          allowed={allowed}
          onRun={() => void actions.run(script.path)}
          onStop={() => void actions.stop(script.path)}
        />
        {threadRef?.environmentId === environmentId ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => openFile({ source: threadRef, path: script.path })}
          >
            Edit file
          </Button>
        ) : null}
        {script.added ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!allowed}
            onClick={() => void actions.update({ _tag: "removeFile", path: script.path })}
          >
            Take off the list
          </Button>
        ) : null}
      </div>
      <h3 className="break-words text-sm font-medium">{script.name}</h3>
      <p className="break-all font-mono text-muted-foreground">{script.path}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        <ScriptState run={run} nowMs={props.nowMs} />
        {run === null ? null : <span>Started {formatSideToolTime(run.startedAt, false)}</span>}
        {run?.endedAt ? (
          <span>took {formatDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt))}</span>
        ) : null}
        <span>
          Time limit {script.timeLimitMinutes}{" "}
          {script.timeLimitMinutes === 1 ? "minute" : "minutes"}
        </span>
      </p>
      {run?.error ? <p className="break-words">{run.error}</p> : null}
      {output.error ? <p className="text-muted-foreground">{output.error}</p> : null}
      {run === null || output.data === null ? null : text === "" ? (
        <p className="text-muted-foreground">
          {run.state === "running"
            ? "It has not printed anything yet."
            : run.state === "interrupted"
              ? "The output was lost."
              : "It printed nothing."}
        </p>
      ) : (
        <>
          {output.data.cut ? (
            <p className="text-muted-foreground">Only the end of the output is shown.</p>
          ) : null}
          {/* Reversed, so it stays at the newest line until the reader scrolls up. */}
          <div
            tabIndex={0}
            role="log"
            aria-label="Output"
            className="flex min-h-0 flex-col-reverse overflow-auto rounded-md border bg-muted/40 p-2.5 focus-visible:outline focus-visible:outline-ring"
          >
            <pre className="whitespace-pre-wrap break-words font-mono">{text}</pre>
          </div>
        </>
      )}
    </section>
  );
}
