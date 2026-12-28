import { useAtomValue } from "@effect/atom-react";
import type { ChannelPost, EnvironmentId } from "@weave/contracts";
import { minuteTickMs } from "@weave/client-runtime/clock";

import { useNowMinute } from "../../hooks/useNowMinute";
import { incidentWorkersAtom, postIncidentAtom } from "../../state/channels";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { whatIsNeeded, whoIsOnIt } from "./IncidentBanner";
import { standing } from "./incidentView";

/** How the incident of a post stands, with the user's own way to say that it is over. */
export function PostIncident({
  environmentId,
  post,
  onEnd,
}: {
  environmentId: EnvironmentId;
  post: ChannelPost;
  /** Absent where the reader may not write. */
  onEnd?: (() => void) | undefined;
}) {
  const found = useAtomValue(postIncidentAtom(`${environmentId}:${post.channelId}:${post.id}`));
  const workers = useAtomValue(incidentWorkersAtom);
  const now = minuteTickMs(useNowMinute());
  if (found === null) return null;
  const { view } = standing(found.incident, found.entry, workers, now);
  const news = view.summary !== "" && view.summary !== post.body.trim() ? view.summary : null;
  const over = view.state === "recovered";
  return (
    <section
      aria-label="Incident"
      className="mt-1.5 grid gap-1 rounded-md border bg-card px-2.5 py-2 text-xs text-muted-foreground"
    >
      <p className={over ? "text-success-foreground" : "text-foreground"}>
        {over ? `Over: ${view.title}` : view.duration} · {view.updated}
      </p>
      {news ? <p className="text-sm text-foreground">{news}</p> : null}
      <p>
        {view.worker ? (
          <>
            <ThreadOpenLink
              thread={view.worker.thread}
              title={view.worker.name}
              className="font-medium text-foreground underline underline-offset-2"
            >
              {view.worker.name}
            </ThreadOpenLink>{" "}
          </>
        ) : null}
        {whoIsOnIt(view)}
      </p>
      {over ? null : (
        <p className={view.need === null ? undefined : "font-medium text-foreground"}>
          {whatIsNeeded(view)}
        </p>
      )}
      {over || onEnd === undefined ? null : (
        <Button size="xs" variant="outline" className="justify-self-start" onClick={onEnd}>
          Mark as over
        </Button>
      )}
    </section>
  );
}
