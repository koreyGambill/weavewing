import { receiptFor, serverReceiptFor, serverResultFor } from "./suites.ts";

/**
 * What a landing may change only after the server suite passed on exactly the tree it lands: the
 * database and who may do what. A path ending in "/" covers the folder. The nightly run covers the
 * rest, so keep this short.
 */
export const SERVER_RUN_PATHS = [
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

/** The changed files that make a landing need the whole server suite. Tests alone never do. */
export function needsServerRun(files: readonly string[]): string[] {
  return files.filter(
    (file) =>
      !TEST_ONLY.test(file) &&
      SERVER_RUN_PATHS.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path)),
  );
}

/**
 * Why a landing must wait, or undefined when it may go on. `tree` is the committed tree that lands,
 * undefined when the checkout has uncommitted files, which no receipt can match.
 */
export function serverRunMissing(input: {
  readonly files: readonly string[];
  readonly tested: { readonly commit: string; readonly tree: string } | undefined;
  /** Receipts of complete runs, and of the server suite alone. */
  readonly receipts: string;
  readonly serverReceipts: string;
  readonly root: string;
}): string | undefined {
  const causes = needsServerRun(input.files);
  if (causes.length === 0) return undefined;
  const why = `This landing changes the database or permissions:\n${causes.map((file) => `  ${file}`).join("\n")}\n`;
  if (!input.tested) return `${why}Commit everything first: a server run counts only for a committed tree.`;
  const { commit, tree } = input.tested;
  const results = [serverResultFor(input.serverReceipts, tree), receiptFor(input.receipts, { tree })?.results.server];
  if (results.includes("passed")) return undefined;
  const found = results.includes("failed") ? "The server suite failed on this tree." : "The server suite has not run on exactly this tree.";
  return `${why}${found} It must pass there first:\n  sparkwing run suite -C ${input.root} --ref ${commit} -- --suite server --install`;
}

/**
 * What tells check:changed to leave out the server tests of a landing: which run passed every one of
 * them on exactly the tree that lands. Empty, so that all of them run, outside a landing, without such
 * a receipt, and when another run on this tree failed.
 */
export function passedServerSuite(input: {
  readonly landing: boolean;
  readonly tested: { readonly tree: string } | undefined;
  readonly receipts: string;
  readonly serverReceipts: string;
}): { readonly CHECK_CHANGED_SERVER_SUITE: string } {
  const run = () => {
    if (!input.landing || !input.tested) return "";
    const { tree } = input.tested;
    const complete = receiptFor(input.receipts, { tree });
    const receipts = [
      ...(complete?.tree === tree ? [{ ...complete, server: complete.results.server }] : []),
      ...[serverReceiptFor(input.serverReceipts, tree)].filter((receipt) => receipt !== undefined),
    ];
    if (receipts.length === 0 || receipts.some(({ server }) => server !== "passed")) return "";
    const { run, commit, finishedAt } = receipts.at(-1)!;
    return `${run ?? `the run on ${commit.slice(0, 10)}`}, finished ${finishedAt}`;
  };
  return { CHECK_CHANGED_SERVER_SUITE: run() };
}
