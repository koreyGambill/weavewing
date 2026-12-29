import { BotIcon, CircleCheckIcon, SirenIcon, UserRoundIcon, XIcon } from "lucide-react";
import { useState, type ReactNode, type Ref } from "react";

import { cn } from "~/lib/utils";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { IncidentView } from "./incidentView";

type Tone = "red" | "neutral" | "amber" | "recovered";

/** Amber means only that the user is needed, so a quieter feed is neutral until then. */
function toneOf({ state, color, need }: IncidentView): Tone {
  if (state === "recovered") return "recovered";
  if (color === "red") return "red";
  return need === null ? "neutral" : "amber";
}

// A tint over the solid background, because a desktop tile can run on behind the banner.
const SURFACE: Record<Tone, string> = {
  red: "border-error/40 from-error-surface to-error-surface",
  neutral: "border-border from-card to-card",
  amber: "border-warning/40 from-warning-surface to-warning-surface",
  recovered: "border-success/40 from-success/8 to-success/8",
};
const MARK: Record<Tone, string> = {
  red: "bg-error text-white",
  neutral: "bg-secondary text-secondary-foreground",
  amber: "bg-warning text-black",
  recovered: "bg-success text-white",
};
const HEADING: Record<Tone, string> = {
  red: "text-error-foreground",
  neutral: "text-foreground",
  amber: "text-warning-foreground",
  recovered: "text-success-foreground",
};

/** The text in full on hover, because the banner keeps its height and cuts what does not fit. */
function Clamped({ text, className }: { text: string; className: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<p className={cn("wrap-anywhere", className)} />}>
        {text}
      </TooltipTrigger>
      <TooltipPopup>
        <span className="line-clamp-12 wrap-anywhere">{text}</span>
      </TooltipPopup>
    </Tooltip>
  );
}

function Fact({
  icon,
  strong = false,
  children,
}: {
  icon: ReactNode;
  strong?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-sm leading-4 [&>svg]:size-4 [&>svg]:shrink-0",
        strong ? "font-medium text-foreground" : "text-muted-foreground",
      )}
    >
      {icon}
      {children}
    </div>
  );
}

export const whoIsOnIt = ({ worker, state }: IncidentView) => {
  if (state === "recovered") return worker === null ? "No agent worked on it" : "worked on it";
  if (worker === null) return "Nobody is on it yet";
  if (worker.working === null) return "took it on";
  return worker.working ? "is on it" : "stopped, nobody is on it";
};

/** Empty until it is known whether the agent on it still works, because then the user is needed. */
export const whatIsNeeded = ({ need, needBy, state, worker }: IncidentView) =>
  need !== null
    ? `Your turn${needBy === null ? "" : `, says ${needBy}`}: ${need}`
    : state === "recovered"
      ? "Nothing left for you to do"
      : worker?.working === null
        ? ""
        : "Nothing needed from you";

const SPOKEN_LENGTH = 200;
const spoken = (text: string) => {
  const line = text.trim().replace(/\s+/g, " ");
  if (line.length > SPOKEN_LENGTH) return `${line.slice(0, SPOKEN_LENGTH).trimEnd()}…`;
  return /[.!?…]$/.test(line) ? line : `${line}.`;
};

/**
 * What a screen reader hears: everything about a new incident, then only the facts that changed.
 * How long it has lasted and when it was updated are never read out, because they always change.
 */
function incidentAnnouncement(
  previous: { readonly incident: IncidentView; readonly others: number } | null,
  { incident, others }: { readonly incident: IncidentView; readonly others: number },
): string {
  const facts = (view: IncidentView, count: number) => [
    view.title,
    view.summary,
    view.endedBy !== null
      ? `Reported by ${view.endedBy}`
      : view.author === ""
        ? ""
        : `Written by ${view.author}`,
    view.worker === null ? whoIsOnIt(view) : `${view.worker.name} ${whoIsOnIt(view)}`,
    whatIsNeeded(view),
    count === 0
      ? "No other incident is open"
      : count === 1
        ? "1 more incident is open"
        : `${count} more incidents are open`,
  ];
  const now = facts(incident, others);
  const same = previous?.incident.id === incident.id;
  const before = same ? facts(previous.incident, previous.others) : [];
  const fresh = now.filter(
    (fact, index) => fact !== "" && fact !== before[index] && (same || index < 5 || others > 0),
  );
  if (fresh.length === 0) return "";
  const opening = !same
    ? incident.state === "recovered"
      ? "Recovered."
      : incident.color === "red"
        ? "Urgent incident."
        : "Incident."
    : incident.state === "recovered" && previous.incident.state !== "recovered"
      ? "Recovered."
      : null;
  return [...(opening === null ? [] : [opening]), ...fresh.map(spoken)].join(" ");
}

