import type { ProviderApprovalOption, ProviderApprovalRepeat } from "@weave/contracts";
import { STANDING_APPROVAL_LASTS } from "@weave/provider-core/server/sessionGrant";
import {
  repeatableCommand,
  type StandingAction,
} from "@weave/provider-core/server/standingApprovals";
import { approvalChoices, repeatCommand } from "@weave/shared/waitingApprovals";

const SHELL = new Set(["bash", "shell"]);
const FOLDER_FIELDS = ["workdir", "cwd", "directory"] as const;

/**
 * What one OpenCode permission could allow beyond itself. OpenCode's own "always" allows a pattern
 * such as `echo *`, and OpenCode 1 keeps it for the whole project, so Weavewing never sends it.
 * OpenCode never says which requests come from the user's own settings, so the choice for all
 * commands notes that, and file changes and other tools have none.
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
  const { command, description: _description, ...flags } = input.toolInput ?? {};
  const [asked, ...others] = FOLDER_FIELDS.flatMap((field) =>
    flags[field] === undefined ? [] : [flags[field]],
  );
  // OpenCode may expand "~" and variables, so such a folder is not known here.
  const known =
    others.length === 0 &&
    (asked === undefined || (typeof asked === "string" && !/[~$%]/.test(asked)));
  const shell = SHELL.has(input.permission.toLowerCase());
  const exact =
    shell && typeof command === "string" && known
      ? repeatableCommand({
          command,
          folder: String(asked ?? "."),
          threadFolder: input.threadFolder,
          flags,
        })
      : undefined;
  return {
    action: { ...(shell ? { kind: "command" } : {}), ...(exact === undefined ? {} : { exact }) },
    options: approvalChoices(
      shell
        ? {
            kind: "command",
            lasts: `${STANDING_APPROVAL_LASTS} It can also cover commands your own OpenCode settings ask about, because OpenCode never says when one of them applies.`,
          }
        : undefined,
    ),
    ...(exact === undefined
      ? {}
      : {
          repeat: repeatCommand(String(command), STANDING_APPROVAL_LASTS),
          prompt: String(command),
        }),
  };
}
