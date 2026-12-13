import { useNavigate } from "@tanstack/react-router";
import type { Group, ScopedThreadRef } from "@weave/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import type { GoalRequest, GoalUnavailableLink } from "./goalRequests";
import type { goalStatus } from "./goals";

type Status = ReturnType<typeof goalStatus>;
type Links = ReadonlyArray<{
  link: { thread: ScopedThreadRef };
  shell: { title: string } | undefined;
}>;

function threadTitleOf(links: Links, thread: ScopedThreadRef) {
  return (
    links.find(
      ({ link }) =>
        link.thread.environmentId === thread.environmentId &&
        link.thread.threadId === thread.threadId,
    )?.shell?.title ?? "a linked thread"
  );
}

function useUnavailableText(links: Links) {
  const { environments } = useEnvironments();
  return ({ thread, reason }: GoalUnavailableLink) => {
    const title = threadTitleOf(links, thread);
    switch (reason) {
      case "offline":
        return `can't check ${title}: ${environments.find((environment) => environment.environmentId === thread.environmentId)?.label ?? "its environment"} is offline`;
      case "not loaded":
        return `${title} has not loaded yet`;
      case "truncated":
        return `${title} has more waiting than it lists`;
    }
  };
}

/** Opens a request's question in its thread's Waiting, on that question's own row. */
export function useOpenGoalRequest() {
  const navigate = useNavigate();
  return (request: GoalRequest) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(request.thread),
    });
    openThreadQuestions(request.thread, true, { tab: "questions", key: request.key });
  };
}

/**
 * The short text after a goal's name: the first question tagged with it, or for a goal marked needs
 * you with nothing tagged waiting, that plain fact. Null when the line has nothing to add.
 */
export function GoalRequestSummary({
  status,
  requests,
  unavailable,
  links,
}: {
  status: Status;
  requests: readonly GoalRequest[];
  unavailable: readonly GoalUnavailableLink[];
  links: Links;
}) {
  const unavailableText = useUnavailableText(links);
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
      {unavailable[0]
        ? `Marked needs you · ${unavailableText(unavailable[0])}`
        : "Marked needs you · no question tagged"}
    </span>
  );
}

/**
 * Each question tagged with a goal, as a button that opens its row in Waiting. Links the client
 * cannot read are named, so an empty list there never reads as nothing waiting. A goal marked needs
 * you with nothing tagged says so, with when it was marked and a way to clear the mark.
 */
export function GoalRequestList({
  goal,
  status,
  requests,
  unavailable,
  links,
  onClearMark,
}: {
  goal: Pick<Group, "statusChangedAt">;
  status: Status;
  requests: readonly GoalRequest[];
  unavailable: readonly GoalUnavailableLink[];
  links: Links;
  /** Absent when the user cannot change the goal. */
  onClearMark: (() => void) | undefined;
}) {
  const open = useOpenGoalRequest();
  const unavailableText = useUnavailableText(links);
  const marked = status.kind === "marked";
  if (!marked && requests.length === 0 && unavailable.length === 0) return null;
  return (
    <div className="space-y-1">
      {requests.length > 0 && (
        <ul aria-label="Waiting on you" className="space-y-1">
          {requests.map((request) => (
            <li key={request.key}>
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
      {unavailable.map((entry) => (
        <p
          key={`${entry.thread.environmentId}:${entry.thread.threadId}`}
          className="text-xs text-muted-foreground first-letter:uppercase"
        >
          {`${unavailableText(entry)}, so questions tagged there may not show.`}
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
            without saying what it needs. No question is tagged with this goal.
          </p>
          {onClearMark && (
            <Button size="xs" variant="ghost" onClick={onClearMark}>
              Clear mark
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
