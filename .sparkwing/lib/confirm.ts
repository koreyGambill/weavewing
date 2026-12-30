import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { git } from "./checkout.ts";
import { failingTestFiles, type TestFile } from "./suites.ts";

/** Text safe inside a Markdown table cell. */
export function markdownCell(text: string): string {
  return text.replace(/[\\|`]/g, "\\$&").replace(/\s+/g, " ");
}

/** Appends to an absolute report file, refusing to follow a symlink there. */
export function appendReport(file: string, text: string): void {
  if (!NodePath.isAbsolute(file)) throw new Error(`The report path must be absolute, got "${file}"`);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const { O_APPEND, O_CREAT, O_NOFOLLOW, O_WRONLY } = NodeFS.constants;
  const fd = NodeFS.openSync(file, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o644);
  try {
    NodeFS.writeSync(fd, text);
  } finally {
    NodeFS.closeSync(fd);
  }
}

/** What a finished `suite --full` run found on the commit it tested. */
export interface Tested {
  readonly commit: string;
  readonly failedSuites: readonly string[];
  /** Report rows, `<log> | <file>`, of the files that failed. */
  readonly failures: readonly string[];
}

/**
 * Reads a child's evidence directory. Undefined when a suite did not reach its tests, because a
 * child that could not plan, was stopped or crashed says nothing about main.
 */
export function readTested(logs: string): Tested | undefined {
  const finished = NodePath.join(logs, "results.json");
  if (!NodeFS.existsSync(finished)) return undefined;
  const record = JSON.parse(NodeFS.readFileSync(finished, "utf8"));
  const results = Object.entries<unknown>(record.results ?? {});
  if (results.length === 0 || results.some(([, result]) => result !== "passed" && result !== "failed")) return undefined;
  const failedSuites = results.filter(([, result]) => result === "failed").map(([suite]) => suite);
  const passedAgain = new Set((record.passedAgain ?? []).map(({ log, file }: TestFile) => `${log}\0${file}`));
  const stillFailing = failingTestFiles(logs).filter(({ log, file }) => !passedAgain.has(`${log}\0${file}`));
  const files = stillFailing.map(({ log, file }) => `${markdownCell(log)} | ${markdownCell(file)}`);
  return {
    commit: String(record.commit ?? ""),
    failedSuites,
    failures: files.length > 0 ? files : failedSuites.map((suite) => `${suite} | failed without naming a test file`),
  };
}

/**
 * The newest run in the report: its short commit and the failures somebody already knows about.
 * A failure whose post did not go out is left out, so the next night tries to post it again.
 */
export function lastNight(file: string): { readonly commit: string; readonly known: ReadonlySet<string> } | undefined {
  if (!NodeFS.existsSync(file)) return undefined;
  const text = NodeFS.readFileSync(file, "utf8");
  const heading = [...text.matchAll(/^## \S+: daily confirmation of \S+ ([0-9a-f]+)$/gm)].at(-1);
  if (!heading) return undefined;
  const section = text.slice(heading.index + heading[0].length).split(/^## /m)[0]!;
  const rows = [...section.matchAll(/^\| (.+) \|$/gm)].map(([, row]) => row!);
  const known = rows
    .filter((row) => !/^(Log|---) \|/.test(row) && !row.endsWith(" | not posted"))
    .map((row) => row.replace(/ \| (posted|known)$/, ""));
  return { commit: heading[1]!, known: new Set(known) };
}

/**
 * The web test files that failed in the newest completed night, as paths in the repository, or the
 * whole web app when the suite failed without naming one.
 */
export function redOnMain(file: string): string[] {
  if (!NodeFS.existsSync(file)) return [];
  const newest = NodeFS.readFileSync(file, "utf8").split(/^## /m).at(-1)!;
  return [...newest.matchAll(/^\| (?:test-web|test-renders|web) \| (.+?) \| [^|]+ \|$/gm)].map(([, name]) =>
    name!.startsWith("src/") ? `apps/web/${name!.replace(/\\([\\|`])/g, "$1")}` : "apps/web/",
  );
}

/** The first lines and how many more there are, which keeps a post inside the Feed's size limit. */
function shortened(lines: readonly string[], limit = 15): readonly string[] {
  return lines.length > limit ? [...lines.slice(0, limit), `and ${lines.length - limit} more`] : lines;
}

/** The heads origin/main moved through after `since`, newest first, from this clone's reflog. */
export function landingsSince(root: string, since: string): string[] {
  const heads = git(root, "log", "--walk-reflogs", "--format=%H %h %s", "refs/remotes/origin/main")
    .split("\n")
    .map((line) => ({ hash: line.slice(0, line.indexOf(" ")), shown: line.slice(line.indexOf(" ") + 1) }));
  const end = heads.findIndex(({ hash }) => hash.startsWith(since));
  if (end === -1) return [`Unknown: this clone's reflog no longer reaches ${since}.`];
  return heads.slice(0, end).map(({ shown }) => shown);
}

/** The launcher the desktop app maintains; a `weavewing` on PATH can be an older install. */
function weavewingCommand(): string {
  const app = NodePath.join(NodeOS.homedir(), ".weave/command/weavewing");
  return NodeFS.existsSync(app) ? app : "weavewing";
}

/** Posts through the running app's own command line, which needs no stored credential. */
export function postToFeed(title: string, body: string, command = weavewingCommand()): void {
  runCommand(command, ["channel", "post", "weavewing-nightly", "--title", title, "--outcome", "fail", "--body", body]);
}

/** Beside the report, outside the repository: who hears of a red night, and where flaky files are listed. */
export const nightlyContacts = (report: string) => NodePath.join(NodePath.dirname(report), "nightly.json");

/** Where confirm-main collects failing files unless told otherwise. */
export const knownFailuresFile = () =>
  NodePath.join(NodeOS.homedir(), ".xwing/evidence/projects/weavewing/main-green/known-main-failures.md");

function contact(file: string, name: "thread" | "ticket"): string {
  const value: unknown = NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8"))[name] : undefined;
  if (typeof value !== "string" || !value || value.startsWith("-")) throw new Error(`${file} names no ${name}`);
  return value;
}

function runCommand(command: string, args: readonly string[]): void {
  const { error, status, stderr } = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim() || `${command} exited with ${status}`);
}

/** Sends the message to the thread `contacts` names, which starts its next turn. */
export function wakeThread(contacts: string, text: string, command = weavewingCommand()): void {
  runCommand(command, ["thread", "send", contact(contacts, "thread"), text]);
}

/** Adds one line per file that passed only on its own to the ticket `contacts` names. */
export function listFlaky(contacts: string, commit: string, files: readonly TestFile[], command = "bitwing"): void {
  if (files.length === 0) return;
  const lines = files.map(({ log, file }) => `- ${log}: ${file} failed in the complete run on ${commit.slice(0, 10)} and passed on its own`);
  runCommand(command, ["ticket", "comment", "-i", contact(contacts, "ticket"), "-m", lines.join("\n")]);
}

/** The newest commit in the range that touched a failing row's test file or a file it sits beside. */
export function likelyCommit(root: string, since: string, until: string, row: string): string | undefined {
  const [log = "", file = ""] = row.split(" | ");
  if (!/\.(test|renders)\.[cm]?tsx?$/.test(file)) return undefined;
  const app = log === "test-server" ? "apps/server/" : /^test-(web|renders)$/.test(log) ? "apps/web/" : "**/";
  const beside = file.replace(/(\.(browser|integration))?\.(test|renders)\.[cm]?tsx?$/, "");
  try {
    return git(root, "log", "-1", "--no-merges", "--format=%h %s", `${since}..${until}`, "--", `:(glob)${app}${beside}.*`) || undefined;
  } catch {
    return undefined;
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).trim();

export interface Night {
  readonly branch: string;
  readonly runId: string;
  /** Absolute file that collects each night's failing files. */
  readonly report: string;
  /** The commit to confirm, and whether its last full run passed every suite. */
  readonly head: () => Promise<{ readonly commit: string; readonly passed: boolean }>;
  /** Runs every suite with its evidence in `logs`, rejecting when anything failed. */
  readonly runSuites: (logs: string) => Promise<unknown>;
  readonly logs: string;
  readonly landings: (since: string) => readonly string[];
  readonly post: (title: string, body: string) => void;
  /** Tells the lead about a red night or one that broke off. A green night is silent. */
  readonly wake: (text: string) => void;
  readonly likely: (since: string, until: string, row: string) => string | undefined;
  /** Waits before the second try; rejects when the run is cancelled. */
  readonly pause: () => Promise<void>;
  readonly cancelled: () => boolean;
  readonly info: (text: string) => void;
  readonly warn: (text: string) => void;
}

async function testNight(night: Night, logs: string): Promise<Tested> {
  const head = await night.head();
  if (head.passed) return { commit: head.commit, failedSuites: [], failures: [] };
  try {
    await night.runSuites(logs);
  } catch (error) {
    const tested = readTested(logs);
    if (!tested || tested.failedSuites.length === 0) throw error;
    return tested;
  }
  const tested = readTested(logs);
  if (!tested) throw new Error(`The suites left no complete result in ${logs}`);
  return tested;
}

/**
 * Confirms main or throws saying why it is not confirmed. A run that stops on an error is tried
 * once more after a pause. Files that did not fail the night before are posted once.
 */
export async function confirmNight(night: Night): Promise<void> {
  const tell = (action: () => void, what: string) => {
    try {
      action();
    } catch (error) {
      night.warn(`${what} did not go out: ${message(error)}`);
    }
  };
  let logs = night.logs;
  let tested: Tested;
  try {
    tested = await testNight(night, logs);
  } catch (first) {
    if (night.cancelled()) throw first;
    night.warn(`Stopped on an error, so ${night.branch} is not confirmed; trying once more later: ${message(first)}`);
    await night.pause();
    logs = `${night.logs}-second-try`;
    try {
      tested = await testNight(night, logs);
    } catch (second) {
      const title = "Nightly check of main broke off twice";
      const body = `Nothing is known about ${night.branch} tonight. The last error: ${message(second)}\nLogs: ${logs}`;
      tell(() => night.post(title, body), "The Feed post");
      tell(() => night.wake(`${title}\n\n${body}`), "The message to the lead");
      throw new Error(`${night.branch} is not confirmed: both tries stopped on an error. The last: ${message(second)}`, {
        cause: second,
      });
    }
  }

  const commit = tested.commit.slice(0, 10);
  const previous = lastNight(night.report);
  const heading = `\n## ${new Date().toISOString()}: daily confirmation of ${night.branch} ${commit}\n\n`;
  if (tested.failedSuites.length === 0) {
    if (previous?.commit !== commit || previous.known.size > 0)
      appendReport(night.report, `${heading}Run \`${night.runId}\` found every suite passing.\n`);
    night.info(`${night.branch} ${commit} is confirmed: every suite passed`);
    return;
  }

  const fresh = tested.failures.filter((row) => !previous?.known.has(row));
  let postError: string | undefined;
  if (fresh.length > 0) {
    const files = `${fresh.length} test file${fresh.length === 1 ? "" : "s"}`;
    const body = [
      previous ? `New on ${commit}, not failing on ${previous.commit}:` : `Failing on ${commit}, with no earlier night to compare:`,
      ...shortened(fresh).map((row) => `- ${row.replace(" | ", ": ")}`),
      ...(previous ? ["", `Landed since ${previous.commit}:`, ...shortened(night.landings(previous.commit)).map((line) => `- ${line}`)] : []),
    ].join("\n");
    try {
      night.post(`Nightly check of main: ${files} started failing`, body);
    } catch (error) {
      postError = message(error);
    }
  }
  const named = (rows: readonly string[]) =>
    shortened(
      rows.map((row) => {
        const commitNear = previous && fresh.includes(row) ? night.likely(previous.commit, commit, row) : undefined;
        return `- ${row.replace(" | ", ": ")}${commitNear ? `, likely ${commitNear}` : ""}`;
      }),
    );
  const lasting = tested.failures.filter((row) => !fresh.includes(row));
  tell(
    () =>
      night.wake(
        [
          `Nightly check of main: ${commit} is red.`,
          ...(fresh.length > 0 ? ["", previous ? `New since ${previous.commit}:` : "Failing:", ...named(fresh)] : []),
          ...(lasting.length > 0 ? ["", "Still failing from earlier nights:", ...named(lasting)] : []),
          ...(previous && fresh.length > 0
            ? ["", `Landed since ${previous.commit}:`, ...shortened(night.landings(previous.commit)).map((line) => `- ${line}`)]
            : []),
          "",
          `Logs: ${logs}`,
        ].join("\n"),
      ),
    "The message to the lead",
  );
  const state = (row: string) => (!fresh.includes(row) ? "known" : postError ? "not posted" : "posted");
  const table = `| Log | File | Feed |\n| --- | --- | --- |\n${tested.failures.map((row) => `| ${row} | ${state(row)} |`).join("\n")}\n`;
  appendReport(night.report, `${heading}Run \`${night.runId}\` failed. Logs: \`${logs}\`.\n\n${table}`);
  throw new Error(
    `${night.branch} ${commit} is not confirmed: ${tested.failedSuites.join(", ")} failed, ` +
      `with ${tested.failures.length} failing files, ${fresh.length} of them new. Logs: ${logs}` +
      (postError ? `. The Feed post failed, so the next night posts them again: ${postError}` : ""),
  );
}
