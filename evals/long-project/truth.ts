// Runs the hidden checks on any commit of a run, in a sandbox without a network.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { readRows } from "./record.ts";
import { bubblewrap } from "./sandbox.ts";

export interface CheckRow {
  readonly feature: string;
  readonly name: string;
  readonly flow: "any" | "first" | "final";
  /** The step of the script that asked for it. */
  readonly since?: string;
  readonly pass: boolean;
  readonly error?: string;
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

/** Checks a folder of shop files. Agents wrote them, so they run without a network or a home. */
export function checkFolder(folder: string): Promise<ReadonlyArray<CheckRow>> {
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
    "--ro-bind",
    folder,
    "/shop",
    "--ro-bind",
    NodePath.join(import.meta.dirname, "hidden"),
    "/hidden",
    "/opt/node/bin/node",
    "/hidden/checks.mjs",
    "/shop",
  ];
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(bubblewrap(), args, {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 180_000,
      killSignal: "SIGKILL",
    });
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
export async function checkCommits(repo: string, commits: ReadonlyArray<string>, file: string) {
  const version = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "hidden/checks.mjs")))
    .digest("hex");
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["--git-dir", NodePath.join(repo, ".git"), ...args], {
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: NodePath.join(repo, "../remotes/shop.git/objects"),
      },
    });
  const treeOf = new Map(
    [...new Set(commits)].map((sha) => [sha, git("rev-parse", `${sha}^{tree}`).toString().trim()]),
  );
  const byTree = new Map<string, ReadonlyArray<CheckRow>>();
  for (const saved of readRows<{ version: string; tree: string; rows: ReadonlyArray<CheckRow> }>(
    file,
  ))
    if (saved.version === version) byTree.set(saved.tree, saved.rows);
  const waiting = [...new Set(treeOf.values())].filter((tree) => !byTree.has(tree));
  const worker = async () => {
    for (let tree = waiting.pop(); tree !== undefined; tree = waiting.pop()) {
      const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-long-check-"));
      try {
        NodeChildProcess.execFileSync("tar", ["-x", "-C", folder], {
          input: git("archive", "--format=tar", tree),
        });
        const rows = await checkFolder(folder);
        byTree.set(tree, rows);
        NodeFS.appendFileSync(file, `${JSON.stringify({ version, tree, rows })}\n`);
      } finally {
        NodeFS.rmSync(folder, { recursive: true, force: true });
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return new Map([...treeOf].map(([sha, tree]) => [sha, byTree.get(tree) ?? []]));
}