/**
 * Speaks for the banner. It stays mounted while no banner shows, because a screen reader hears only
 * changes to a region it already knows.
 */
export function IncidentAnnouncer({
  incident,
  others,
}: {
  /** Null while no banner shows. */
  incident: IncidentView | null;
  others: number;
}) {
  const [last, setLast] = useState<{
    readonly shown: { readonly incident: IncidentView; readonly others: number } | null;
    readonly text: string;
  }>({ shown: null, text: "" });
  if (incident !== null && (last.shown?.incident !== incident || last.shown.others !== others)) {
    const shown = { incident, others };
    setLast({ shown, text: incidentAnnouncement(last.shown, shown) || last.text });
  }
  return (
    <div role="status" className="sr-only">
      {last.text}
    </div>
  );
}

/**
 * The banner of the most urgent open incident. It floats over the page, and its height depends only
 * on its size and the window.
 */
export function IncidentBanner({
  incident,
  others,
  onOpen,
  onShowAll,
  onHide,
}: {
  incident: IncidentView;
  /** Open incidents that this one stands before. */
  others: number;
  onOpen: () => void;
  onShowAll: () => void;
  onHide: (byKeyboard: boolean) => void;
}) {
  const { worker, need } = incident;
  const recovered = incident.state === "recovered";
  const tone = toneOf(incident);
  const large = incident.size === "large";
  const who = whoIsOnIt(incident);
  const todo = whatIsNeeded(incident);
  // The second press of a double click must not act on the incident that comes next.
  const once =
    (act: (byKeyboard: boolean) => void) =>
    ({ detail }: { detail: number }) =>
      detail > 1 ? undefined : act(detail === 0);
  return (
    <section
      aria-label="Incident"
      tabIndex={-1}
      data-incident-size={incident.size}
      className={cn(
        "popover-elevation pointer-events-auto grid w-full max-w-4xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-2 overflow-hidden rounded-xl border bg-background bg-linear-to-r px-3 transition-colors duration-200 sm:px-4",
        large
          ? "h-48 grid-rows-[auto_minmax(0,1fr)_auto] gap-y-1 py-2.5 sm:h-32"
          : "h-16 items-center sm:h-12",
        SURFACE[tone],
      )}
    >
      <div
        className={cn(
          "col-start-1 row-start-1 me-1 flex size-8 items-center justify-center rounded-lg transition-colors duration-200 [&>svg]:size-4",
          large && "row-end-2 sm:row-end-4",
          MARK[tone],
        )}
      >
        {recovered ? <CircleCheckIcon aria-hidden /> : <SirenIcon aria-hidden />}
      </div>
      <div
        className={cn(
          "col-start-2 row-start-1 min-w-0",
          large && "col-end-4 self-center sm:col-end-3",
        )}
      >
        <Clamped
          text={incident.title}
          className={cn(
            "font-semibold",
            large
              ? "line-clamp-2 text-base leading-5 sm:line-clamp-1"
              : cn(
                  "text-sm leading-4 sm:line-clamp-1",
                  need === null ? "line-clamp-2" : "line-clamp-1",
                ),
            HEADING[tone],
          )}
        />
        {large || incident.author === "" ? null : (
          <div className="flex min-w-0 flex-col text-xs text-muted-foreground sm:flex-row sm:gap-1.5">
            {need === null ? null : (
              <Clamped
                text={todo}
                className="line-clamp-1 min-w-0 font-medium break-all text-foreground"
              />
            )}
            <Clamped
              text={need === null ? incident.updated : `by ${incident.author}`}
              className={cn(
                "line-clamp-1 break-all",
                need === null ? "min-w-0" : "sm:max-w-1/2 sm:shrink-0",
              )}
            />
          </div>
        )}
      </div>
      {large ? (
        <>
          <div className="col-start-1 col-end-5 row-start-2 sm:col-start-2">
            <Clamped
              text={incident.summary}
              className="line-clamp-2 text-sm leading-5 text-foreground"
            />
            <p className="truncate text-xs text-muted-foreground">
              {incident.duration} · {incident.updated}
            </p>
          </div>
          <div className="col-start-1 col-end-3 row-start-3 flex min-w-0 flex-col gap-1 sm:col-start-2 sm:col-end-5 sm:flex-row sm:gap-5">
            <Fact icon={<BotIcon aria-hidden />}>
              {/* On a phone the name gets its own line when both do not fit; a longer one is cut. */}
              <span className="flex min-w-0 flex-wrap gap-x-1.5 sm:flex-nowrap">
                {worker === null ? null : (
                  <ThreadOpenLink
                    thread={worker.thread}
                    title={worker.name}
                    className="max-w-full min-w-0 truncate font-medium text-foreground underline underline-offset-2"
                  >
                    {worker.name}
                  </ThreadOpenLink>
                )}
                <span className="shrink-0">{who}</span>
              </span>
            </Fact>
            {todo === "" ? null : (
              <Fact icon={<UserRoundIcon aria-hidden />} strong={need !== null}>
                <Clamped
                  text={todo}
                  className="line-clamp-2 min-w-0 sm:line-clamp-1 sm:break-all"
                />
              </Fact>
            )}
          </div>
        </>
      ) : null}
      <div
        className={cn(
          "flex gap-1",
          !large && "col-start-3 row-start-1",
          large &&
            "col-start-3 col-end-5 row-start-3 self-end justify-self-end sm:col-end-4 sm:row-start-1 sm:self-start",
        )}
      >
        {others > 0 ? (
          <Button size="xs" variant="ghost" onClick={once(onShowAll)}>
            {others} more
          </Button>
        ) : null}
        <Button size="xs" variant={need === null ? "outline" : "default"} onClick={once(onOpen)}>
          Open
        </Button>
      </div>
      <div className="col-start-4 row-start-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Hide banner"
                onClick={once(onHide)}
              />
            }
          >
            <XIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            {recovered ? "Hide" : "Shrink to a label. The problem stays open."}
          </TooltipPopup>
        </Tooltip>
      </div>
    </section>
  );
}

