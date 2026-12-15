import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, Group, ScopedThreadRef } from "@weave/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import type { GoalRequest, GoalUnavailableLink } from "@weave/client-runtime/goal-requests";
import type { goalStatus } from "@weave/client-runtime/goals";

type Status = ReturnType<typeof goalStatus>;
type Links = ReadonlyArray<{
  link: { thread: ScopedThreadRef };
  shell: { title: string } | undefined;
}>;

interface Doubts {
  readonly environmentId: EnvironmentId;
  /** Why none of this environment's tagged questions can be read, if so. */
  readonly unreadable: "offline" | "questions off" | null;
  readonly unavailable: readonly GoalUnavailableLink[];
  readonly links: Links;
}

function threadTitleOf(links: Links, thread: ScopedThreadRef) {
  return (
    links.find(
      ({ link }) =>
        link.thread.environmentId === thread.environmentId &&
        link.thread.threadId === thread.threadId,
    )?.shell?.title ?? "a linked thread"
  );
}

/** Each reason a tagged question might be missing here, as a sentence fragment. */
function useDoubts({ environmentId, unreadable, unavailable, links }: Doubts) {
  const { environments } = useEnvironments();
  const label = (id: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === id)?.label ??
    "its environment";
  const reasons: string[] = [];
  if (unreadable === "offline") reasons.push(`${label(environmentId)} is offline`);
  if (unreadable === "questions off")
    reasons.push(`agent questions are off in ${label(environmentId)}`);
  for (const { thread, reason } of unavailable) {
    const title = threadTitleOf(links, thread);
    if (reason === "offline")
      reasons.push(`can't check ${title}: ${label(thread.environmentId)} is offline`);
    if (reason === "questions off")
      reasons.push(
        `can't check ${title}: agent questions are off in ${label(thread.environmentId)}`,
      );
    if (reason === "not loaded") reasons.push(`${title} has not loaded yet`);
    if (reason === "truncated") reasons.push(`${title} has more waiting than it lists`);
  }
  return reasons;
}

/** Opens a request's question in its thread's Waiting, on that question's own row and choice. */
export function useOpenGoalRequest() {
  const navigate = useNavigate();
  return (request: GoalRequest) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(request.thread),
    });
    openThreadQuestions(request.thread, true, {
      tab: "questions",
      key: request.rowKey,
      questionId: request.questionId,
    });
  };
}

/**
 * The short text after a goal's name: the first question tagged with it, or for a goal marked needs
 * you with nothing tagged waiting, that plain fact or why it can't be checked. Null otherwise.
 */
export function GoalRequestSummary({
  status,
  requests,
  doubts,
}: {
  status: Status;
  requests: readonly GoalRequest[];
  doubts: Doubts;
}) {
  const reasons = useDoubts(doubts);
  const [first] = requests;
  if (first)
    return (
      <span className="min-w-0 truncate text-xs text-warning-foreground">
        {`${first.ref} ${first.title}`}
        {requests.length > 1 && (
          <span className="text-muted-foreground">{` · +${requests.length - 1} more`}</span>
        )}
      </span>
    );
  if (status.kind !== "marked") return null;
  return (
    <span className="min-w-0 truncate text-xs text-muted-foreground">
      {`Marked needs you · ${reasons[0] ?? "no question tagged"}`}
    </span>
  );
}

/**
 * Each question tagged with a goal, as a button that opens it in Waiting. Reasons a tagged question
 * could be missing are named, so an empty list never reads as nothing waiting. A goal marked needs
 * you with nothing tagged says so, with when it was marked and a way to clear the mark.
 */
export function GoalRequestList({
  goal,
  status,
  requests,
  doubts,
  onClearMark,
}: {
  goal: Pick<Group, "name" | "statusChangedAt">;
  status: Status;
  requests: readonly GoalRequest[];
  doubts: Doubts;
  /** Absent when the user cannot change the goal. */
  onClearMark: (() => void) | undefined;
}) {
  const open = useOpenGoalRequest();
  const reasons = useDoubts(doubts);
  const marked = status.kind === "marked";
  if (!marked && requests.length === 0 && reasons.length === 0) return null;
  return (
    <div className="space-y-1">
      {requests.length > 0 && (
        <ul aria-label="Waiting on you" className="space-y-1">
          {requests.map((request) => (
            <li key={request.id}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-2 rounded-md border-s-2 border-warning bg-accent/40 px-2 py-1 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => open(request)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-foreground">
                    {`${request.ref} ${request.title}`}
                  </span>
                  <span className="block truncate text-muted-foreground">
                    {request.threadTitle}
                    {request.since && (
                      <>
                        {" · "}
                        <RelativeTime timestamp={request.since} />
                      </>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-center text-muted-foreground">
                  Answer
                  <ChevronRightIcon aria-hidden className="size-3" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {reasons.map((reason) => (
        <p key={reason} className="text-xs text-muted-foreground first-letter:uppercase">
          {`${reason}, so questions tagged there may not show.`}
        </p>
      ))}
      {marked && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <p className="min-w-0 flex-1">
            Marked needs you
            {goal.statusChangedAt && (
              <>
                {" "}
                <RelativeTime timestamp={goal.statusChangedAt} />
              </>
            )}{" "}
            without saying what it needs.
            {reasons.length === 0 && " No question is tagged with this goal."}
          </p>
          {onClearMark && (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Clear the needs-you mark on ${goal.name}`}
              onClick={onClearMark}
            >
              Clear mark
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
