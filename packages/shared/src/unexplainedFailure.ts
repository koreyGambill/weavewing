import {
  PROVIDER_DISPLAY_NAMES,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@weave/contracts";

type Unexplained = NonNullable<OrchestrationV2ProviderFailure["unexplained"]>;
type ErrorTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;

export const agentDisplayName = ({
  displayName,
  driver,
}: Pick<ServerProvider, "displayName" | "driver">): string =>
  displayName?.trim() || (PROVIDER_DISPLAY_NAMES[driver] ?? driver);

/**
 * The words for a failure without a reason. They say what Weavewing saw and what to do next, never a
 * cause. Once the agent has the message, sending it again could make it do the work twice.
 */
export function unexplainedFailureWords(
  { saw, agentHasMessage }: Unexplained,
  agent: string | undefined,
  /** Where the agent is set up, on a phone, whose settings can't do that. */
  computer?: string,
): { readonly title: string; readonly message: string } {
  const name = agent ?? "The agent";
  const check = `check ${agent ?? "the agent"} ${computer ? `on ${computer}` : "in Settings"}.`;
  const goOn = agentHasMessage ? 'Send "continue" to go on.' : "Send your message again.";
  switch (saw) {
    case "stopped":
      return {
        title: `${name} stopped without saying why`,
        message: `${goOn} If it stops again, ${check}`,
      };
    case "ended":
      return {
        title: `${name} closed before it finished`,
        message: `${agentHasMessage ? 'Send "continue" to start it again.' : goOn} If it closes again, ${check}`,
      };
    case "internal":
      return { title: "Weavewing could not finish this turn", message: goOn };
  }
}

/** One line for a failure: its title when nobody named a reason, otherwise the reason. */
export const failureLine = ({ failure, title }: Pick<ErrorTurnItem, "failure" | "title">): string =>
  (failure.unexplained && title) || failure.message;

/**
 * What to show under a failure without a reason, and the button that leads to the agent's settings.
 * Only a status check made after the failure may name a state. Null for any other failure.
 */
export function unexplainedFailureHelp(
  { failure, completedAt }: Pick<ErrorTurnItem, "failure" | "completedAt">,
  providers: ReadonlyArray<ServerProvider>,
  /** See `unexplainedFailureWords`. */
  computer?: string,
): { readonly message: string; readonly button: string; readonly signedOut?: true } | null {
  const { unexplained } = failure;
  const agent = providers.find(({ instanceId }) => instanceId === unexplained?.agentInstanceId);
  if (!unexplained || unexplained.saw === "internal" || !agent) return null;
  const name = agentDisplayName(agent);
  const there = computer ? ` on ${computer}` : "";
  const then = unexplained.agentHasMessage
    ? 'then send "continue".'
    : "then send your message again.";
  const checked =
    agent.enabled &&
    completedAt !== null &&
    Date.parse(agent.checkedAt) > completedAt.epochMilliseconds;
  if (checked && !agent.installed)
    return {
      message: `${name} is not installed now. Install it${there}, ${then}`,
      button: `Check ${name}`,
    };
  if (checked && agent.auth.status === "unauthenticated")
    return {
      message: `${name} is signed out now. Sign in${there}, ${then}`,
      button: `Sign in to ${name}`,
      signedOut: true,
    };
  return {
    message: computer
      ? unexplainedFailureWords(unexplained, name, computer).message
      : failure.message,
    button: `Check ${name}`,
  };
}
