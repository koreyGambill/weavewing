import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { STANDING_APPROVAL_LASTS } from "@weave/provider-core/server/sessionGrant";
import {
  isInsideFolder,
  repeatableCommand,
  type StandingAction,
} from "@weave/provider-core/server/standingApprovals";
import type { ProviderApprovalOption, ProviderApprovalRepeat } from "@weave/contracts";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";

type ClaudeAsk = Pick<
  Parameters<CanUseTool>[2],
  "blockedPath" | "decisionReason" | "defaultToNo" | "matchedAskRule" | "suppressAlwaysAllowRule"
>;

const SHELLS = new Set(["Bash", "PowerShell"]);
const FILE_EDITORS = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"]);

/**
 * What one of Claude's requests could allow beyond itself, to look up, remember and offer. "All
 * commands" never covers a command Claude gives a reason for, since that means it could not check it.
 */
export function claudeStandingApproval(input: {
  readonly toolName: string;
  readonly toolInput: Readonly<Record<string, unknown>>;
  readonly ask: ClaudeAsk;
  readonly threadFolder: string | null;
  /** Where the shell stands now, as the hook reported it for this very call. */
  readonly folder: string | undefined;
}): {
  readonly action: StandingAction;
  readonly options: ReadonlyArray<ProviderApprovalOption>;
  readonly repeat?: ProviderApprovalRepeat;
} {
  const { toolName, toolInput, ask, threadFolder, folder } = input;
  // The user's own ask rules, and asks Claude marks as needing care or as wider, allow nothing.
  if (ask.matchedAskRule !== undefined || ask.suppressAlwaysAllowRule || ask.defaultToNo)
    return { action: {}, options: approvalChoices() };
  const inThread = (path: string | undefined) =>
    path === undefined || (threadFolder !== null && isInsideFolder(threadFolder, path));
  const shell = SHELLS.has(toolName);
  const checked = !ask.decisionReason?.trim() && inThread(ask.blockedPath);
  const kind = shell
    ? ("command" as const)
    : FILE_EDITORS.has(toolName)
      ? ("file-change" as const)
      : ("tool" as const);
  const { command, description: _description, ...flags } = toolInput;
  const exact =
    shell && typeof command === "string" && inThread(ask.blockedPath)
      ? repeatableCommand({ command, folder, threadFolder, flags: { ...flags, toolName } })
      : undefined;
  return {
    action: {
      ...(checked ? { kind: kind === "tool" ? `tool:${toolName}` : kind } : {}),
      ...(exact === undefined ? {} : { exact }),
    },
    options: approvalChoices(
      checked
        ? {
            kind,
            lasts: `${STANDING_APPROVAL_LASTS} Claude still asks when its own check stops something.`,
          }
        : undefined,
    ),
    ...(exact === undefined
      ? {}
      : { repeat: repeatCommand(String(command), STANDING_APPROVAL_LASTS) }),
  };
}
