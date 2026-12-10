import { useAtomValue } from "@effect/atom-react";
import {
  MAX_CHANNEL_SUBSCRIPTIONS,
  type ChannelEventKind,
  type ChannelSubscription,
  type EnvironmentId,
  GroupId,
  ProjectId,
} from "@weave/contracts";
import { XIcon } from "lucide-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { groupProjectionsAtom } from "../../state/groups";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const events = [
  { value: "goal-finished", label: "Goal finished" },
  { value: "initiative-done", label: "Initiative done" },
] as const satisfies ReadonlyArray<{ value: ChannelEventKind; label: string }>;
const ALL = "all";

function sourceKey(from: ChannelSubscription["from"]): string {
  if (from === undefined) return ALL;
  return from.kind === "project" ? `project:${from.projectId}` : `initiative:${from.groupId}`;
}

/** Lists and edits the server events a channel receives, saved with the channel's settings. */
export function ChannelSubscriptions({
  environmentId,
  value,
  disabled,
  onChange,
}: {
  environmentId: EnvironmentId;
  value: ReadonlyArray<ChannelSubscription>;
  disabled: boolean;
  onChange: (next: ReadonlyArray<ChannelSubscription>) => void;
}) {
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const initiatives = (useAtomValue(groupProjectionsAtom).get(environmentId)?.groups ?? []).filter(
    (group) => group.kind === "initiative",
  );
  const sources = [
    { value: ALL, label: "All projects" },
    ...projects.map((project) => ({
      value: `project:${project.id}`,
      label: `Project: ${project.title}`,
    })),
    ...initiatives.map((group) => ({
      value: `initiative:${group.id}`,
      label: `Initiative: ${group.name}`,
    })),
  ];
  const [draft, setDraft] = useState<{ event: ChannelEventKind; source: string } | null>(null);
  const describe = (subscription: ChannelSubscription) =>
    sources.find((source) => source.value === sourceKey(subscription.from))?.label ??
    (subscription.from?.kind === "project"
      ? "A project that was removed"
      : "An initiative that was removed");

  const add = () => {
    if (!draft) return;
    const [kind, id] = draft.source.split(/:(.*)/s);
    const from: ChannelSubscription["from"] =
      kind === "project"
        ? { kind: "project", projectId: ProjectId.make(id!) }
        : kind === "initiative"
          ? { kind: "initiative", groupId: GroupId.make(id!) }
          : undefined;
    const next = { event: draft.event, ...(from ? { from } : {}) };
    if (
      !value.some(
        (item) => item.event === next.event && sourceKey(item.from) === sourceKey(next.from),
      )
    )
      onChange([...value, next]);
    setDraft(null);
  };

  return (
    <div className="grid gap-1">
      <span>Subscriptions</span>
      <p className="text-xs text-muted-foreground">
        The server posts these events here. Agents never write to this channel because of them.
      </p>
      {value.length > 0 ? (
        <ul aria-label="Subscriptions" className="grid rounded-md border">
          {value.map((subscription) => {
            const event = events.find((item) => item.value === subscription.event)!.label;
            const source = describe(subscription);
            return (
              <li
                key={`${subscription.event}\n${sourceKey(subscription.from)}`}
                className="flex min-w-0 items-center gap-2 border-b px-2 py-1.5 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div>{event}</div>
                  <div className="text-xs text-muted-foreground wrap-anywhere">{source}</div>
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`Remove ${event} from ${source}`}
                  onClick={() => onChange(value.filter((item) => item !== subscription))}
                >
                  <XIcon aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {draft ? (
        <div
          role="group"
          aria-label="Add subscription"
          className="grid gap-2 rounded-md border p-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0">Event</span>
            <Select
              items={events}
              value={draft.event}
              disabled={disabled}
              onValueChange={(event) => {
                if (event) setDraft({ ...draft, event });
              }}
            >
              <SelectTrigger aria-label="Event">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {events.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0">Only from</span>
            <Select
              items={sources}
              value={draft.source}
              disabled={disabled}
              onValueChange={(source) => {
                if (source) setDraft({ ...draft, source });
              }}
            >
              <SelectTrigger aria-label="Only from">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {sources.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={disabled} onClick={add}>
              Add
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || value.length >= MAX_CHANNEL_SUBSCRIPTIONS}
            onClick={() => setDraft({ event: "goal-finished", source: ALL })}
          >
            Add subscription
          </Button>
        </div>
      )}
    </div>
  );
}
