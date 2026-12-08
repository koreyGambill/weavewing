import { GitCommandError, type WorktreeProvider } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";

/** Why this machine refuses a Weave worktree, and what an agent or user should do instead. */
export const worktreeProviderRefusal = (provider: Exclude<WorktreeProvider, "weave">): string =>
  provider === "xwing"
    ? "Weave worktrees are disabled by the `worktreeProvider` server setting (xwing); isolated work uses Xwing environments. Launch a thread with `workspaceStrategy: {type: 'worktree'}` to get a new Xwing environment, or pick one from `weave_xwing_environment_list` and pass `workspaceStrategy: {type: 'xwing_environment', xwingEnvironmentId}`."
    : "Weave worktrees are disabled by the `worktreeProvider` server setting (off). Work in the project checkout, or ask the user to change Settings → Worktrees.";

export const readWorktreeProvider = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  settings.worktreeProvider;

/** Fails unless this machine lets Weave create worktrees. */
export const requireWeaveWorktrees = Effect.fn("worktreeProvider.requireWeaveWorktrees")(function* (
  settings: ServerSettings.ServerSettingsService["Service"],
  operation: string,
  cwd: string,
) {
  const provider = yield* readWorktreeProvider(settings);
  if (provider === "weave") return;
  return yield* new GitCommandError({
    operation,
    command: "git worktree add",
    cwd,
    detail: worktreeProviderRefusal(provider),
  });
});

/** Refusal for paths that recover or roll back a Weave worktree; its message names the setting. */
export class WorktreeProviderDisabledError extends Schema.TaggedError<WorktreeProviderDisabledError>()(
  "WorktreeProviderDisabledError",
  {
    operation: Schema.String,
    worktreeProvider: Schema.Literals(["xwing", "off"]),
    /** The missing worktree's branch, which survives in the project repository. */
    branch: Schema.String,
  },
) {
  override get message(): string {
    if (this.worktreeProvider === "off") return worktreeProviderRefusal("off");
    // `git worktree add` refuses a branch still registered to the deleted worktree.
    return `This thread's Weave worktree is missing, and the \`worktreeProvider\` server setting (xwing) disables Weave worktrees, so it was not recreated. Its branch '${this.branch}' remains in the project repository. To continue it in a new Xwing environment, run \`git worktree prune\` in the project, then launch a thread with \`workspaceStrategy: {type: 'worktree', baseRef: <default branch>, branch: '${this.branch}'}\`.`;
  }
}

export const refuseUnlessWeaveWorktrees = Effect.fn("worktreeProvider.refuseUnlessWeaveWorktrees")(
  function* (
    settings: ServerSettings.ServerSettingsService["Service"],
    operation: string,
    branch: string,
  ) {
    const worktreeProvider = yield* readWorktreeProvider(settings);
    if (worktreeProvider === "weave") return;
    return yield* new WorktreeProviderDisabledError({ operation, worktreeProvider, branch });
  },
);
