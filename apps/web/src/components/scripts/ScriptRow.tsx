import { ExactTime } from "../ExactTime";
import type { Script, ScriptRun } from "@weave/contracts";
import { PlayIcon, SquareIcon } from "lucide-react";

import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type Look = "info" | "success" | "error" | "secondary";

const STATES: Record<ScriptRun["state"], readonly [label: string, look: Look]> = {
  running: ["Running", "info"],
  succeeded: ["OK", "success"],
  failed: ["Failed", "error"],
  stopped: ["Stopped", "secondary"],
  "timed-out": ["Timed out", "error"],
  interrupted: ["Interrupted", "secondary"],
};

export function ScriptState({ run, nowMs }: { readonly run: ScriptRun | null; nowMs: number }) {
  if (run === null) return <span className="text-muted-foreground">Not run yet</span>;
  const [label, look] = STATES[run.state];
  const at = run.endedAt ?? run.startedAt;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant={look} />}>
        {run.exitCode !== null && run.exitCode !== 0 ? `Exit ${run.exitCode}` : label}
        {run.endedAt === null ? null : ` · ${formatRelativeTimeLabel(at, nowMs)}`}
      </TooltipTrigger>
      <TooltipPopup>
        {run.error ? `${run.error} ` : ""}
        <ExactTime at={at} />
      </TooltipPopup>
    </Tooltip>
  );
}

export function RunButton(props: {
  readonly script: Script;
  readonly allowed: boolean;
  readonly onRun: () => void;
  readonly onStop: () => void;
}) {
  const { script } = props;
  const running = script.lastRun?.state === "running";
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={!props.allowed || (!running && script.unavailable !== undefined)}
      aria-label={`${running ? "Stop" : "Run"} ${script.name}`}
      onClick={running ? props.onStop : props.onRun}
    >
      {running ? <SquareIcon /> : <PlayIcon />}
      {running ? "Stop" : "Run"}
    </Button>
  );
}

export function ScriptRow(props: {
  readonly script: Script;
  readonly selected: boolean;
  readonly allowed: boolean;
  readonly nowMs: number;
  readonly onSelect: () => void;
  readonly onRun: () => void;
  readonly onStop: () => void;
}) {
  const { script } = props;
  return (
    <li
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 border-b px-2.5 py-2 @min-[440px]/side-tool:grid-cols-[minmax(0,1fr)_auto_auto] last:border-b-0 data-selected:bg-muted/60"
      data-selected={props.selected || undefined}
    >
      <div className="min-w-0">
        <button
          type="button"
          aria-expanded={props.selected}
          className="block max-w-full break-words rounded-sm text-left text-sm font-medium hover:underline focus-visible:outline focus-visible:outline-ring"
          onClick={props.onSelect}
        >
          {script.name}
        </button>
        {script.about ? <p className="break-words text-muted-foreground">{script.about}</p> : null}
        {script.unavailable ? <p className="text-muted-foreground">{script.unavailable}</p> : null}
        {script.changed ? (
          <p className="text-muted-foreground">Changed since the last run</p>
        ) : null}
      </div>
      {/* Under the text in a narrow panel, so neither is squeezed. */}
      <div className="row-start-2 @min-[440px]/side-tool:row-start-1 @min-[440px]/side-tool:col-start-2">
        <ScriptState run={script.lastRun} nowMs={props.nowMs} />
      </div>
      <RunButton {...props} />
    </li>
  );
}
