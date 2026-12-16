import { useAtomValue } from "@effect/atom-react";
import { goalFlags } from "@weave/client-runtime/state/thread-flags";
import { waitingRowKey } from "@weave/client-runtime/design-groups";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentId } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, FlagIcon } from "lucide-react";

import { buildThreadRouteParams } from "../../threadRoutes";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { RelativeTime } from "../RelativeTime";
import { goalFlagIndexAtom } from "./threadFlags-web-state";

/**
 * Passages flagged for a goal, open or already received, each opening its row in Collaboration,
 * where its source is a click away. Dismissed flags are left out.
 */
export function GoalFlagList({
  environmentId,
  groupId,
}: {
  readonly environmentId: EnvironmentId;
  readonly groupId: string;
}) {
  const flags = goalFlags(useAtomValue(goalFlagIndexAtom), environmentId, groupId);
  const navigate = useNavigate();
  if (flags.length === 0) return null;
  return (
    <ul aria-label="Flagged for you" className="space-y-1">
      {flags.map(({ thread, threadTitle, flag }) => {
        const threadKey = scopedThreadKey(thread);
        return (
          <li key={`${threadKey}:${flag.ref}`}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md border-s-2 border-info bg-accent/40 px-2 py-1 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => {
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(thread),
                });
                openThreadQuestions(thread, true, {
                  tab: "flags",
                  key: waitingRowKey(threadKey, "flags", { key: flag.ref }),
                });
              }}
            >
              <FlagIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-foreground">
                  {`${flag.ref} ${flag.reason}`}
                </span>
                <span className="block truncate text-muted-foreground">
                  {threadTitle}
                  {" · "}
                  {flag.state === "received" ? "Got it " : "Flagged "}
                  <RelativeTime timestamp={flag.since} />
                </span>
              </span>
              <span className="flex shrink-0 items-center text-muted-foreground">
                Open
                <ChevronRightIcon aria-hidden className="size-3" />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
