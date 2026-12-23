import type { EnvironmentId } from "@weave/contracts";
import { useId, useState } from "react";
import { cn } from "../../lib/utils";
import { GoalAge } from "./GoalAnswers";
import { ContributorLink, ReporterName } from "./GoalPhaseList";
import {
  evidenceNote,
  evidenceTimeline,
  reportParts,
  type EvidenceItem,
  type PhaseTone,
} from "./goalPhases.logic";
import { GoalPictureGallery } from "./GoalPictureGallery";

/** How many of the latest pieces with pictures show them without a click. */
const OPEN_LIMIT = 3;

const LABEL_TONE: Record<PhaseTone, string> = {
  running: "text-info",
  waiting: "text-warning",
  you: "text-warning",
  good: "text-success",
  bad: "text-destructive",
  quiet: "text-muted-foreground",
};

const DOT: Record<PhaseTone, string> = {
  running: "bg-info",
  waiting: "bg-warning",
  you: "bg-warning",
  good: "bg-success",
  bad: "bg-destructive",
  quiet: "bg-foreground",
};

function EvidenceNote({ item }: { item: EvidenceItem }) {
  const note = evidenceNote(item);
  if (note === null) return null;
  const { before, at, after } = note;
  return (
    <span className="text-xs text-muted-foreground">
      {before}
      {at !== null && (
        <>
          {" "}
          <GoalAge at={at} />
        </>
      )}
      {after}
    </span>
  );
}

function Evidence({
  item,
  current,
  open,
  onToggle,
  last,
  environmentId,
}: {
  item: EvidenceItem;
  current: boolean;
  open: boolean;
  onToggle: () => void;
  last: boolean;
  environmentId: EnvironmentId;
}) {
  const bodyId = useId();
  const { title, label, tone, summary, pictures, contributor, thread, at } = item;
  const { headline, detail } = reportParts(summary);
  const words = title === headline ? detail : [headline, detail].filter(Boolean).join("\n");
  const opens = words !== "" || pictures.length > 0;
  const name = (
    <>
      {label && (
        <span
          className={cn(
            "me-2 text-xs font-semibold",
            current ? LABEL_TONE[tone] : "text-muted-foreground",
          )}
        >
          {label}
        </span>
      )}
      <span className={cn(current ? "font-semibold" : "text-muted-foreground")}>{title}</span>
    </>
  );
  return (
    <li className="relative pb-1 ps-6.5">
      {!last && (
        <span aria-hidden className="absolute start-1.25 top-4 -bottom-3 w-0.5 bg-border" />
      )}
      <span
        aria-hidden
        className={cn(
          "absolute start-0 top-2.75 size-3 rounded-full border-2 border-background",
          current ? DOT[tone] : "bg-muted-foreground",
        )}
      />
      <div
        className={cn(
          "relative flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg px-2 py-1.5",
          opens && "hover:bg-accent/60",
        )}
      >
        <span className="min-w-0 basis-full wrap-anywhere @min-[33rem]/goal:flex-1 @min-[33rem]/goal:basis-0">
          {opens ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={bodyId}
              className="cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              onClick={onToggle}
            >
              {name}
            </button>
          ) : (
            name
          )}
          <span className="block empty:hidden">
            <EvidenceNote item={item} />
          </span>
        </span>
        <span className="flex min-w-0 max-w-full items-baseline gap-3 @min-[33rem]/goal:max-w-1/2">
          {contributor ? (
            <ContributorLink contributor={contributor} quiet />
          ) : (
            <ReporterName thread={thread} />
          )}
          <span className="shrink-0">
            <GoalAge at={at} />
          </span>
        </span>
      </div>
      {opens && open && (
        <div id={bodyId} className="space-y-2.5 px-2 pt-1 pb-3">
          {words && <p className="max-w-[62ch] whitespace-pre-line wrap-anywhere">{words}</p>}
          <div className={cn(!current && "opacity-70")}>
            <GoalPictureGallery files={pictures} environmentId={environmentId} />
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Everything the goal's phases left to look at, newest first. Only what a newer piece replaced, or
 * what is older than the latest build, stands under Earlier. Nothing leaves the list.
 */
export function GoalEvidenceTimeline({
  timeline: { latest, earlier },
  environmentId,
}: {
  timeline: ReturnType<typeof evidenceTimeline>;
  environmentId: EnvironmentId;
}) {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const shown = new Set(
    latest
      .filter(({ pictures }) => pictures.length > 0)
      .slice(0, OPEN_LIMIT)
      .map(({ id }) => id),
  );
  const list = (name: string, about: string, items: readonly EvidenceItem[]) =>
    items.length > 0 && (
      <section aria-label={name}>
        <p className="pb-1">
          <span className="font-semibold">{name}</span>{" "}
          <span className="text-muted-foreground">· {about}</span>
        </p>
        <ol>
          {items.map((item, index) => {
            const open = toggled.get(item.id) ?? shown.has(item.id);
            return (
              <Evidence
                key={item.id}
                item={item}
                current={items === latest}
                open={open}
                onToggle={() => setToggled(new Map(toggled).set(item.id, !open))}
                last={index === items.length - 1}
                environmentId={environmentId}
              />
            );
          })}
        </ol>
      </section>
    );
  return (
    <>
      {list("Latest", "nothing newer replaces it", latest)}
      {list("Earlier", "replaced, or from before the latest build", earlier)}
    </>
  );
}
