import { useAtomValue } from "@effect/atom-react";
import {
  goalCappedFlagThreads,
  goalFlags,
  type GoalFlag,
  type GoalFlagThread,
} from "@weave/client-runtime/state/thread-flags";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { ChevronDownIcon, ChevronRightIcon, FlagIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { RelativeTime } from "../RelativeTime";
import { EarlierFlags } from "./EarlierFlags";
import { FlagDetail } from "./FlagDetail";
import { goalFlagIndexAtom } from "./threadFlags-web-state";

const flagKey = (entry: GoalFlag) => `${scopedThreadKey(entry.thread)}:${entry.flag.ref}`;

/**
 * Passages flagged for a goal. Open ones are listed; received and dismissed ones fold below so
 * they stay reachable. A row opens its passage in place, so the chat beside it and its draft stay.
 */
export function GoalFlagList({
  environmentId,
  groupId,
  goalThreadIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
  /** Threads working on the goal, whose older flags may need a read of their workspace. */
  readonly goalThreadIds: ReadonlyArray<ThreadId>;
}) {
  const index = useAtomValue(goalFlagIndexAtom);
  const listed = goalFlags(index, environmentId, groupId);
  const capped = goalCappedFlagThreads(index, environmentId, groupId, goalThreadIds);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  if (listed.length === 0 && capped.length === 0) return null;
  const open = listed.filter((entry) => entry.flag.state === "open");
  const settled = listed.filter((entry) => entry.flag.state !== "open");
  // A flag received or dismissed while open stays open under the fold, until the fold is closed.
  const historyShown = historyOpen || settled.some((entry) => flagKey(entry) === expanded);
  const toggleHistory = () => {
    setHistoryOpen(!historyShown);
    if (historyShown && !open.some((entry) => flagKey(entry) === expanded)) setExpanded(null);
  };
  const rows = (entries: ReadonlyArray<GoalFlag>, onChanged?: () => void) =>
    entries.map((entry) => (
      <GoalFlagRow
        key={flagKey(entry)}
        entry={entry}
        expanded={expanded === flagKey(entry)}
        onToggle={() => setExpanded(expanded === flagKey(entry) ? null : flagKey(entry))}
        {...(onChanged === undefined ? {} : { onChanged })}
      />
    ));
  const history = settled.length + capped.length;
  return (
    <section aria-label="Flagged for you" className="space-y-1">
      {open.length > 0 ? <ul className="space-y-1">{rows(open)}</ul> : null}
      {history > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={historyShown}
            onClick={toggleHistory}
            className="flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {historyShown ? (
              <ChevronDownIcon aria-hidden className="size-3" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3" />
            )}
            Received and dismissed
            {settled.length > 0 ? <span className="tabular-nums">{settled.length}</span> : null}
          </button>
          {historyShown ? (
            <>
              {settled.length > 0 ? <ul className="space-y-1">{rows(settled)}</ul> : null}
              {capped.map((thread) => (
                <EarlierGoalFlags
                  key={`${thread.environmentId}:${thread.id}`}
                  thread={thread}
                  groupId={groupId}
                  listed={listed}
                  rows={rows}
                />
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** A capped thread's goal flags its shell no longer lists, read only once the user asks. */
function EarlierGoalFlags({
  thread,
  groupId,
  listed,
  rows,
}: {
  readonly thread: GoalFlagThread;
  readonly groupId: string;
  readonly listed: ReadonlyArray<GoalFlag>;
  readonly rows: (entries: ReadonlyArray<GoalFlag>, onChanged?: () => void) => ReactNode;
}) {
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const key = scopedThreadKey(ref);
  return (
    <EarlierFlags
      thread={ref}
      title={thread.title}
      groupId={groupId}
      listed={listed
        .filter((entry) => scopedThreadKey(entry.thread) === key)
        .map((entry) => entry.flag)}
    >
      {(earlier, refresh) => (
        <ul className="space-y-1">
          {rows(
            earlier.map((flag) => ({ thread: ref, threadTitle: thread.title, flag })),
            refresh,
          )}
        </ul>
      )}
    </EarlierFlags>
  );
}

function GoalFlagRow({
  entry,
  expanded,
  onToggle,
  onChanged,
}: {
  readonly entry: GoalFlag;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onChanged?: () => void;
}) {
  const { thread, threadTitle, flag } = entry;
  const settled = flag.state !== "open";
  return (
    <li
      className="rounded-md border-s-2 border-info bg-accent/40 data-[settled]:border-border data-[settled]:bg-transparent"
      data-settled={settled || undefined}
    >
      <button
        type="button"
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onToggle}
      >
        <FlagIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-foreground">{`${flag.ref} ${flag.reason}`}</span>
          <span className="block truncate text-muted-foreground">
            {threadTitle}
            {" · "}
            {flag.state === "received"
              ? "Got it · "
              : flag.state === "dismissed"
                ? "Dismissed · "
                : ""}
            {"Flagged "}
            <RelativeTime timestamp={flag.since} />
          </span>
        </span>
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded ? (
        <div className="px-2 pt-1 pb-2">
          <FlagDetail
            thread={thread}
            id={flag.ref}
            state={flag.state}
            {...(onChanged === undefined ? {} : { onChanged })}
          />
        </div>
      ) : null}
    </li>
  );
}
