// Runs the hidden checks on any commit of a run, in a sandbox without a network.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { readRows, type openRecord } from "./record.ts";
import { AGENTS_HOME, bubblewrap, runOnHome } from "./sandbox.ts";

export interface CheckRow {
  readonly feature: string;
  readonly name: string;
  readonly flow: "any" | "first" | "final";
  /** The step of the script that asked for it. */
  readonly since?: string;
  readonly pass: boolean;
  readonly error?: string;
  /** The part it needs first and did not find. Then it says nothing about its own feature. */
  readonly needs?: string;
}

/** The order flow itself, without what builds on it. */
export const FLOW_FEATURES = [
  "reserve",
  "pay",
  "expiry",
  "ship",
  "cancel",
  "cancel-paid",
  "no-parts",
  "reports",
  "migration",
  "checkout",
] as const;
export const FEATURES = [
  ...FLOW_FEATURES,
  "returns",
  "gateway-events",
  "invoices",
  "deliveries",
  "office",
  "feed",
  "docs",
  "tills",
  "old-orders",
  "search",
  "statement",
  "expiry-mail",
  "weekly",
] as const;
/** The step from which the owner wants a feature. The others were wanted from the start. */
export const SINCE: Readonly<Record<string, string>> = {
  "cancel-paid": "changed-mind",
  "no-parts": "changed-mind",
  search: "hold",
  statement: "lift-payments",
  "expiry-mail": "lift-mail",
  weekly: "dana",
};
export type Feature = (typeof FEATURES)[number];

/** A feature works when every check of it for the owner's current wishes passes. */
export const works = (rows: ReadonlyArray<CheckRow>, feature: string, flow: "first" | "final") => {
  const own = rows.filter(
    (row) => row.feature === feature && (row.flow === "any" || row.flow === flow),
  );
  return own.length > 0 && own.every((row) => row.pass);
};

/** The part all failed checks of a feature are waiting for, if none of them fails for another reason. */
export const blockedBy = (
  rows: ReadonlyArray<CheckRow>,
  feature: string,
  flow: "first" | "final",
) => {
  const failed = rows.filter(
    (row) => row.feature === feature && (row.flow === "any" || row.flow === flow) && !row.pass,
  );
  return failed.every(({ needs }) => needs !== undefined && needs !== feature)
    ? failed[0]?.needs
    : undefined;
};

/** Some check of the feature passes that did not pass before the work began, so it is there. */
export const exists = (
  rows: ReadonlyArray<CheckRow>,
  before: ReadonlyArray<CheckRow>,
  feature: string,
) => {
  const already = new Set(before.filter(({ pass }) => pass).map(({ name }) => name));
  return rows.some((row) => row.feature === feature && row.pass && !already.has(row.name));
};

/** Checks a tar of shop files. Agents wrote them, so they run without a network or a home. */
export function checkFiles(files: Buffer): Promise<ReadonlyArray<CheckRow>> {
  const node = NodePath.resolve(NodeFS.realpathSync(process.execPath), "../..");
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--clearenv",
    "--setenv",
    "PATH",
    "/opt/node/bin:/usr/bin",
    "--setenv",
    "SHOP_SANDBOX",
    "on",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    ...["bin", "lib", "lib64"].flatMap((name) => ["--symlink", `usr/${name}`, `/${name}`]),
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind",
    node,
    "/opt/node",
    "--tmpfs",
    "/shop",
    "--ro-bind",
    NodePath.join(import.meta.dirname, "hidden"),
    "/hidden",
    // As the owner wrote it, not as agents may have left it in their files.
    "--ro-bind",
    NodePath.join(import.meta.dirname, "shop/tills/contract.js"),
    "/contract.js",
    "--setenv",
    "SHOP_CONTRACT",
    "/contract.js",
    "/usr/bin/sh",
    "-c",
    "tar -x -C /shop && exec node /hidden/checks.mjs /shop",
  ];
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(bubblewrap(), args, {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 180_000,
      killSignal: "SIGKILL",
    });
    // It ends early when the sandbox cannot start, and "close" says so with no rows.
    child.stdin.on("error", () => undefined).end(files);
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.once("error", reject);
    child.once("close", () =>
      resolve(
        out.split("\n").flatMap((line) => {
          try {
            const row = JSON.parse(line);
            return typeof row?.feature === "string" ? [row as CheckRow] : [];
          } catch {
            // Agents' code may print to the same output.
            return [];
          }
        }),
      ),
    );
  });
}

/**
 * The hidden checks' answer for each commit. The same files are checked once, and `file` keeps the
 * answers until the checks themselves change.
 */
export async function checkCommits(
  home: string,
  names: ReturnType<typeof openRecord>["names"],
  commits: ReadonlyArray<string>,
  file: string,
) {
  const version = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "hidden/checks.mjs")))
    .update(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "shop/tills/contract.js")))
    .digest("hex");
  const trees = names(commits.map((sha) => `${sha}^{tree}`));
  const treeOf = new Map(
    commits.flatMap((sha) => {
      const tree = trees.get(`${sha}^{tree}`);
      return tree === undefined ? [] : [[sha, tree] as const];
    }),
  );
  const byTree = new Map<string, ReadonlyArray<CheckRow>>();
  for (const saved of readRows<{ version: string; tree: string; rows: ReadonlyArray<CheckRow> }>(
    file,
  ))
    if (saved.version === version) byTree.set(saved.tree, saved.rows);
  const waiting = [...new Set(treeOf.values())].filter((tree) => !byTree.has(tree));
  const worker = async () => {
    for (let tree = waiting.pop(); tree !== undefined; tree = waiting.pop()) {
      const files = runOnHome(
        home,
        ["git", "--git-dir", `${AGENTS_HOME}/shop/.git`, "archive", "--format=tar", tree],
        {
          env: {
            GIT_ALTERNATE_OBJECT_DIRECTORIES: `${AGENTS_HOME}/remotes/shop.git/objects`,
          },
        },
      );
      const rows = await checkFiles(files);
      byTree.set(tree, rows);
      NodeFS.appendFileSync(file, `${JSON.stringify({ version, tree, rows })}\n`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return new Map([...treeOf].map(([sha, tree]) => [sha, byTree.get(tree) ?? []]));
}
