import type { EnvironmentId, Group, GroupId } from "@weave/contracts";
import { cn } from "../../lib/utils";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openReviews, openReviewsOf, useArcReviewCount } from "./goalReviews";
import { useGoalMutation } from "./state";

/** An offered review's one symbol: outlined, because unlike a question it waits for nobody. */
export function ReviewEye({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      className={cn("size-3.5 shrink-0 text-review", className)}
    >
      <circle cx="10" cy="10" r="8.2" />
      <path d="M4.6 10s2-3.4 5.4-3.4 5.4 3.4 5.4 3.4-2 3.4-5.4 3.4S4.6 10 4.6 10z" />
      <circle cx="10" cy="10" r="1.1" fill="currentColor" />
    </svg>
  );
}

export const reviewsLabel = (count: number) =>
  `${count} ${count === 1 ? "review" : "reviews"} offered`;

/** How many reviews a goal or an arc offers. A press opens them, unless it sits in a button. */
export function ReviewMark({
  goals,
  ...props
}: ReviewTarget & { goals: readonly Pick<Group, "openReviews" | "status">[] }) {
  return (
    <ReviewCount
      {...props}
      count={goals.reduce((total, goal) => total + openReviewsOf(goal).length, 0)}
    />
  );
}

/** The same for a list that knows only the arc, such as the sidebar. */
export function ArcReviewMark({
  environmentId,
  arcId,
}: {
  environmentId: EnvironmentId;
  arcId: GroupId;
}) {
  const count = useArcReviewCount(environmentId, arcId);
  return <ReviewCount {...{ environmentId, arcId, count }} />;
}

interface ReviewTarget {
  environmentId: EnvironmentId;
  goalId?: GroupId;
  arcId?: GroupId;
}

function ReviewCount({ environmentId, count, goalId, arcId }: ReviewTarget & { count: number }) {
  if (count === 0) return null;
  const opens = goalId !== undefined || arcId !== undefined;
  const body = (
    <>
      <ReviewEye />
      {count > 1 && <span className="text-2xs tabular-nums">{count}</span>}
    </>
  );
  const look = "flex h-5 shrink-0 items-center gap-0.5 rounded-sm text-review";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opens ? (
            <button
              type="button"
              aria-label={`${reviewsLabel(count)}, open`}
              className={cn(
                look,
                "cursor-pointer outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              )}
              onClick={(event) => {
                event.stopPropagation();
                openReviews(environmentId, {
                  ...(goalId === undefined ? {} : { goalId }),
                  ...(arcId === undefined ? {} : { arcId }),
                });
              }}
              onKeyDown={(event) => event.stopPropagation()}
            />
          ) : (
            <span role="img" aria-label={reviewsLabel(count)} className={look} />
          )
        }
      >
        {body}
      </TooltipTrigger>
      <TooltipPopup>{reviewsLabel(count)}</TooltipPopup>
    </Tooltip>
  );
}

const LIST_LIMIT = 3;

/** The reviews offered on a goal, under what waits for the user. */
export function OfferedReviews({
  environmentId,
  goal,
}: {
  environmentId: EnvironmentId;
  goal: Group;
}) {
  const mutation = useGoalMutation(environmentId);
  const reviews = openReviewsOf(goal);
  const open = (first: (typeof reviews)[number]) =>
    openReviews(environmentId, { goalId: goal.id, first: first.id });
  return (
    <>
      {reviews.slice(0, LIST_LIMIT).map((review) => (
        <dd key={review.id} className="flex min-w-0 items-start gap-2">
          <span className="flex h-5 items-center">
            <ReviewEye />
          </span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="sr-only">Review offered: </span>
            {review.question}{" "}
            <span className="text-2xs whitespace-nowrap text-muted-foreground">
              <RelativeTime timestamp={review.offeredAt} />
            </span>
          </span>
          <span className="flex min-h-5 shrink-0 items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              aria-label={`Review: ${review.question}`}
              onClick={() => open(review)}
            >
              Review
            </Button>
            {mutation.allowed && (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={mutation.pending}
                aria-label={`No need: ${review.question}`}
                onClick={() =>
                  void mutation.change({
                    type: "group.answer-review",
                    groupId: goal.id,
                    reviewId: review.id,
                    answer: { kind: "no_need" },
                  })
                }
              >
                No need
              </Button>
            )}
          </span>
        </dd>
      ))}
      {reviews.length > LIST_LIMIT && (
        <dd className="-ms-2">
          <Button size="xs" variant="ghost-muted" onClick={() => open(reviews[LIST_LIMIT]!)}>
            {reviews.length - LIST_LIMIT} more
          </Button>
        </dd>
      )}
      {mutation.error && <dd role="alert">{mutation.error}</dd>}
    </>
  );
}
