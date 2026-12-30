import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnCapabilities,
  ProviderApprovalOption,
  ProviderApprovalRepeat,
  ProviderRequestKind,
} from "@weave/contracts";

/** The answers a card offers when its provider names none. */
export const STANDARD_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "accept", label: "Approve" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "cancel", label: "Cancel" },
];

/** What the wider choice allows, by the kind of action a provider asks about. */
const EVERYTHING = {
  command: ["Allow all commands", "Every command from this agent, without asking."],
  "file-change": ["Allow all file changes", "Every file change from this agent, without asking."],
  network: ["Allow all network requests", "Every network request from this agent, without asking."],
  tool: ["Allow every use of this tool", "This tool, whenever this agent uses it, without asking."],
} as const;

/** A card's answers with the choice to allow everything of `kind`, or without one. */
export function approvalChoices(
  everything?: { readonly kind: keyof typeof EVERYTHING; readonly lasts: string } | undefined,
): ReadonlyArray<ProviderApprovalOption> {
  return [
    { decision: "accept", label: "Approve once" },
    { decision: "decline", label: "Decline" },
    ...(everything === undefined
      ? []
      : [
          {
            decision: "acceptForSession" as const,
            label: EVERYTHING[everything.kind][0],
            allows: EVERYTHING[everything.kind][1],
            lasts: everything.lasts,
            prominent: true,
          },
        ]),
    { decision: "cancel", label: "Cancel" },
  ];
}

/** The offer to allow this same command again. A long or odd one is above on the card already. */
export function repeatCommand(command: string, lasts: string): ProviderApprovalRepeat {
  const shown = /^[\x20-\x5f\x61-\x7e]{1,60}$/.test(command) ? `\`${command}\`` : "this exact text";
  return { label: "Always allow this command", allows: `Only ${shown} in this folder.`, lasts };
}

/** The same answers, with what the session-wide one allows and when that ends. */
export function withSessionGrant(
  grant: Pick<ProviderApprovalOption, "allows" | "lasts">,
  options = STANDARD_APPROVAL_OPTIONS,
): ReadonlyArray<ProviderApprovalOption> {
  return options.map((option) =>
    option.decision === "acceptForSession" ? { ...option, ...grant } : option,
  );
}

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

const REQUEST_LINE_MAX_LENGTH = 120;

/** The first of `texts` that says something, as one short line. */
export function requestLine(...texts: ReadonlyArray<string | undefined>): string | undefined {
  for (const text of texts) {
    const line = text?.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const characters = Array.from(line);
    return characters.length > REQUEST_LINE_MAX_LENGTH
      ? `${characters.slice(0, REQUEST_LINE_MAX_LENGTH - 1).join("")}…`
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
