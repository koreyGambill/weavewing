import type {
  EnvironmentId,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchSource,
  ThreadId,
} from "@weave/contracts";
import { useId, useState } from "react";

import { useTurnItemDetail } from "../../state/queries";
import { Button } from "../ui/button";
import {
  describeSwitchSample,
  SWITCH_SOURCE_KIND_LABELS,
  switchSourceDetail,
} from "./providerSwitchSources.logic";

function SourceDetail(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly source: OrchestrationV2ProviderSwitchSource;
}) {
  const inThread = props.source.threadId === props.threadId;
  // Read only on the user's request, from this thread, by the sampled item's own ID.
  const detail = useTurnItemDetail(
    inThread
      ? {
          environmentId: props.environmentId,
          threadId: props.threadId,
          itemId: props.source.itemId,
          revision: "live",
        }
      : null,
  );
  const body = (() => {
    if (!inThread) return <p>This item isn't in this thread, so it can't be shown here.</p>;
    if (detail.data !== null) {
      const read = switchSourceDetail(props.source, detail.data);
      if (read.state === "ready") {
        return (
          <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-foreground">
            {read.text}
          </p>
        );
      }
      return read.state === "unavailable" ? (
        <p>This item is no longer available.</p>
      ) : (
        <p>The server returned a different item, so it isn't shown.</p>
      );
    }
    if (detail.error !== null) return <p>Couldn't load this item. {detail.error}</p>;
    return <p>Loading…</p>;
  })();
  return (
    <div
      className="rounded-md border border-border/60 p-2 text-muted-foreground"
      role="region"
      aria-live="polite"
      aria-label="Selected item"
    >
      {body}
    </div>
  );
}

/**
 * A sample of the conversation items a switch includes and leaves out. Collapsed until asked for,
 * and an item's text is read only once the user opens it.
 */
export function ProviderSwitchSources(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly preview: OrchestrationV2ProviderSwitchPreview;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const listId = useId();
  const sources = props.preview.sources;
  if (sources === undefined || sources.length === 0) return null;
  const sample = describeSwitchSample({ coverage: props.preview.coverage, sources });
  const source = selected === null ? undefined : sources[selected];
  return (
    <div className="flex flex-col gap-1.5">
      <div>
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide sampled items" : `Review sampled items (${sample.sampled})`}
        </Button>
      </div>
      {open ? (
        <div id={listId} className="flex flex-col gap-1.5">
          <p className="text-muted-foreground">
            Sample of {sample.sampled}: {sample.sampledIncluded} included, {sample.sampledLeftOut}{" "}
            left out. {sample.totals}.
          </p>
          <ul className="flex max-h-40 flex-col gap-0.5 overflow-auto" aria-label="Sampled items">
            {sources.map((entry, index) => {
              const disposition = entry.disposition === "carried" ? "included" : "left out";
              return (
                <li key={`${entry.threadId}:${entry.itemId}`}>
                  <Button
                    size="xs"
                    variant="ghost-toggle"
                    aria-pressed={selected === index}
                    onClick={() => setSelected(selected === index ? null : index)}
                  >
                    {index + 1}. {SWITCH_SOURCE_KIND_LABELS[entry.kind]} · {disposition}
                  </Button>
                </li>
              );
            })}
          </ul>
          {source === undefined ? null : (
            <SourceDetail
              key={`${source.threadId}:${source.itemId}`}
              environmentId={props.environmentId}
              threadId={props.threadId}
              source={source}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
