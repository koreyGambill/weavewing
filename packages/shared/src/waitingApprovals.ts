import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnCapabilities,
  ProviderRequestKind,
} from "@weave/contracts";

/** Approvals a person can still answer. Questions and sign-ins are not approvals. */
export function waitingApprovals<Request extends OrchestrationV2RuntimeRequest>(
  requests: ReadonlyArray<Request>,
): ReadonlyArray<Request> {
  return requests.filter(
    (request) =>
      request.status === "pending" &&
      request.responseCapability.type === "live" &&
      request.kind !== "user_input" &&
      request.kind !== "auth_refresh" &&
      request.kind !== "dynamic_tool_call",
  );
}

/**
 * Whether steering a turn closes the approvals waiting in it: the provider stops the pending tool
 * to read the message, or the steer restarts the turn. Other providers read the message once the
 * approval is answered.
 */
export function steerClosesApprovals(
  turns:
    | Pick<
        OrchestrationV2TurnCapabilities,
        | "supportsActiveSteering"
        | "activeSteeringInterruptsTools"
        | "activeSteeringAcceptsAttachments"
      >
    | undefined,
  message: { readonly hasAttachments: boolean },
): boolean {
  return (
    turns?.supportsActiveSteering !== true ||
    turns.activeSteeringInterruptsTools === true ||
    (message.hasAttachments && turns.activeSteeringAcceptsAttachments === false)
  );
}

/** What the agent wants to do, to follow "wants to" or "let it". */
export function approvalAction(approval: {
  readonly requestKind: ProviderRequestKind;
  readonly appName?: string | undefined;
}): string {
  switch (approval.requestKind) {
    case "command":
      return "run a command";
    case "file-change":
      return "change files";
    case "file-read":
      return "read a file";
    case "permission":
      return "use a permission";
    case "mcp-elicitation":
      return `use ${approval.appName ?? "an app"}`;
  }
}

const APPROVAL_LINE_MAX_LENGTH = 120;

/** The words an approval's card leads with, as one short line: the agent's purpose, or the command. */
export function approvalLine(approval: {
  readonly purpose?: string | undefined;
  readonly prompt?: string | undefined;
}): string | undefined {
  for (const text of [approval.purpose, approval.prompt]) {
    const line = text?.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const characters = Array.from(line);
    return characters.length > APPROVAL_LINE_MAX_LENGTH
      ? `${characters.slice(0, APPROVAL_LINE_MAX_LENGTH - 1).join("")}…`
      : line;
  }
  return undefined;
}

/** One line naming a waiting approval to an agent, such as "run a command: npm test". */
export function approvalSummary(
  approval:
    | {
        readonly requestKind: ProviderRequestKind;
        readonly appName?: string | undefined;
        readonly prompt?: string | undefined;
      }
    | undefined,
): string {
  if (approval === undefined) return "use a tool";
  const detail = approval.prompt?.replace(/\s+/g, " ").trim() ?? "";
  if (detail === "") return approvalAction(approval);
  return `${approvalAction(approval)}: ${detail.length > 300 ? `${detail.slice(0, 299)}…` : detail}`;
}
