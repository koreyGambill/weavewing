import { receiptFor } from "./suites.ts";

/**
 * What a landing may change only after every suite passed on exactly the tree it lands: the database
 * and who may do what. A path ending in "/" covers the folder. The nightly run covers the rest, so
 * keep this short.
 */
export const COMPLETE_RUN_PATHS = [
  // The database: its migrations, their order and how it is opened.
  "apps/server/src/persistence/Migrations.ts",
  "apps/server/src/persistence/Migrations/",
  "apps/server/src/persistence/Sqlite.ts",
  "apps/server/src/persistence/initializeV2Database.ts",
  "apps/server/src/persistence/reconcileV2PreviewMigration.ts",
  // Sign-in, sessions, pairing, client scopes and managed limits.
  "apps/server/src/auth/",
  "apps/server/src/policy/",
  "packages/contracts/src/auth.ts",
  "packages/contracts/src/clientRpcPermissions.ts",
  // Access modes and approvals.
  "apps/server/src/orchestration-v2/CommandPolicy.ts",
  "apps/server/src/orchestration-v2/RuntimePolicy.ts",
  "apps/server/src/orchestration-v2/approvalAction.ts",
  "apps/server/src/orchestration-v2/approvalAnswer.ts",
  "packages/provider-core/src/server/sessionGrant.ts",
  "packages/provider-core/src/server/standingApprovals.ts",
  // What agents and outside programs may do through MCP.
  "apps/server/src/mcp/McpInvocationContext.ts",
  "apps/server/src/mcp/McpServerSignIn.ts",
  "apps/server/src/mcp/McpToolAccess.ts",
  "apps/server/src/mcp/threadAccess.ts",
] as const;

const TEST_ONLY = /\.(?:test|testkit|fixture)\.[cm]?tsx?$/;

/** The changed files that make a landing need a complete run. Tests alone never do. */
export function needsCompleteRun(files: readonly string[]): string[] {
  return files.filter(
    (file) =>
      !TEST_ONLY.test(file) &&
      COMPLETE_RUN_PATHS.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path)),
  );
}

/**
 * Why a landing must wait, or undefined when it may go on. `tree` is the committed tree that lands,
 * undefined when the checkout has uncommitted files, which no receipt can match.
 */
export function completeRunMissing(input: {
  readonly files: readonly string[];
  readonly tested: { readonly commit: string; readonly tree: string } | undefined;
  readonly receipts: string;
  readonly root: string;
}): string | undefined {
  const causes = needsCompleteRun(input.files);
  if (causes.length === 0) return undefined;
  const why = `This landing changes the database or permissions:\n${causes.map((file) => `  ${file}`).join("\n")}\n`;
  if (!input.tested) return `${why}Commit everything first: a complete run counts only for a committed tree.`;
  const { commit, tree } = input.tested;
  const results = receiptFor(input.receipts, { tree })?.results;
  const failed = Object.entries(results ?? {}).flatMap(([suite, result]) => (result === "passed" ? [] : [suite]));
  if (results && failed.length === 0) return undefined;
  const found = results ? `The complete run on this tree failed in: ${failed.join(", ")}.` : "No complete run has tested exactly this tree.";
  return `${why}${found} Every suite must pass on it first:\n  sparkwing run suite -C ${input.root} --ref ${commit} -- --full --install`;
}
