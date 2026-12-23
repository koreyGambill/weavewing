import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openThreadQuestions } from "../questions/openThreadQuestions";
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
export function useGoalDoubts({ environmentId, unreadable, unavailable, links }: Doubts) {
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
  const reasons = useGoalDoubts(doubts);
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

/** Every reason a question tagged with the goal might be missing, for a thread list to explain. */
export function GoalDoubtList(doubts: Doubts) {
  const reasons = useGoalDoubts(doubts);
  if (reasons.length === 0) return null;
  return (
    <ul aria-label="Why questions may be missing" className="text-muted-foreground">
      {reasons.map((reason) => (
        <li key={reason} className="first-letter:uppercase">
          {`${reason}, so questions tagged there may not show.`}
        </li>
      ))}
    </ul>
  );
}
