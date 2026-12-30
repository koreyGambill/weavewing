import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { STANDING_APPROVAL_LASTS } from "@weave/provider-core/server/sessionGrant";
import {
  isInsideFolder,
  repeatableCommand,
  type StandingAction,
} from "@weave/provider-core/server/standingApprovals";
import type { ProviderApprovalOption, ProviderApprovalRepeat } from "@weave/contracts";
import { compareSemverVersions, parseSemver } from "@weave/shared/semver";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";

type ClaudeAsk = Pick<
  Parameters<CanUseTool>[2],
  "blockedPath" | "decisionReason" | "defaultToNo" | "matchedAskRule" | "suppressAlwaysAllowRule"
> & {
  /** Claude Code sends both and the SDK passes them on, though its callback type leaves them out. */
  readonly decisionReasonType?: string | undefined;
  /** Names a stop of its own, such as an organization's limit. */
  readonly decisionReasonCode?: string | undefined;
};

/** The tools that run a command. */
const SHELLS = new Set(["Bash", "Monitor", "PowerShell"]);
/**
 * What Claude Code 2.1.356 sends when none of the user's ask rules is behind a request: "other" for
 * most commands, and no type for file changes, web requests and commands that write to a file. Any
 * other type offers nothing: "rule" is such a rule, and "subcommandResults", a command in parts,
 * hides one.
 */
const ORDINARY_TYPES: ReadonlySet<string | undefined> = new Set([undefined, "other"]);
/** The oldest version tested to send types. 2.1.110 sends none, not even for an ask rule. */
const SENDS_TYPES_SINCE = "2.1.150";
/** A rule of the user's that Claude found inside a script, but sends as the type "other". */
const DENIED_IN_SCRIPT = "A permission rule denies a command in this shell -c script";
const FILE_EDITORS = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"]);
/** Tools whose commands "Allow all commands" covers. Monitor's requests were never recorded. */
const COMMANDS = new Set(["Bash", "PowerShell"]);
/** What Claude says about a command that no rule allows. Any other reason is a stop of its own. */
const ORDINARY_REASONS = new Set(["", "This command requires approval"]);
const ALL_COMMANDS_NOTE =
  "It can also cover a command your own rules ask about, when that is wrapped in another one and Claude misses the rule. Claude still asks where it reports a rule, for commands it reports as made of several parts, and when its own check stops something.";

/**
 * What one of Claude's requests could allow beyond itself, to look up, remember and offer. Claude
 * misses an ask rule inside `bash -c` and does not say so, which the choice for all commands notes.
 */
export function claudeStandingApproval(input: {
  readonly toolName: string;
  readonly toolInput: Readonly<Record<string, unknown>>;
  readonly ask: ClaudeAsk;
  readonly threadFolder: string | null;
  /** Where the shell stands now, as the hook reported it for this very call. */
  readonly folder: string | undefined;
  /** The Claude Code that asks, as it reported itself. */
  readonly version: string | undefined;
}): {
  readonly action: StandingAction;
  readonly options: ReadonlyArray<ProviderApprovalOption>;
  readonly repeat?: ProviderApprovalRepeat;
} {
  const { toolName, toolInput, ask, threadFolder, folder, version } = input;
  const sendsTypes =
    version !== undefined &&
    parseSemver(version) !== null &&
    compareSemverVersions(version, SENDS_TYPES_SINCE) >= 0;
  // The user's own ask rules, and asks Claude marks as needing care or as wider, allow nothing.
  if (
    ask.matchedAskRule !== undefined ||
    !ORDINARY_TYPES.has(ask.decisionReasonType) ||
    (ask.decisionReasonType === undefined && !sendsTypes) ||
    ask.decisionReasonCode !== undefined ||
    ask.decisionReason?.includes(DENIED_IN_SCRIPT) ||
    ask.suppressAlwaysAllowRule ||
    ask.defaultToNo
  )
    return { action: {}, options: approvalChoices() };
  const inThread = (path: string | undefined) =>
    path === undefined || (threadFolder !== null && isInsideFolder(threadFolder, path));
  const shell = SHELLS.has(toolName);
  const reason = ask.decisionReason?.trim() ?? "";
  const kind = COMMANDS.has(toolName)
    ? ("command" as const)
    : FILE_EDITORS.has(toolName)
      ? ("file-change" as const)
      : ("tool" as const);
  const checked =
    inThread(ask.blockedPath) &&
    (kind === "command" ? ORDINARY_REASONS.has(reason) : !shell && reason === "");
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
            lasts: `${STANDING_APPROVAL_LASTS} ${
              kind === "command"
                ? ALL_COMMANDS_NOTE
                : "Claude still asks when its own check stops something."
            }`,
          }
        : undefined,
    ),
    ...(exact === undefined
      ? {}
      : { repeat: repeatCommand(String(command), STANDING_APPROVAL_LASTS) }),
  };
}
