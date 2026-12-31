import { cn } from "~/lib/utils";

/**
 * Says below the message box why nothing can be sent, once text covers the placeholder that says
 * it first. Its place is kept, so the box does not move with the first letter.
 */
export function AgentSetupReason(props: {
  readonly hint: string;
  readonly isShown: boolean;
  /** The user tried to send. */
  readonly isStressed: boolean;
}) {
  const { hint, isShown, isStressed } = props;
  return (
    <p
      // A new element is read out again.
      key={String(isStressed)}
      role={isStressed ? "alert" : "status"}
      className={cn(
        "px-4 pb-2.5 text-xs",
        isStressed ? "font-medium text-warning-foreground" : "text-muted-foreground",
        !isShown && "invisible",
      )}
    >
      {hint} to send this message.
    </p>
  );
}
