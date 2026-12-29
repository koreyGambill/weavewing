import type { ProviderApprovalOption, ProviderApprovalRepeat } from "@weave/contracts";
import { STANDING_APPROVAL_LASTS } from "@weave/provider-core/server/sessionGrant";
import {
  repeatableCommand,
  type StandingAction,
} from "@weave/provider-core/server/standingApprovals";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";

const SHELL = new Set(["bash", "shell"]);
const FILE_CHANGES = new Set(["edit", "write", "patch", "apply_patch"]);
/** OpenCode's own stops: a path outside the folder, and a call it repeats without progress. */
const ALWAYS_ASKS = new Set(["external_directory", "doom_loop"]);
const FOLDER_FIELDS = ["workdir", "cwd", "directory"] as const;

/**
 * What one OpenCode permission could allow beyond itself. OpenCode's own "always" allows a pattern
 * such as `echo *`, and OpenCode 1 keeps it for the whole project, so Weavewing never sends it.
 */
export function openCodeStandingApproval(input: {
  readonly permission: string;
  /** The tool call that asks, when OpenCode named one. */
  readonly toolInput: Readonly<Record<string, unknown>> | undefined;
  readonly threadFolder: string | undefined;
}): {
  readonly action: StandingAction;
  readonly options: ReadonlyArray<ProviderApprovalOption>;
  readonly repeat?: ProviderApprovalRepeat;
  /** The whole command, which a repeat covers; OpenCode's own text lists only its parts. */
  readonly prompt?: string;
} {
  const permission = input.permission.toLowerCase();
  if (ALWAYS_ASKS.has(permission)) return { action: {}, options: approvalChoices() };
  const kind = SHELL.has(permission)
    ? ("command" as const)
    : FILE_CHANGES.has(permission)
      ? ("file-change" as const)
      : ("tool" as const);
  const { command, description: _description, ...flags } = input.toolInput ?? {};
  const [asked, ...others] = FOLDER_FIELDS.flatMap((field) =>
    flags[field] === undefined ? [] : [flags[field]],
  );
  // OpenCode may expand "~" and variables, so such a folder is not known here.
  const known =
    others.length === 0 &&
    (asked === undefined || (typeof asked === "string" && !/[~$%]/.test(asked)));
  const exact =
    kind === "command" && typeof command === "string" && known
      ? repeatableCommand({
          command,
          folder: String(asked ?? "."),
          threadFolder: input.threadFolder,
          flags,
        })
      : undefined;
  return {
    action: { kind: kind === "tool" ? `tool:${input.permission}` : kind, exact },
    options: approvalChoices({
      kind,
      // OpenCode does not say which requests come from the user's own settings.
      lasts: `${STANDING_APPROVAL_LASTS} This includes what your own OpenCode settings ask about.`,
    }),
    ...(exact === undefined
      ? {}
      : {
          repeat: repeatCommand(String(command), STANDING_APPROVAL_LASTS),
          prompt: String(command),
        }),
  };
}
