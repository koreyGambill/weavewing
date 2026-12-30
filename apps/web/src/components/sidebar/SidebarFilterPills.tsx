import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { BanIcon, XIcon } from "lucide-react";
import { type ReactNode, type RefObject, useLayoutEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { observeResize } from "../../lib/observeResize";
import { Badge } from "../ui/badge";
import { useThreadStates } from "./SidebarArcs";
import { mostUrgentNeed, type SidebarNeed } from "./sidebarArcs.logic";

/** How many of a wrapping line's children are on its first line. */
function useFirstLineCount(contents: string) {
  const [line, setLine] = useState<HTMLElement | null>(null);
  const [count, setCount] = useState(Number.POSITIVE_INFINITY);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts the pills on the first line before paint and recounts through a ResizeObserver
  useLayoutEffect(() => {
    const items = [...(line?.children ?? [])].filter((item) => item instanceof HTMLElement);
    if (!line || !items[0]) return;
    const measure = () => {
      const top = items[0]?.offsetTop;
      setCount(items.filter((item) => item.offsetTop === top).length);
    };
    measure();
    return observeResize([line, ...items], measure);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Other filters mean other pills to count and watch.
  }, [line, contents]);
  return [setLine, count] as const;
}

/** The filters that are on, in one line. Those that do not fit are counted instead. */
export function SidebarFilterPills({
  filters,
  onMore,
  focusRef,
}: {
  filters: ReadonlyArray<{
    kind: string;
    name: string;
    icon?: ReactNode;
    /** Whether it leaves the value out, instead of leaving only it. */
    isHidden?: boolean;
    onClear: () => void;
  } | null>;
  onMore: () => void;
  /** Takes the focus from the last pill. */
  focusRef: RefObject<HTMLElement | null>;
}) {
  const active = filters.filter((filter) => filter !== null);
  const [lineRef, shown] = useFirstLineCount(
    active.map(({ kind, name, isHidden }) => `${kind}:${name}:${isHidden}`).join("\n"),
  );
  if (active.length === 0) return null;
  const hidden = Math.max(0, active.length - shown);
  return (
    <div className="flex items-center gap-1 px-2 pt-1">
      <div
        ref={lineRef}
        role="group"
        aria-label="Filters that are on"
        className="flex h-5.5 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden sm:h-4.5"
      >
        {active.map(({ kind, name, icon, isHidden, onClear }, index) => (
          <Badge
            key={`${kind}:${name}`}
            variant={isHidden ? "outline" : "info-outline"}
            className={cn("max-w-full min-w-0", isHidden && "border-dashed")}
            aria-label={`Clear ${kind.toLowerCase()} filter ${isHidden ? "not " : ""}${name}`}
            inert={index >= shown}
            render={
              <button
                type="button"
                onClick={(event) => {
                  const { nextElementSibling: next, previousElementSibling: previous } =
                    event.currentTarget;
                  const neighbor = next?.matches("[inert]") === false ? next : previous;
                  if (neighbor instanceof HTMLElement) neighbor.focus();
                  else focusRef.current?.focus();
                  onClear();
                }}
              />
            }
          >
            {isHidden ? <BanIcon aria-hidden /> : icon}
            <span className="truncate">{isHidden ? `Not ${name}` : name}</span>
            <XIcon aria-hidden />
          </Badge>
        ))}
      </div>
      {hidden > 0 ? (
        <Badge
          variant="info-outline"
          aria-label={`${hidden} more ${hidden === 1 ? "filter" : "filters"} on, show all`}
          render={<button type="button" onClick={onMore} />}
        >
          +{hidden}
        </Badge>
      ) : null}
    </div>
  );
}

/** Says that the filters hide rows that need the user, and shows the most urgent one. */
export function SidebarFilteredNeeds({
  threads,
  rowOf,
  waitingCards,
  onShow,
}: {
  /** The threads that the list leaves out. */
  threads: readonly EnvironmentThreadShell[];
  /** The row a thread would show in with no filter on, or null where it is not the filters' doing. */
  rowOf: (thread: EnvironmentThreadShell) => EnvironmentThreadShell | null;
  waitingCards: ReadonlySet<string>;
  onShow: (thread: EnvironmentThreadShell) => void;
}) {
  const needs = new Map<EnvironmentThreadShell, SidebarNeed[]>();
  for (const { of: thread, need } of useThreadStates(threads, waitingCards)) {
    const row = need === null ? null : rowOf(thread);
    if (need !== null && row !== null) needs.set(row, [...(needs.get(row) ?? []), need]);
  }
  const urgent = mostUrgentNeed(
    [...needs].flatMap(([of, rowNeeds]) => rowNeeds.map((need) => ({ of, need }))),
  );
  if (urgent === null) return null;
  const { size: needsYou } = needs;
  return (
    <div className="flex px-2 pt-1">
      <button
        type="button"
        onClick={() => onShow(urgent.of)}
        className="cursor-pointer rounded-sm text-start text-xs text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {needsYou} hidden {needsYou === 1 ? "thread needs" : "threads need"} you
      </button>
    </div>
  );
}
