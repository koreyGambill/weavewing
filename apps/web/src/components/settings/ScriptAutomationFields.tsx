import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId } from "@weave/contracts";

import { channelsAtom } from "../../state/channels";
import { useEnvironmentQuery } from "../../state/query";
import { scriptsLive } from "../../state/scripts";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { ScriptDraft } from "./scheduledTasksSettings.logic";

const NO_POST = "none";

/** Which script an automation runs, and which feed keeps a post with its result. */
export function ScriptAutomationFields({
  environmentId,
  draft,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly draft: ScriptDraft;
  readonly onChange: (patch: Partial<ScriptDraft>) => void;
}) {
  const { data, error } = useEnvironmentQuery(scriptsLive({ environmentId, input: {} }));
  const scripts = new Map(
    data?.folders.flatMap(({ scripts }) => scripts.map(({ path, name }) => [path, name])),
  );
  if (draft.path && !scripts.has(draft.path)) scripts.set(draft.path, draft.path);
  const channels = new Map([
    [NO_POST, "Nothing, only its history"],
    ...useAtomValue(channelsAtom)
      .filter((entry) => entry.environmentId === environmentId && entry.channel.kind !== "alerts")
      .map(({ channel }): [string, string] => [
        channel.id,
        `Keep one post up to date in ${channel.name}`,
      ]),
  ]);
  if (draft.channelId && !channels.has(draft.channelId)) {
    channels.set(draft.channelId, "Deleted channel");
  }
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="scheduled-task-script">Script</Label>
        <Select
          value={draft.path || null}
          onValueChange={(path) => path !== null && onChange({ path })}
          items={Object.fromEntries(scripts)}
        >
          <SelectTrigger id="scheduled-task-script">
            <SelectValue placeholder="Choose a script" />
          </SelectTrigger>
          <SelectPopup>
            {[...scripts].map(([path, name]) => (
              <SelectItem key={path} value={path} label={name}>
                <span className="block">{name}</span>
                {name === path ? null : (
                  <span className="block font-mono text-xs text-muted-foreground">{path}</span>
                )}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
        {data !== null && scripts.size === 0 ? (
          <p className="text-xs text-muted-foreground">
            There are no scripts yet. Choose a folder under Scripts in the side panel first.
          </p>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="scheduled-task-script-channel">Afterwards</Label>
        <Select
          value={draft.channelId || NO_POST}
          onValueChange={(id) => id !== null && onChange({ channelId: id === NO_POST ? "" : id })}
          items={Object.fromEntries(channels)}
        >
          <SelectTrigger id="scheduled-task-script-channel">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {[...channels].map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {draft.channelId ? (
          <p className="text-xs text-muted-foreground">
            Each run replaces the post. After a run that failed or printed nothing the post stays as
            it was and says so.
          </p>
        ) : null}
      </div>
    </>
  );
}
