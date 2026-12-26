import { useNavigate, useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { useEnvironments } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { makeRoomBesideSideArea } from "../../toolSidebarStore";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { requestQuestionReveal } from "../questions/questionReveal";
import { SIDE_AREA_WIDE_MEDIA_QUERY } from "../ToolSidebar.logic";
import { noteArcPlace } from "./arcHistory";
import type { GoalRequest, GoalUnavailableLink } from "@weave/client-runtime/goal-requests";
import { goalLineAsk, type GoalAsk } from "@weave/client-runtime/goal-brief";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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

/**
 * Opens a request's question where it can be answered: beside its thread, whose message box sends
 * the answer. Where the panel would cover that box, the question shows in the chat if it has a card there. Back
 * returns to the arc page it was opened from.
 */
export function useOpenGoalRequest() {
  const navigate = useNavigate();
  const router = useRouter();
  return (request: GoalRequest) => {
    noteArcPlace(router);
    makeRoomBesideSideArea();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(request.thread),
    });
    const openInPanel = (arriving: boolean) =>
      openThreadQuestions(request.thread, arriving, {
        tab: "questions",
        key: request.rowKey,
        questionId: request.questionId,
      });
    if (window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches) openInPanel(true);
    // The chat may hold no card for it, as when a handoff carried it over from turns long ago.
    else
      requestQuestionReveal(
        scopedThreadKey(request.thread),
        request.ref,
        () => openInPanel(false),
        false,
      );
  };
}

/**
 * The short text after a goal's name: the first thing it asks, or for a goal marked needs you that
 * asks nothing, what it needs, that plain fact or why it can't be checked. Null otherwise.
 */
export function GoalRequestSummary({
  status,
  need,
  asks,
  doubts,
  onOpen,
}: {
  status: Status;
  need: string | null;
  asks: readonly GoalAsk[];
  doubts: Doubts;
  onOpen: (ask: GoalAsk) => void;
}) {
  const reasons = useGoalDoubts(doubts);
  const line = goalLineAsk(asks);
  if (line)
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="max-w-max min-w-0 grow basis-32 cursor-pointer truncate rounded-sm text-start text-xs text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpen(line.ask)}
            />
          }
        >
          {line.text}
          {line.more > 0 && ` +${line.more}`}
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 break-words">{line.text}</TooltipPopup>
      </Tooltip>
    );
  if (status.kind !== "marked") return null;
  if (need) return <span className="min-w-0 truncate text-xs text-warning-foreground">{need}</span>;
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
