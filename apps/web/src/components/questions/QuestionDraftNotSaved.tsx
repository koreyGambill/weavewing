import { Button } from "../ui/button";

/** A question's newest draft edit was refused; the card and the answer chip both show this. */
export function QuestionDraftNotSaved(props: {
  readonly questionId: string;
  readonly onRetry: () => void;
}) {
  return (
    <span role="alert" className="flex items-center gap-1.5 text-xs text-destructive-foreground">
      {props.questionId}'s edit is not saved.
      <Button size="xs" variant="outline" onClick={props.onRetry}>
        Retry
      </Button>
    </span>
  );
}