/** What stays of a banner that was seen: a label in the title bar, and the way back to it. */
export function IncidentLabel({
  incident,
  count,
  buttonRef,
  onShow,
}: {
  incident: IncidentView;
  count: number;
  buttonRef: Ref<HTMLButtonElement>;
  onShow: () => void;
}) {
  const label = `${incident.title}. ${count === 1 ? "1 incident is" : `${count} incidents are`} still open. Show the banner`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            ref={buttonRef}
            data-incident-label=""
            type="button"
            aria-label={label}
            onClick={onShow}
            className={cn(
              "pointer-events-auto me-2 flex h-6 min-w-6 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-semibold [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&>svg]:size-3.5 [&>svg]:shrink-0",
              MARK[toneOf(incident)],
            )}
          />
        }
      >
        <SirenIcon aria-hidden />
        {count > 1 ? <span>{count}</span> : null}
        <span className="flex min-w-0 gap-1 max-md:hidden">
          {/* A docked side panel shares the title bar, and its own title needs the room. */}
          <span className="max-w-36 truncate [[data-tool-sidebar-layout]:has(>.workspace-tools-panel:not([data-side-area-floating]))_&]:hidden">
            {count > 1 ? "incidents" : `${incident.title}${incident.age && " ·"}`}
          </span>
          {count > 1 ? null : <span className="shrink-0 tabular-nums">{incident.age}</span>}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <span className="line-clamp-12 wrap-anywhere">{label}</span>
      </TooltipPopup>
    </Tooltip>
  );
}
