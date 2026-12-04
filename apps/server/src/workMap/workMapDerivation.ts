import * as DateTime from "effect/DateTime";
import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import {
  type EnvironmentId,
  type OrchestrationV2DelegateRole,
  type OrchestrationV2DevelopmentEnvironmentUsage,
  type OrchestrationV2ThreadDevelopmentEnvironment,
  type ProjectId,
  type ThreadId,
  type ThreadPullRequestLink,
  type WorkMapDegradedReason,
  type WorkMapEnvironmentSnapshot,
  type WorkMapGateSignal,
  type WorkMapGitSignal,
  type WorkMapLandSignal,
  type WorkMapLaneState,
  type WorkMapParticipantRole,
  type WorkMapParticipantStatus,
  type WorkMapPieceParticipant,
  type WorkMapPieceState,
  type WorkMapPullRequestLink,
  type WorkMapReviewSignal,
  type WorkMapServerLane,
  type WorkMapServerPiece,
  type WorkMapStage,
  type WorkMapTicketLink,
  type XwingEnvironmentDetail,
  type XwingEnvironmentEvent,
  type XwingEnvironmentId,
  type XwingEnvironmentSummary,
} from "@t3tools/contracts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const STALLED_MS = 30 * MINUTE_MS;
const IDLE_TREE_MS = 30 * MINUTE_MS;
const READY_TO_LAND_BLOCK_MS = 3 * HOUR_MS;
const DEFAULT_BRANCH_NAMES = new Set(["main", "master", "HEAD"]);

export interface WorkMapSourceProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultBranch: string | null;
}

export interface WorkMapSourceThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly developmentEnvironment: OrchestrationV2ThreadDevelopmentEnvironment | null;
  readonly linkedDevelopmentEnvironments: ReadonlyArray<OrchestrationV2ThreadDevelopmentEnvironment>;
  readonly parentThreadId: ThreadId | null;
  readonly relationshipToParent: string | null;
  readonly rootThreadId: ThreadId;
  readonly sideChat: boolean;
  readonly delegatedFrom: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  } | null;
  readonly delegateRole: OrchestrationV2DelegateRole | null;
  readonly latestRunStatus: string | null;
  readonly latestRunStartedAt: string | null;
  readonly latestRunCompletedAt: string | null;
  readonly activeRunStatus: string | null;
  readonly blockedOnThreadWait: boolean;
  readonly waitingOnUserCount: number;
  readonly waitingOnUserSince: string | null;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  readonly createdAt?: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly settledAt: string | null;
}

export interface WorkMapSourceSubagent {
  readonly subagentId: string;
  readonly parentThreadId: ThreadId;
  readonly childThreadId: ThreadId | null;
  readonly delegateRole: OrchestrationV2DelegateRole | null;
  readonly title: string | null;
  readonly prompt: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface WorkMapSourceCommand {
  readonly threadId: ThreadId;
  readonly input: string;
  readonly status: string;
  readonly exitCode: number | null;
  readonly outputIndicatesFailure: boolean;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface WorkMapGitCheckResult {
  readonly branch: string | null;
  readonly base: string | null;
  readonly headRevision: string | null;
  /** Committer timestamp (ISO-8601) of `headRevision`, used to detect out-of-band commits. */
  readonly headCommitAt?: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly dirty: boolean;
  /** Set when git ancestry or `git cherry` proved every ahead commit is already in base. */
  readonly allCommitsInBase: "git_ancestry" | "git_cherry" | null;
  /** True when the branch reflog shows distinct commits beyond its creation point. */
  readonly branchMoved?: boolean;
}

export interface WorkMapDerivationInput {
  readonly now: number;
  readonly windowMs: number;
  /** When true (e.g. thread-scoped Links lookup), retain historical landed/archived pieces. */
  readonly includeHistorical?: boolean;
  readonly projects: ReadonlyMap<ProjectId, WorkMapSourceProject>;
  readonly threads: ReadonlyArray<WorkMapSourceThread>;
  readonly subagents: ReadonlyArray<WorkMapSourceSubagent>;
  readonly usageRows: ReadonlyArray<OrchestrationV2DevelopmentEnvironmentUsage>;
  readonly commands: ReadonlyArray<WorkMapSourceCommand>;
  readonly latestFileChangeAtByThread: ReadonlyMap<ThreadId, string>;
  readonly providerSessionKeysByThread: ReadonlyMap<ThreadId, ReadonlySet<string>>;
  readonly xwingAvailable: boolean;
  readonly xwingCatalog: ReadonlyArray<XwingEnvironmentSummary>;
  readonly xwingDetails: ReadonlyMap<XwingEnvironmentId, XwingEnvironmentDetail>;
  readonly xwingEvents: ReadonlyMap<XwingEnvironmentId, ReadonlyArray<XwingEnvironmentEvent>>;
  readonly gitChecks: ReadonlyMap<string, WorkMapGitCheckResult>;
  readonly degraded: ReadonlyArray<WorkMapDegradedReason>;
}

type AnalyzedCommandKind = "land" | "publish" | "gate" | "mutation" | "other";

export interface AnalyzedWorkMapCommand {
  readonly kind: AnalyzedCommandKind;
  readonly label: string;
  readonly dryRun: boolean;
  /** True when a trailing `||`, `;`, `|`, or newline can mask this operation's exit code. */
  readonly outcomeGuarded: boolean;
  readonly sessionRefs: ReadonlyArray<string>;
  readonly paths: ReadonlyArray<string>;
  readonly repoHints: ReadonlyArray<string>;
  readonly branchRefs: ReadonlyArray<string>;
}

const SHELL_WRAPPER = /^\s*(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+(?=["'])([\s\S]*)$/u;
const SHELL_WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(\S)/gu;
const XWING_ENV_PATH_RE = /\/\.xwing\/envs\/(\d+)(?:\/([^/\s'"`;&|]+))?/gu;

type ShellSeparator = "&&" | "||" | ";" | "|" | "\n" | null;

interface ShellSegment {
  readonly text: string;
  readonly followedBy: ShellSeparator;
}

function unwrapShellCommand(input: string): string {
  const [, wrapped] = SHELL_WRAPPER.exec(input) ?? [];
  if (wrapped === undefined) return input;
  return Array.from(
    wrapped.matchAll(SHELL_WORD_PIECE),
    ([, double, single, escaped, bare]) =>
      double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? escaped ?? bare,
  ).join("");
}

function splitShellSegments(script: string): ReadonlyArray<ShellSegment> {
  const segments: ShellSegment[] = [];
  let current = "";
  let quote: string | null = null;
  const push = (followedBy: ShellSeparator) => {
    const trimmed = current.trim();
    if (trimmed !== "") segments.push({ text: trimmed, followedBy });
    else if (segments.length > 0 && followedBy !== null) {
      const last = segments[segments.length - 1]!;
      if (last.followedBy === null) {
        segments[segments.length - 1] = { text: last.text, followedBy };
      }
    }
    current = "";
  };
  for (let i = 0; i < script.length; i++) {
    const ch = script[i] ?? "";
    if (quote !== null) {
      current += ch;
      if (ch === "\\" && quote === '"') current += script[++i] ?? "";
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < script.length) {
      current += ch + (script[++i] ?? "");
      continue;
    }
    const next = script[i + 1] ?? "";
    if (ch === "&" && next === "&") {
      push("&&");
      i++;
      continue;
    }
    if (ch === "|" && next === "|") {
      push("||");
      i++;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "\n") {
      push(ch);
      continue;
    }
    current += ch;
  }
  push(null);
  return segments;
}

function tokenizeSegment(segment: string): ReadonlyArray<string> {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] ?? "";
    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        current += segment[++i] ?? "";
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      current += segment[++i] ?? "";
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current !== "") {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

function stripLeadingEnvAndWrappers(tokens: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx++;
      continue;
    }
    const base = tok.slice(tok.lastIndexOf("/") + 1);
    if (base === "env" || base === "time" || base === "nohup") {
      idx++;
      continue;
    }
    if (base === "timeout" && idx + 1 < tokens.length) {
      idx += 2;
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function flagValue(
  tokens: ReadonlyArray<string>,
  names: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const values: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    for (const name of names) {
      if (tok === name && i + 1 < tokens.length) {
        const val = tokens[i + 1]!;
        if (!val.startsWith("-")) values.push(val);
      } else if (tok.startsWith(`${name}=`)) {
        const val = tok.slice(name.length + 1);
        if (val !== "") values.push(val);
      }
    }
  }
  return values;
}

const KIND_PRIORITY: Record<AnalyzedCommandKind, number> = {
  other: 0,
  mutation: 1,
  gate: 2,
  publish: 3,
  land: 4,
};

function addXwingPathsFromText(
  text: string,
  sessionRefs: Set<string>,
  repoHints: Set<string>,
): void {
  for (const match of text.matchAll(XWING_ENV_PATH_RE)) {
    const envNum = match[1];
    if (envNum) sessionRefs.add(envNum);
    if (match[2]) repoHints.add(match[2]);
  }
}

/**
 * Classifies each segment of a shell command independently so compound commands
 * bind each operation strictly to its own target and detect masked exit codes.
 */
export function analyzeWorkMapCommandOperations(
  input: string,
): ReadonlyArray<AnalyzedWorkMapCommand> {
  const script = unwrapShellCommand(input);
  const segments = splitShellSegments(script);
  const operations: AnalyzedWorkMapCommand[] = [];
  let currentCwd: string | null = null;

  for (let idx = 0; idx < segments.length; idx++) {
    const segment = segments[idx]!;
    const tokens = stripLeadingEnvAndWrappers(tokenizeSegment(segment.text));
    if (tokens.length === 0) continue;
    const exe = tokens[0]!.slice(tokens[0]!.lastIndexOf("/") + 1);
    const hasHelp = tokens.includes("--help") || tokens.includes("-h");
    const hasDryRun = tokens.includes("--dry-run") || tokens.includes("-n");

    if (exe === "cd") {
      const dest = tokens[1];
      if (!dest || dest === "-") currentCwd = null;
      else if (!dest.startsWith("-")) currentCwd = dest;
      continue;
    }

    // Any later `||`, `;`, `|`, or newline can mask this segment's non-zero exit code.
    let outcomeGuarded = false;
    for (let later = idx; later < segments.length; later++) {
      const sep = segments[later]!.followedBy;
      if (sep === "||" || sep === ";" || sep === "|" || sep === "\n") {
        outcomeGuarded = true;
        break;
      }
    }

    const sessionRefs = new Set<string>();
    const paths = new Set<string>();
    const repoHints = new Set<string>();
    const branchRefs = new Set<string>();
    let kind: AnalyzedCommandKind = "other";
    let label = "";
    let dryRun = false;

    for (const tok of tokens) {
      if (tok.includes("/.xwing/envs/")) paths.add(tok);
    }
    addXwingPathsFromText(segment.text, sessionRefs, repoHints);

    let hasExplicitTarget = paths.size > 0 || sessionRefs.size > 0;

    if (exe === "xwing") {
      for (const s of flagValue(tokens, ["--session", "-s"])) {
        sessionRefs.add(s.startsWith("id:") ? s.slice(3) : s);
        hasExplicitTarget = true;
      }
      for (const p of flagValue(tokens, ["--path"])) {
        paths.add(p);
        hasExplicitTarget = true;
      }
      for (const r of flagValue(tokens, ["--repo"])) repoHints.add(r);
      for (const b of flagValue(tokens, ["--branch"])) branchRefs.add(b);

      if (!hasHelp) {
        const sub = tokens[1];
        const action = tokens[2];
        if (sub === "env" && action === "land") {
          if (hasDryRun) {
            dryRun = true;
          } else {
            kind = "land";
            label = "xwing env land";
          }
        } else if (sub === "env" && action === "publish") {
          if (hasDryRun) {
            dryRun = true;
          } else {
            kind = "publish";
            label = "xwing env publish";
          }
        } else if (sub === "app" && (action === "test" || action === "build")) {
          kind = "gate";
          label = `xwing app ${action}`;
        } else if (sub === "app" && action === "run") {
          const cmdName = flagValue(tokens, ["--command", "-c"])[0] ?? "";
          if (/^(?:suite|test|tests|check|lint|typecheck|gate|verify|build)$/iu.test(cmdName)) {
            kind = "gate";
            label = `xwing app run ${cmdName.toLowerCase()}`;
          }
        }
      }
    } else if (exe === "git") {
      for (const dir of flagValue(tokens, ["-C"])) {
        paths.add(dir);
        hasExplicitTarget = true;
      }
      // Skip git global flags like `-C <dir>`, `-c k=v`, `--no-pager`.
      let subIdx = 1;
      while (subIdx < tokens.length) {
        const tok = tokens[subIdx]!;
        if (tok === "-C" || tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
          subIdx += 2;
          continue;
        }
        if (tok.startsWith("-")) {
          subIdx++;
          continue;
        }
        break;
      }
      const sub = tokens[subIdx];
      if (sub && !hasHelp) {
        if (
          sub === "commit" ||
          sub === "cherry-pick" ||
          sub === "rebase" ||
          sub === "merge" ||
          sub === "apply"
        ) {
          if (!hasDryRun) {
            kind = "mutation";
            label = `git ${sub}`;
          }
        } else if (sub === "push" && !hasDryRun) {
          const rest = tokens.slice(subIdx + 1).filter((t) => !t.startsWith("-"));
          const pushesDefault = rest.some(
            (arg) =>
              arg === "main" ||
              arg === "master" ||
              arg.endsWith(":main") ||
              arg.endsWith(":master") ||
              arg.endsWith(":refs/heads/main") ||
              arg.endsWith(":refs/heads/master"),
          );
          if (pushesDefault) {
            kind = "land";
            label = "git push";
          }
        } else if (sub === "diff" || sub === "log" || sub === "show") {
          for (const arg of tokens.slice(subIdx + 1)) {
            if (arg.startsWith("-")) continue;
            const rangeParts = arg.split(/\.{2,3}/u);
            for (const part of rangeParts) {
              if (
                part &&
                !part.startsWith("/") &&
                !part.includes(" ") &&
                part !== "HEAD" &&
                !part.startsWith("origin/") &&
                /^[A-Za-z0-9._/-]+$/u.test(part)
              ) {
                branchRefs.add(part);
              }
            }
          }
        }
      }
    } else if (!hasHelp) {
      if (exe === "sparkwing" && tokens[1] === "run" && tokens[2] === "gate") {
        kind = "gate";
        label = "sparkwing run gate";
      } else if (exe === "vp" && (tokens[1] === "test" || tokens[1] === "check")) {
        kind = "gate";
        label = `vp ${tokens[1]}`;
      } else if (
        exe === "vp" &&
        tokens[1] === "run" &&
        /^(?:test|check|typecheck|lint|build)$/u.test(tokens[2] ?? "")
      ) {
        kind = "gate";
        label = `vp run ${tokens[2]}`;
      } else if (exe === "go" && tokens[1] === "test") {
        kind = "gate";
        label = "go test";
      } else if (exe === "cargo" && (tokens[1] === "test" || tokens[1] === "check")) {
        kind = "gate";
        label = `cargo ${tokens[1]}`;
      } else if (exe === "vitest" || exe === "pytest" || exe === "jest") {
        kind = "gate";
        label = exe;
      } else if (
        (exe === "gh" && tokens[1] === "pr" && tokens[2] === "create") ||
        (exe === "glab" && tokens[1] === "mr" && tokens[2] === "create")
      ) {
        if (!hasDryRun) {
          kind = "publish";
          label = `${exe} ${tokens[1]} ${tokens[2]}`;
        }
      }
    }

    // Bind the active `cd` directory only when this segment did not specify its own target.
    if (!hasExplicitTarget && currentCwd !== null) {
      paths.add(currentCwd);
      addXwingPathsFromText(currentCwd, sessionRefs, repoHints);
    }

    if (
      kind !== "other" ||
      dryRun ||
      sessionRefs.size > 0 ||
      paths.size > 0 ||
      branchRefs.size > 0
    ) {
      operations.push({
        kind,
        label,
        dryRun,
        outcomeGuarded,
        sessionRefs: [...sessionRefs],
        paths: [...paths],
        repoHints: [...repoHints],
        branchRefs: [...branchRefs],
      });
    }
  }

  return operations;
}

/** Classifies a shell command and returns its highest-priority operation. */
export function analyzeWorkMapCommand(input: string): AnalyzedWorkMapCommand {
  const ops = analyzeWorkMapCommandOperations(input);
  if (ops.length === 0) {
    return {
      kind: "other",
      label: "",
      dryRun: false,
      outcomeGuarded: false,
      sessionRefs: [],
      paths: [],
      repoHints: [],
      branchRefs: [],
    };
  }
  let best = ops[0]!;
  for (const op of ops) {
    if (
      KIND_PRIORITY[op.kind] > KIND_PRIORITY[best.kind] ||
      (KIND_PRIORITY[op.kind] === KIND_PRIORITY[best.kind] && op.kind !== "other")
    ) {
      best = op;
    }
  }
  return best;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function normalizePath(p: string): string {
  return p.replace(/\/+$/u, "");
}

function pathWithin(parent: string, candidate: string): boolean {
  const normParent = normalizePath(parent);
  const normCandidate = normalizePath(candidate);
  return normCandidate === normParent || normCandidate.startsWith(`${normParent}/`);
}

function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MINUTE_MS));
  if (minutes < 1) return "under 1 m";
  if (minutes < 90) return `${minutes} m`;
  return `${(ms / HOUR_MS).toFixed(1)} h`;
}

function parsePullRequestUrl(
  value: string,
  source: WorkMapPullRequestLink["source"],
  title?: string,
  state?: string,
): WorkMapPullRequestLink | null {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const parsed = builtInSourceControlDefinitions.parseChangeRequestUrl(trimmed);
  if (!parsed) return null;
  const canonicalUrl =
    parsed.definition.changeRequestUrl({
      host: parsed.link.host,
      repository: parsed.link.repository,
      number: parsed.link.number,
      webUrl: parsed.link.repositoryUrl,
    }) ?? `${url.origin}${url.pathname}`;
  return {
    url: canonicalUrl,
    ...(title ? { title } : {}),
    host: parsed.link.host,
    repository: parsed.link.repository,
    number: parsed.link.number,
    ...(state ? { state } : {}),
    source,
  };
}

function isRunningStatus(status: string | null | undefined): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function participantStatusOf(
  thread: WorkMapSourceThread,
  subagent?: WorkMapSourceSubagent,
): WorkMapParticipantStatus {
  if (!thread.blockedOnThreadWait && isRunningStatus(thread.activeRunStatus)) return "running";
  if (!thread.blockedOnThreadWait && isRunningStatus(thread.latestRunStatus)) return "running";
  if (thread.activeRunStatus === "waiting" || thread.latestRunStatus === "waiting") {
    return "waiting";
  }
  if (subagent) {
    if (isRunningStatus(subagent.status)) return "running";
    if (subagent.status === "waiting") return "waiting";
    if (subagent.status === "failed" || subagent.status === "cancelled") return "failed";
    if (subagent.status === "completed") return "completed";
  }
  if (thread.latestRunStatus === "failed") return "failed";
  if (thread.latestRunStatus === "completed") return "completed";
  return "idle";
}

function participantRoleOf(
  thread: WorkMapSourceThread,
  isRoot: boolean,
  subagent?: WorkMapSourceSubagent,
): WorkMapParticipantRole {
  if (isRoot) return "lead";
  const role = thread.delegateRole ?? subagent?.delegateRole ?? null;
  if (role === "implementation") return "implementation";
  if (role === "review") return "review";
  if (role === "test") return "test";
  return "other";
}

interface ResolvedXwingTarget {
  readonly env: XwingEnvironmentSummary;
  readonly repo: XwingEnvironmentSummary["repositories"][number];
}

function resolveCatalogTargets(
  analyzed: AnalyzedWorkMapCommand,
  catalog: ReadonlyArray<XwingEnvironmentSummary>,
  defaultCheckoutPath: string | null,
): ReadonlyArray<ResolvedXwingTarget> {
  const matches: ResolvedXwingTarget[] = [];
  const seen = new Set<string>();
  const add = (
    env: XwingEnvironmentSummary,
    repo: XwingEnvironmentSummary["repositories"][number],
  ) => {
    const key = `${env.id}:${normalizePath(repo.sourcePath)}`;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ env, repo });
  };

  // 1. Explicit paths in the command (`cd`, `git -C`, `--path`, `~/.xwing/envs/...`).
  for (const rawPath of analyzed.paths) {
    for (const env of catalog) {
      for (const repo of env.repositories) {
        if (pathWithin(repo.path, rawPath)) {
          add(env, repo);
        }
      }
      if (pathWithin(env.rootPath, rawPath)) {
        const hintRepos = env.repositories.filter((r) =>
          analyzed.repoHints.some(
            (h) => h === r.name || normalizePath(h) === normalizePath(r.sourcePath),
          ),
        );
        if (hintRepos.length > 0) {
          for (const repo of hintRepos) add(env, repo);
        } else if (env.repositories.length === 1) {
          add(env, env.repositories[0]!);
        }
      }
    }
  }

  // 2. Explicit `--session <ref>` references.
  for (const ref of analyzed.sessionRefs) {
    const env = catalog.find(
      (candidate) =>
        candidate.id === ref ||
        (candidate.number !== undefined && String(candidate.number) === ref) ||
        candidate.name === ref,
    );
    if (!env) continue;
    const hintRepos = env.repositories.filter((r) =>
      analyzed.repoHints.some(
        (h) => h === r.name || normalizePath(h) === normalizePath(r.sourcePath),
      ),
    );
    if (hintRepos.length > 0) {
      for (const repo of hintRepos) add(env, repo);
    } else if (env.repositories.length === 1) {
      add(env, env.repositories[0]!);
    } else if (defaultCheckoutPath) {
      const matchingRepo = env.repositories.find((r) => pathWithin(r.path, defaultCheckoutPath));
      if (matchingRepo) add(env, matchingRepo);
    }
  }

  // 3. Fallback to the thread's own checkout path ONLY when no explicit target was specified.
  const hasExplicitTarget = analyzed.paths.length > 0 || analyzed.sessionRefs.length > 0;
  if (matches.length === 0 && !hasExplicitTarget && defaultCheckoutPath) {
    for (const env of catalog) {
      for (const repo of env.repositories) {
        if (pathWithin(repo.path, defaultCheckoutPath)) {
          add(env, repo);
        }
      }
    }
  }

  return matches;
}

interface PieceDraft {
  readonly key: string;
  readonly laneKey: string;
  readonly laneLead: {
    readonly environmentId?: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  };
  readonly kind: "xwing" | "worktree" | "branch";
  readonly xwingEnv: XwingEnvironmentSummary | null;
  readonly xwingRepo: XwingEnvironmentSummary["repositories"][number] | null;
  readonly projectId: ProjectId | null;
  readonly repositoryName: string;
  readonly repositorySource: string | null;
  readonly checkoutPath: string | null;
  readonly branch: string | null;
  readonly threads: Map<ThreadId, WorkMapSourceThread>;
  readonly commands: Array<{
    readonly source: WorkMapSourceCommand;
    readonly analyzed: AnalyzedWorkMapCommand;
  }>;
  readonly reviewSubagents: Array<WorkMapSourceSubagent>;
  readonly implSubagents: Array<WorkMapSourceSubagent>;
}

/**
 * Deterministically derives lanes and VCS-anchored pieces for one Weavewing server from
 * SQLite threads/subagents/commands, Xwing catalog/context/events, and optional Git checks.
 */
export function deriveEnvironmentWorkMap(
  input: WorkMapDerivationInput,
): WorkMapEnvironmentSnapshot {
  const threads = input.threads.filter((thread) => !thread.sideChat);
  const threadById = new Map(threads.map((thread) => [thread.id, thread]));
  const catalogById = new Map(input.xwingCatalog.map((env) => [env.id, env]));
  const projectByRoot = new Map<string, WorkMapSourceProject>();
  for (const project of input.projects.values()) {
    projectByRoot.set(normalizePath(project.workspaceRoot), project);
  }

  // Build parent -> children map from both thread lineage and subagent projection rows.
  const parentOf = new Map<ThreadId, ThreadId>();
  const subagentByChildId = new Map<ThreadId, WorkMapSourceSubagent>();
  const childrenByParent = new Map<ThreadId, WorkMapSourceSubagent[]>();
  for (const sub of input.subagents) {
    const list = childrenByParent.get(sub.parentThreadId) ?? [];
    list.push(sub);
    childrenByParent.set(sub.parentThreadId, list);
    if (sub.childThreadId !== null) {
      parentOf.set(sub.childThreadId, sub.parentThreadId);
      const prev = subagentByChildId.get(sub.childThreadId);
      if (!prev || sub.updatedAt >= prev.updatedAt) {
        subagentByChildId.set(sub.childThreadId, sub);
      }
    }
  }
  for (const thread of threads) {
    if (thread.parentThreadId !== null && !parentOf.has(thread.id)) {
      parentOf.set(thread.id, thread.parentThreadId);
    }
  }

  const rootThreadIdOf = (id: ThreadId): ThreadId => {
    let cur = id;
    const seen = new Set<ThreadId>([cur]);
    while (parentOf.has(cur)) {
      const next = parentOf.get(cur)!;
      if (seen.has(next) || !threadById.has(next)) break;
      seen.add(next);
      cur = next;
    }
    return cur;
  };

  // Pre-analyze commands per thread as independent per-segment operations.
  const analyzedCommandsByThread = new Map<
    ThreadId,
    Array<{ readonly source: WorkMapSourceCommand; readonly analyzed: AnalyzedWorkMapCommand }>
  >();
  for (const cmd of input.commands) {
    const list = analyzedCommandsByThread.get(cmd.threadId) ?? [];
    for (const op of analyzeWorkMapCommandOperations(cmd.input)) {
      list.push({ source: cmd, analyzed: op });
    }
    analyzedCommandsByThread.set(cmd.threadId, list);
  }

  // Group threads into lanes by local root thread.
  const laneMembers = new Map<ThreadId, WorkMapSourceThread[]>();
  for (const thread of threads) {
    const rootId = rootThreadIdOf(thread.id);
    const list = laneMembers.get(rootId) ?? [];
    list.push(thread);
    laneMembers.set(rootId, list);
  }

  // Index usage rows by thread.
  const usageByThread = new Map<ThreadId, OrchestrationV2DevelopmentEnvironmentUsage[]>();
  for (const row of input.usageRows) {
    const list = usageByThread.get(row.threadId) ?? [];
    list.push(row);
    usageByThread.set(row.threadId, list);
  }

  const piecesByKey = new Map<string, PieceDraft>();
  const lanePieces = new Map<ThreadId, PieceDraft[]>();

  const laneLeadFor = (rootId: ThreadId) => {
    const root = threadById.get(rootId);
    if (root?.delegatedFrom != null) {
      return {
        environmentId: root.delegatedFrom.environmentId,
        threadId: root.delegatedFrom.threadId,
        title: root.delegatedFrom.title,
      };
    }
    return {
      threadId: rootId,
      title: root?.title ?? rootId,
    };
  };

  const ensureXwingPiece = (
    rootId: ThreadId,
    env: XwingEnvironmentSummary,
    repo: XwingEnvironmentSummary["repositories"][number],
  ): PieceDraft => {
    const detail = input.xwingDetails.get(env.id);
    const detailRepo = detail?.repositories.find(
      (candidate) =>
        normalizePath(candidate.sourcePath) === normalizePath(repo.sourcePath) ||
        candidate.name === repo.name,
    );
    const branch = detailRepo?.branch ?? repo.branch;
    const key = `xwing:${env.id}:${normalizePath(repo.sourcePath)}:${branch}`;
    const existing = piecesByKey.get(key);
    if (existing) return existing;
    const matchedProject = projectByRoot.get(normalizePath(repo.sourcePath)) ?? null;
    const draft: PieceDraft = {
      key,
      laneKey: rootId,
      laneLead: laneLeadFor(rootId),
      kind: "xwing",
      xwingEnv: env,
      xwingRepo: repo,
      projectId: matchedProject?.id ?? null,
      repositoryName: repo.name,
      repositorySource: repo.sourcePath,
      checkoutPath: detailRepo?.path ?? repo.path,
      branch,
      threads: new Map(),
      commands: [],
      reviewSubagents: [],
      implSubagents: [],
    };
    piecesByKey.set(key, draft);
    const list = lanePieces.get(rootId) ?? [];
    list.push(draft);
    lanePieces.set(rootId, list);
    return draft;
  };

  const ensureFallbackPiece = (
    rootId: ThreadId,
    thread: WorkMapSourceThread,
    branch: string | null,
    checkoutPath: string | null,
  ): PieceDraft => {
    const project = input.projects.get(thread.projectId);
    const repoSource = project?.workspaceRoot ?? null;
    const repoName = project?.title ?? thread.projectId;
    const branchOrWorktree = branch ?? checkoutPath ?? thread.id;
    const key = `git:${thread.projectId}:${branchOrWorktree}`;
    const existing = piecesByKey.get(key);
    if (existing) return existing;
    const isSeparateWorktree =
      checkoutPath !== null &&
      repoSource !== null &&
      normalizePath(checkoutPath) !== normalizePath(repoSource);
    const draft: PieceDraft = {
      key,
      laneKey: rootId,
      laneLead: laneLeadFor(rootId),
      kind: isSeparateWorktree ? "worktree" : "branch",
      xwingEnv: null,
      xwingRepo: null,
      projectId: thread.projectId,
      repositoryName: repoName,
      repositorySource: repoSource,
      checkoutPath: checkoutPath ?? repoSource,
      branch,
      threads: new Map(),
      commands: [],
      reviewSubagents: [],
      implSubagents: [],
    };
    piecesByKey.set(key, draft);
    const list = lanePieces.get(rootId) ?? [];
    list.push(draft);
    lanePieces.set(rootId, list);
    return draft;
  };

  const attachThreadToPiece = (piece: PieceDraft, thread: WorkMapSourceThread) => {
    piece.threads.set(thread.id, thread);
    const sub = subagentByChildId.get(thread.id);
    const role = thread.delegateRole ?? sub?.delegateRole ?? null;
    if (
      sub &&
      role === "review" &&
      !piece.reviewSubagents.some((s) => s.subagentId === sub.subagentId)
    ) {
      piece.reviewSubagents.push(sub);
    }
    if (
      sub &&
      role === "implementation" &&
      !piece.implSubagents.some((s) => s.subagentId === sub.subagentId)
    ) {
      piece.implSubagents.push(sub);
    }
  };

  // Pass 1: Associate every non-review thread's Xwing bindings, usage rows, commands, and events.
  const pendingReviewThreads: Array<{
    readonly rootId: ThreadId;
    readonly thread: WorkMapSourceThread;
  }> = [];

  for (const [rootId, members] of laneMembers) {
    // Collect all provider session keys in this lane so Xwing event attribution maps directly.
    const laneSessionKeys = new Set<string>();
    for (const member of members) {
      laneSessionKeys.add(`weavewing:${member.id}`);
      const extra = input.providerSessionKeysByThread.get(member.id);
      if (extra) {
        for (const k of extra) laneSessionKeys.add(k);
      }
    }

    // 1a. Attribute Xwing environments whose events.jsonl explicitly names an agent in this lane.
    for (const env of input.xwingCatalog) {
      const events = input.xwingEvents.get(env.id);
      if (!events || events.length === 0) continue;
      const matched = events.some((event) => {
        if (!event.agent?.session) return false;
        const isWorkEvent =
          event.type === "environment.created" ||
          event.type === "repository.added" ||
          event.type === "agent.activity" ||
          event.type === "land" ||
          event.type === "publish" ||
          event.type === "app.command";
        if (!isWorkEvent) return false;
        return laneSessionKeys.has(`${event.agent.harness}:${event.agent.session}`);
      });
      if (!matched) continue;
      for (const repo of env.repositories) {
        const piece = ensureXwingPiece(rootId, env, repo);
        const root = threadById.get(rootId);
        if (root) attachThreadToPiece(piece, root);
      }
    }

    for (const member of members) {
      const sub = subagentByChildId.get(member.id);
      const role = member.delegateRole ?? sub?.delegateRole ?? null;
      if (role === "review") {
        pendingReviewThreads.push({ rootId, thread: member });
        continue;
      }

      const memberPieces: PieceDraft[] = [];
      const addXwingById = (xwingEnvId: string, repoSource?: string, checkoutPath?: string) => {
        const env = catalogById.get(xwingEnvId as XwingEnvironmentId);
        if (!env) return;
        const matchedRepos = env.repositories.filter(
          (repo) =>
            (repoSource !== undefined &&
              normalizePath(repo.sourcePath) === normalizePath(repoSource)) ||
            (checkoutPath !== undefined && pathWithin(repo.path, checkoutPath)),
        );
        const repos =
          matchedRepos.length > 0
            ? matchedRepos
            : env.repositories.length === 1
              ? env.repositories
              : [];
        for (const repo of repos) {
          const piece = ensureXwingPiece(rootId, env, repo);
          attachThreadToPiece(piece, member);
          if (!memberPieces.includes(piece)) memberPieces.push(piece);
        }
      };

      // Direct binding & linked environments.
      if (member.developmentEnvironment) {
        addXwingById(
          member.developmentEnvironment.xwingEnvironmentId,
          member.developmentEnvironment.repositorySource,
          member.developmentEnvironment.checkoutPath,
        );
      }
      for (const linked of member.linkedDevelopmentEnvironments) {
        addXwingById(linked.xwingEnvironmentId, linked.repositorySource, linked.checkoutPath);
      }
      for (const usage of usageByThread.get(member.id) ?? []) {
        addXwingById(usage.xwingEnvironmentId, usage.repositorySource, usage.checkoutPath);
      }

      // Commands executed by this thread (handles cross-project / cross-branch Xwing work!).
      const defaultCheckout =
        member.developmentEnvironment?.checkoutPath ?? member.worktreePath ?? null;
      const memberCommands = analyzedCommandsByThread.get(member.id) ?? [];
      for (const entry of memberCommands) {
        const hasExplicitTarget =
          entry.analyzed.paths.length > 0 || entry.analyzed.sessionRefs.length > 0;
        const targets = resolveCatalogTargets(entry.analyzed, input.xwingCatalog, defaultCheckout);
        if (targets.length > 0) {
          for (const target of targets) {
            const piece = ensureXwingPiece(rootId, target.env, target.repo);
            attachThreadToPiece(piece, member);
            piece.commands.push(entry);
            if (!memberPieces.includes(piece)) memberPieces.push(piece);
          }
        } else if (!hasExplicitTarget && memberPieces.length === 1) {
          memberPieces[0]!.commands.push(entry);
        }
      }

      // Non-Xwing fallback: delegated implementation/test threads, or feature-branch / separate-worktree work.
      if (memberPieces.length === 0) {
        const project = input.projects.get(member.projectId);
        const checkout = member.worktreePath ?? project?.workspaceRoot ?? null;
        const rawGitCheck = checkout ? input.gitChecks.get(normalizePath(checkout)) : undefined;
        // When probing a shared project checkout, only apply its git check if the branch matches this thread.
        const isProjectCheckout =
          member.worktreePath === null &&
          project !== undefined &&
          checkout !== null &&
          normalizePath(checkout) === normalizePath(project.workspaceRoot);
        const gitCheck =
          rawGitCheck &&
          (!isProjectCheckout ||
            member.branch === null ||
            rawGitCheck.branch === null ||
            rawGitCheck.branch === member.branch)
            ? rawGitCheck
            : undefined;
        const branch = gitCheck?.branch ?? member.branch;
        const defaultBranch = project?.defaultBranch ?? null;
        const isDefaultBranch =
          branch === null ||
          DEFAULT_BRANCH_NAMES.has(branch) ||
          (defaultBranch !== null && branch === defaultBranch);
        const hasRealWork =
          role === "implementation" ||
          role === "test" ||
          !isDefaultBranch ||
          (gitCheck !== undefined && (gitCheck.ahead > 0 || gitCheck.dirty)) ||
          (member.worktreePath !== null &&
            project !== undefined &&
            normalizePath(member.worktreePath) !== normalizePath(project.workspaceRoot));

        if (hasRealWork) {
          const piece = ensureFallbackPiece(rootId, member, branch, checkout);
          attachThreadToPiece(piece, member);
          for (const entry of memberCommands) {
            const hasExplicitTarget =
              entry.analyzed.paths.length > 0 || entry.analyzed.sessionRefs.length > 0;
            const matchesOwnPath =
              checkout !== null &&
              entry.analyzed.paths.some((rawPath) => pathWithin(checkout, rawPath));
            if (!hasExplicitTarget || matchesOwnPath) {
              piece.commands.push(entry);
            }
          }
        }
      }
    }
  }

  // Pass 2: Join review delegates to their matching piece.
  for (const { rootId, thread: reviewer } of pendingReviewThreads) {
    const candidates = lanePieces.get(rootId) ?? [];
    const sub = subagentByChildId.get(reviewer.id);
    const reviewerCommands = analyzedCommandsByThread.get(reviewer.id) ?? [];

    let matched: PieceDraft | undefined;

    // Check whether any reviewer command explicitly targeted a checkout/session other than `candidate`.
    const reviewerCommandConflictsWith = (candidate: PieceDraft): boolean =>
      reviewerCommands.some((entry) => {
        const hasExplicitTarget =
          entry.analyzed.paths.length > 0 || entry.analyzed.sessionRefs.length > 0;
        if (!hasExplicitTarget) return false;
        const targets = resolveCatalogTargets(
          entry.analyzed,
          input.xwingCatalog,
          reviewer.developmentEnvironment?.checkoutPath ?? reviewer.worktreePath,
        );
        if (targets.length > 0) {
          return !targets.some(
            (target) =>
              candidate.xwingEnv?.id === target.env.id &&
              (candidate.repositorySource === null ||
                normalizePath(candidate.repositorySource) ===
                  normalizePath(target.repo.sourcePath)),
          );
        }
        if (
          candidate.checkoutPath !== null &&
          entry.analyzed.paths.some((rawPath) => pathWithin(candidate.checkoutPath!, rawPath))
        ) {
          return false;
        }
        return true;
      });

    // 2a. Direct Xwing binding or checkout path match (unless explicit command targets conflict).
    if (reviewer.developmentEnvironment) {
      matched = candidates.find(
        (piece) =>
          piece.xwingEnv?.id === reviewer.developmentEnvironment!.xwingEnvironmentId &&
          (piece.repositorySource === null ||
            normalizePath(piece.repositorySource) ===
              normalizePath(reviewer.developmentEnvironment!.repositorySource)) &&
          !reviewerCommandConflictsWith(piece),
      );
    }
    // 2b. Command target match (`--session`, `cd`, `git -C`, or non-conflicting `branchRefs`).
    if (!matched) {
      for (const entry of reviewerCommands) {
        const targets = resolveCatalogTargets(
          entry.analyzed,
          input.xwingCatalog,
          reviewer.worktreePath,
        );
        for (const target of targets) {
          matched = candidates.find(
            (piece) =>
              piece.xwingEnv?.id === target.env.id &&
              piece.repositorySource !== null &&
              normalizePath(piece.repositorySource) === normalizePath(target.repo.sourcePath),
          );
          if (matched) break;
        }
        if (matched) break;
        for (const branchRef of entry.analyzed.branchRefs) {
          matched = candidates.find(
            (piece) => piece.branch === branchRef && !reviewerCommandConflictsWith(piece),
          );
          if (matched) break;
        }
        if (matched) break;
      }
    }

    // 2c. Exact `(projectId, branch)` match (only if explicit command targets do not conflict).
    if (!matched && reviewer.branch !== null) {
      matched = candidates.find(
        (piece) =>
          piece.projectId === reviewer.projectId &&
          piece.branch === reviewer.branch &&
          !reviewerCommandConflictsWith(piece),
      );
    }
    // 2d. Prompt/title mentions `#<xwingNumber>` or piece's branch name (unless explicit targets conflict).
    if (!matched) {
      const searchText = `${reviewer.title}\n${sub?.prompt ?? ""}`;
      matched = candidates.find(
        (piece) =>
          !reviewerCommandConflictsWith(piece) &&
          ((piece.xwingEnv?.number !== undefined &&
            new RegExp(`#${piece.xwingEnv.number}\\b`, "u").test(searchText)) ||
            (piece.branch !== null &&
              piece.branch.length >= 4 &&
              !DEFAULT_BRANCH_NAMES.has(piece.branch) &&
              searchText.includes(piece.branch))),
      );
    }
    // 2e. Single piece in the lane fallback — ONLY when the reviewer has no conflicting target evidence.
    if (!matched && candidates.length === 1) {
      const candidate = candidates[0]!;
      const devEnvConflicts =
        reviewer.developmentEnvironment !== null &&
        (candidate.xwingEnv?.id !== reviewer.developmentEnvironment.xwingEnvironmentId ||
          (candidate.repositorySource !== null &&
            normalizePath(candidate.repositorySource) !==
              normalizePath(reviewer.developmentEnvironment.repositorySource)));
      const branchConflicts =
        reviewer.branch !== null &&
        !DEFAULT_BRANCH_NAMES.has(reviewer.branch) &&
        candidate.branch !== null &&
        reviewer.branch !== candidate.branch;
      const projectConflicts =
        candidate.projectId !== null && reviewer.projectId !== candidate.projectId;
      if (
        !devEnvConflicts &&
        !branchConflicts &&
        !projectConflicts &&
        !reviewerCommandConflictsWith(candidate)
      ) {
        matched = candidate;
      }
    }

    const attachReviewerCommands = (targetPiece: PieceDraft) => {
      for (const entry of reviewerCommands) {
        const hasExplicitTarget =
          entry.analyzed.paths.length > 0 || entry.analyzed.sessionRefs.length > 0;
        const targets = resolveCatalogTargets(
          entry.analyzed,
          input.xwingCatalog,
          reviewer.developmentEnvironment?.checkoutPath ?? reviewer.worktreePath,
        );
        if (targets.length > 0) {
          for (const target of targets) {
            if (
              targetPiece.xwingEnv?.id === target.env.id &&
              (targetPiece.repositorySource === null ||
                normalizePath(targetPiece.repositorySource) ===
                  normalizePath(target.repo.sourcePath))
            ) {
              targetPiece.commands.push(entry);
              break;
            }
          }
        } else if (
          !hasExplicitTarget ||
          (targetPiece.checkoutPath !== null &&
            entry.analyzed.paths.some((rawPath) => pathWithin(targetPiece.checkoutPath!, rawPath)))
        ) {
          targetPiece.commands.push(entry);
        }
      }
    };

    if (matched) {
      attachThreadToPiece(matched, reviewer);
      attachReviewerCommands(matched);
    } else if (
      reviewer.branch !== null &&
      !DEFAULT_BRANCH_NAMES.has(reviewer.branch) &&
      !candidates.some(
        (piece) =>
          piece.projectId === reviewer.projectId &&
          piece.branch === reviewer.branch &&
          reviewerCommandConflictsWith(piece),
      )
    ) {
      const fallback = ensureFallbackPiece(
        rootId,
        reviewer,
        reviewer.branch,
        reviewer.worktreePath,
      );
      attachThreadToPiece(fallback, reviewer);
      attachReviewerCommands(fallback);
    }
  }

  // Pass 3: Derive deterministic stage, state, signals, PRs, and tickets for each piece.
  const pieces: WorkMapServerPiece[] = [];
  for (const draft of piecesByKey.values()) {
    const derived = deriveServerPiece(draft, input, subagentByChildId);
    if (derived !== null) pieces.push(derived);
  }

  // Sort pieces: active/blocked first, then newest updated.
  pieces.sort(
    (a, b) =>
      Number(b.blocked) - Number(a.blocked) ||
      (parseIsoMs(b.updatedAt) ?? 0) - (parseIsoMs(a.updatedAt) ?? 0) ||
      a.key.localeCompare(b.key),
  );

  // Pass 4: Derive lanes.
  const lanes: WorkMapServerLane[] = [];
  for (const [rootId, members] of laneMembers) {
    const root = threadById.get(rootId);
    if (!root) continue;
    const laneOwnedPieces = pieces.filter(
      (piece) => piece.laneLead.threadId === (root.delegatedFrom?.threadId ?? root.id),
    );
    const children = members.filter((member) => member.id !== rootId);
    const activeChildCount = children.filter(
      (child) =>
        participantStatusOf(child) === "running" || participantStatusOf(child) === "waiting",
    ).length;
    const finishedChildCount = children.length - activeChildCount;
    const laneState = deriveServerLaneState(root, children, input.now);

    if (
      laneOwnedPieces.length === 0 &&
      children.length === 0 &&
      laneState.state !== "waits_on_you"
    ) {
      continue;
    }

    lanes.push({
      leadThreadId: root.id,
      ...(root.delegatedFrom ? { delegatedFrom: root.delegatedFrom } : {}),
      title: root.title,
      projectId: root.projectId,
      state: laneState.state,
      sinceMs: laneState.sinceMs,
      updatedAt: root.updatedAt,
      activeChildCount,
      finishedChildCount,
    });
  }

  return {
    generatedAt: input.now,
    xwingAvailable: input.xwingAvailable,
    lanes,
    pieces,
    degraded: [...input.degraded],
  };
}

function deriveServerLaneState(
  lead: WorkMapSourceThread,
  children: ReadonlyArray<WorkMapSourceThread>,
  now: number,
): { readonly state: WorkMapLaneState; readonly sinceMs: number | null } {
  const leadStatus = participantStatusOf(lead);
  if (leadStatus === "running") {
    return { state: "working", sinceMs: parseIsoMs(lead.latestRunStartedAt) };
  }
  if (lead.waitingOnUserCount > 0) {
    return {
      state: "waits_on_you",
      sinceMs: parseIsoMs(lead.waitingOnUserSince) ?? parseIsoMs(lead.updatedAt),
    };
  }
  if (leadStatus === "failed") {
    return { state: "failing", sinceMs: parseIsoMs(lead.latestRunCompletedAt) };
  }

  const anyChildWorking = children.some((child) => participantStatusOf(child) === "running");
  const leadWaits = lead.blockedOnThreadWait || leadStatus === "waiting";
  if (!leadWaits) {
    return { state: anyChildWorking ? "working" : "idle", sinceMs: null };
  }
  const lastUpdateMs = Math.max(
    ...[lead, ...children].map((thread) => parseIsoMs(thread.updatedAt) ?? 0),
  );
  if (!anyChildWorking && lastUpdateMs > 0 && now - lastUpdateMs >= IDLE_TREE_MS) {
    return { state: "idle_tree", sinceMs: lastUpdateMs };
  }
  return { state: anyChildWorking ? "working" : "waiting", sinceMs: null };
}

function deriveServerPiece(
  draft: PieceDraft,
  input: WorkMapDerivationInput,
  subagentByChildId: ReadonlyMap<ThreadId, WorkMapSourceSubagent>,
): WorkMapServerPiece | null {
  const xwingDetail = draft.xwingEnv ? input.xwingDetails.get(draft.xwingEnv.id) : undefined;
  const detailRepo =
    xwingDetail && draft.xwingRepo
      ? xwingDetail.repositories.find(
          (candidate) =>
            normalizePath(candidate.sourcePath) === normalizePath(draft.xwingRepo!.sourcePath) ||
            candidate.name === draft.xwingRepo!.name,
        )
      : undefined;
  const rawGitCheck = draft.checkoutPath
    ? input.gitChecks.get(normalizePath(draft.checkoutPath))
    : undefined;
  // For shared in-place project checkouts (`kind === "branch"`), only apply live Git state
  // when the checkout is still on this piece's branch.
  const gitCheck =
    rawGitCheck &&
    (draft.kind !== "branch" ||
      draft.branch === null ||
      rawGitCheck.branch === null ||
      rawGitCheck.branch === draft.branch)
      ? rawGitCheck
      : undefined;

  const branch = detailRepo?.branch ?? gitCheck?.branch ?? draft.branch;
  const headRevision = detailRepo?.headRevision ?? gitCheck?.headRevision ?? undefined;
  const ahead = Math.max(0, detailRepo?.ahead ?? gitCheck?.ahead ?? 0);
  const behind = Math.max(0, detailRepo?.behind ?? gitCheck?.behind ?? 0);
  const dirty = detailRepo?.dirty ?? gitCheck?.dirty ?? false;
  const archived = draft.xwingEnv?.status === "archived";

  // Inspect Xwing events for this repository (also used to infer user pin holds when catalog omits `pinned`).
  const allEnvEvents = draft.xwingEnv ? (input.xwingEvents.get(draft.xwingEnv.id) ?? []) : [];
  let pinHoldActive = false;
  for (const event of allEnvEvents) {
    if (event.details?.owner !== "user" || event.details?.key !== "pin") continue;
    if (event.type === "environment.hold.registered") pinHoldActive = true;
    else if (event.type === "environment.hold.released") pinHoldActive = false;
  }
  const pinned = draft.xwingEnv?.pinned ?? pinHoldActive;

  const git: WorkMapGitSignal | undefined =
    branch !== null
      ? {
          branch,
          ...((detailRepo?.remoteBase ?? detailRepo?.base ?? gitCheck?.base)
            ? { base: (detailRepo?.remoteBase ?? detailRepo?.base ?? gitCheck?.base)! }
            : {}),
          ...(headRevision ? { headRevision } : {}),
          ahead,
          behind,
          dirty,
          ...(detailRepo?.published !== undefined ? { published: detailRepo.published } : {}),
          ...(archived ? { archived: true } : {}),
          ...(pinned ? { pinned: true } : {}),
        }
      : undefined;

  // Build participant list (lead + active & finished children), preserving joined subagent roles/outcomes.
  const participants: WorkMapPieceParticipant[] = [...draft.threads.values()].map((thread) => {
    const isRoot = thread.id === draft.laneKey;
    const sub = subagentByChildId.get(thread.id);
    const role = participantRoleOf(thread, isRoot, sub);
    return {
      threadId: thread.id,
      title: thread.title,
      role,
      status: participantStatusOf(thread, sub),
      startedAt: thread.latestRunStartedAt ?? sub?.startedAt ?? null,
      completedAt: thread.latestRunCompletedAt ?? sub?.completedAt ?? null,
      updatedAt: thread.updatedAt,
      waitingOnUserCount: thread.waitingOnUserCount,
      waitingOnUserSince: thread.waitingOnUserSince,
    };
  });

  const implementers = participants.filter((p) => p.role === "implementation");
  const effectiveImplementers =
    implementers.length > 0 ? implementers : participants.filter((p) => p.role === "lead");
  const reviewers = participants.filter((p) => p.role === "review");

  // Compute latest code mutation timestamp (mutating git commands + file_change items + implementer runs + HEAD commit time).
  const mutationTimestamps: number[] = [];
  for (const threadId of draft.threads.keys()) {
    const fc = parseIsoMs(input.latestFileChangeAtByThread.get(threadId));
    if (fc !== null) mutationTimestamps.push(fc);
  }
  for (const entry of draft.commands) {
    if (entry.analyzed.kind === "mutation" && entry.source.status === "completed") {
      const at = parseIsoMs(entry.source.completedAt ?? entry.source.updatedAt);
      if (at !== null) mutationTimestamps.push(at);
    }
  }
  for (const impl of implementers) {
    if (impl.status !== "completed") continue;
    const completed = parseIsoMs(impl.completedAt);
    if (completed !== null) mutationTimestamps.push(completed);
  }
  const lastMutationMs = mutationTimestamps.length > 0 ? Math.max(...mutationTimestamps) : 0;
  const headCommitMs = parseIsoMs(gitCheck?.headCommitAt) ?? 0;
  const effectiveMutationMs = Math.max(lastMutationMs, headCommitMs);

  const repoEvents = allEnvEvents.filter(
    (event) =>
      !event.repository ||
      event.repository === draft.repositoryName ||
      draft.xwingEnv?.repositories.length === 1,
  );

  // Land signal: Xwing land event > unguarded non-contradicted land command > git ancestry/cherry.
  let land: WorkMapLandSignal | undefined;
  const latestXwingLand = repoEvents
    .filter((event) => event.type === "land" && event.details?.merged === "true")
    .toSorted((a, b) => (parseIsoMs(b.at) ?? 0) - (parseIsoMs(a.at) ?? 0))[0];
  if (latestXwingLand) {
    const landMs = parseIsoMs(latestXwingLand.at) ?? 0;
    const commitMatches =
      headRevision !== undefined &&
      latestXwingLand.details?.candidate_commit !== undefined &&
      latestXwingLand.details.candidate_commit === headRevision;
    if (commitMatches || (landMs >= effectiveMutationMs && ahead === 0 && !dirty) || archived) {
      land = {
        source: "xwing_event",
        at: latestXwingLand.at,
        ...(latestXwingLand.details?.candidate_commit
          ? { commit: latestXwingLand.details.candidate_commit }
          : {}),
        ...(latestXwingLand.details?.branch ? { branch: latestXwingLand.details.branch } : {}),
      };
    }
  }

  // Evidence that this feature branch carried distinct work (not just a base-only branch or a bare push).
  const hadDistinctWork =
    lastMutationMs > 0 ||
    implementers.some((p) => p.status === "completed") ||
    gitCheck?.branchMoved === true ||
    draft.commands.some(
      (entry) => entry.analyzed.kind === "publish" || entry.analyzed.kind === "mutation",
    ) ||
    repoEvents.some((event) => event.type === "publish");

  const landCommands = draft.commands
    .filter((entry) => entry.analyzed.kind === "land" && !entry.analyzed.dryRun)
    .toSorted(
      (a, b) =>
        (parseIsoMs(b.source.completedAt ?? b.source.updatedAt) ?? 0) -
        (parseIsoMs(a.source.completedAt ?? a.source.updatedAt) ?? 0),
    );
  const latestLandCmd = landCommands[0];
  if (!land && latestLandCmd && !latestLandCmd.analyzed.outcomeGuarded) {
    const cmdOk =
      latestLandCmd.source.status === "completed" &&
      (latestLandCmd.source.exitCode === 0 || latestLandCmd.source.exitCode === null) &&
      !latestLandCmd.source.outputIndicatesFailure;
    const cmdAt = latestLandCmd.source.completedAt ?? latestLandCmd.source.updatedAt;
    const hasLiveGit = detailRepo !== undefined || gitCheck !== undefined;
    const contradictedByLiveGit = hasLiveGit && ahead > 0;
    const isGenericGitPush = latestLandCmd.analyzed.label === "git push";
    // Generic `git push origin main` only proves landing when Git confirms ancestry/cherry AND
    // the branch carried distinct work (not an unmoved branch sitting at base tip).
    const pushConfirmed =
      !isGenericGitPush || (gitCheck?.allCommitsInBase != null && hadDistinctWork);
    if (
      cmdOk &&
      !contradictedByLiveGit &&
      pushConfirmed &&
      (parseIsoMs(cmdAt) ?? 0) >= effectiveMutationMs &&
      !dirty
    ) {
      land = {
        source: "command",
        at: cmdAt,
        ...(headRevision ? { commit: headRevision } : {}),
        ...(branch ? { branch } : {}),
      };
    }
  }

  if (!land && !dirty && gitCheck?.allCommitsInBase) {
    // Cherry-pick checks only run on ahead > 0 commits; ancestry checks on ahead === 0 (including
    // clean fast-forward merges) require evidence that the branch carried distinct work (recorded
    // thread work or branch reflog commit entries), so base-only/untouched branches stay briefed.
    const ancestryConfirmed = gitCheck.allCommitsInBase === "git_cherry" || hadDistinctWork;
    if (ancestryConfirmed) {
      const at =
        draft.xwingEnv?.updatedAt ??
        participants
          .map((p) => p.updatedAt)
          .toSorted()
          .at(-1) ??
        DateTime.formatIso(DateTime.makeUnsafe(input.now));
      land = {
        source: gitCheck.allCommitsInBase,
        at,
        ...(headRevision ? { commit: headRevision } : {}),
        ...(branch ? { branch } : {}),
      };
    }
  }

  // Gate signal: prefer commit-bound Xwing `app.command` event, else `command_execution` gate.
  let gate: WorkMapGateSignal | undefined;
  const xwingGateEvent = repoEvents
    .filter(
      (event) =>
        event.type === "app.command" &&
        (event.details?.verb === "test" ||
          event.details?.verb === "build" ||
          event.details?.verb === "lint" ||
          (event.details?.verb === "run" &&
            /^(?:suite|test|tests|check|lint|typecheck|gate|verify|build)$/iu.test(
              event.details?.command ?? "",
            ))),
    )
    .toSorted((a, b) => (parseIsoMs(b.at) ?? 0) - (parseIsoMs(a.at) ?? 0))[0];

  const gateCommands = draft.commands
    .filter((entry) => entry.analyzed.kind === "gate" && !entry.analyzed.dryRun)
    .toSorted(
      (a, b) =>
        (parseIsoMs(b.source.completedAt ?? b.source.updatedAt) ?? 0) -
        (parseIsoMs(a.source.completedAt ?? a.source.updatedAt) ?? 0),
    );
  const latestGateCmd = gateCommands[0];

  const xwingGateMs = parseIsoMs(xwingGateEvent?.at) ?? -1;
  const cmdGateMs =
    parseIsoMs(latestGateCmd?.source.completedAt ?? latestGateCmd?.source.updatedAt) ?? -1;

  // When a live commit SHA is known, timestamp-based gate/review freshness requires knowing when
  // HEAD was committed so out-of-band commits during a run cannot silently pass as fresh.
  const hasUnknownHeadCommitTime = headRevision !== undefined && headCommitMs === 0;

  if (latestGateCmd && isRunningStatus(latestGateCmd.source.status)) {
    gate = {
      status: "running",
      command: latestGateCmd.analyzed.label || "gate",
      source: "command",
      at: latestGateCmd.source.startedAt ?? latestGateCmd.source.updatedAt,
      fresh: false,
    };
  } else if (xwingGateEvent && xwingGateMs >= cmdGateMs) {
    const exitCode = Number(xwingGateEvent.details?.exit_code ?? "1");
    const passed = Number.isInteger(exitCode) && exitCode === 0;
    const eventDirty = xwingGateEvent.details?.dirty === "true";
    const eventHead = xwingGateEvent.details?.head_revision;
    const fresh =
      passed &&
      !dirty &&
      !eventDirty &&
      (eventHead !== undefined && headRevision !== undefined
        ? eventHead === headRevision
        : !hasUnknownHeadCommitTime && xwingGateMs >= effectiveMutationMs);
    const cmdLabel = xwingGateEvent.details?.command
      ? `xwing app ${xwingGateEvent.details.verb} ${xwingGateEvent.details.command}`
      : `xwing app ${xwingGateEvent.details?.verb ?? "test"}`;
    gate = {
      status: passed ? "passed" : "failed",
      command: cmdLabel,
      source: "xwing_event",
      at: xwingGateEvent.at,
      fresh,
      ...(Number.isInteger(exitCode) ? { exitCode } : {}),
    };
  } else if (latestGateCmd) {
    const at = latestGateCmd.source.completedAt ?? latestGateCmd.source.updatedAt;
    const gateStartMs = parseIsoMs(latestGateCmd.source.startedAt);
    const passed =
      !latestGateCmd.analyzed.outcomeGuarded &&
      latestGateCmd.source.status === "completed" &&
      (latestGateCmd.source.exitCode === 0 || latestGateCmd.source.exitCode === null) &&
      !latestGateCmd.source.outputIndicatesFailure;
    gate = {
      status: passed ? "passed" : "failed",
      command: latestGateCmd.analyzed.label || "test",
      source: "command",
      at,
      fresh:
        passed &&
        !dirty &&
        !hasUnknownHeadCommitTime &&
        gateStartMs !== null &&
        gateStartMs >= effectiveMutationMs,
      ...(latestGateCmd.source.exitCode !== null
        ? { exitCode: latestGateCmd.source.exitCode }
        : {}),
    };
  }

  // Review signal: latest review delegate with an observed run outcome.
  const latestReviewer = reviewers
    .filter((reviewer) => reviewer.status !== "idle")
    .toSorted(
      (a, b) =>
        (parseIsoMs(b.completedAt ?? b.startedAt ?? b.updatedAt) ?? 0) -
        (parseIsoMs(a.completedAt ?? a.startedAt ?? a.updatedAt) ?? 0),
    )[0];
  let review: WorkMapReviewSignal | undefined;
  let latestReviewStartMs = 0;
  if (latestReviewer) {
    const at = latestReviewer.completedAt ?? latestReviewer.startedAt ?? latestReviewer.updatedAt;
    const startMs = parseIsoMs(latestReviewer.startedAt);
    latestReviewStartMs = startMs ?? 0;
    const status =
      latestReviewer.status === "running"
        ? "running"
        : latestReviewer.status === "waiting"
          ? "waiting"
          : latestReviewer.status === "failed"
            ? "failed"
            : "completed";
    review = {
      status,
      at,
      fresh:
        status === "completed" &&
        !dirty &&
        !hasUnknownHeadCommitTime &&
        startMs !== null &&
        startMs >= effectiveMutationMs,
      threadId: latestReviewer.threadId,
    };
  }

  // Gather PRs & tickets across Xwing catalog/context manifests, publish events, and participating threads.
  const prMap = new Map<string, WorkMapPullRequestLink>();
  const addPr = (pr: WorkMapPullRequestLink | null) => {
    if (!pr) return;
    const key =
      pr.host && pr.repository && pr.number !== undefined
        ? `${pr.host.toLowerCase()}/${pr.repository.toLowerCase()}#${pr.number}`
        : pr.url;
    const prev = prMap.get(key);
    if (!prev || (!prev.title && pr.title) || (!prev.state && pr.state)) {
      prMap.set(key, {
        ...prev,
        ...pr,
        ...((pr.title ?? prev?.title) ? { title: pr.title ?? prev?.title } : {}),
        ...((pr.state ?? prev?.state) ? { state: pr.state ?? prev?.state } : {}),
      });
    }
  };
  for (const annotation of [
    ...(draft.xwingEnv?.pullRequests ?? []),
    ...(xwingDetail?.pullRequests ?? []),
  ]) {
    addPr(parsePullRequestUrl(annotation.value, "xwing_manifest", annotation.title));
  }
  for (const event of repoEvents) {
    if (event.type === "publish" && event.details?.url) {
      addPr(parsePullRequestUrl(event.details.url, "xwing_event"));
    }
  }
  for (const thread of draft.threads.values()) {
    // Only attach direct thread PRs if this thread is specifically bound to this piece's repo/branch
    // (or the lane only has this piece), avoiding cross-polluting unrelated pieces on a lead thread.
    const isSpecificToPiece =
      thread.id !== draft.laneKey ||
      thread.developmentEnvironment?.xwingEnvironmentId === draft.xwingEnv?.id ||
      (draft.branch !== null && thread.branch === draft.branch);
    if (!isSpecificToPiece) continue;
    for (const pr of thread.pullRequests) {
      addPr(parsePullRequestUrl(pr.url, "thread_link", pr.snapshot?.title, pr.snapshot?.state));
    }
  }

  const ticketMap = new Map<string, WorkMapTicketLink>();
  for (const annotation of [...(draft.xwingEnv?.tickets ?? []), ...(xwingDetail?.tickets ?? [])]) {
    ticketMap.set(annotation.value, {
      value: annotation.value,
      ...(annotation.title ? { title: annotation.title } : {}),
      source: "xwing_manifest",
    });
  }
  for (const singleTicket of [draft.xwingEnv?.ticket, xwingDetail?.ticket]) {
    if (singleTicket && !ticketMap.has(singleTicket)) {
      ticketMap.set(singleTicket, {
        value: singleTicket,
        source: "xwing_manifest",
      });
    }
  }

  // Latest activity timestamp.
  const updatedCandidates = [
    ...participants.map((p) => p.updatedAt),
    draft.xwingEnv?.updatedAt,
    gate?.at,
    review?.at,
    land?.at,
  ].filter((value): value is string => Boolean(value));
  const updatedAt =
    updatedCandidates.toSorted((a, b) => (parseIsoMs(a) ?? 0) - (parseIsoMs(b) ?? 0)).at(-1) ??
    DateTime.formatIso(DateTime.makeUnsafe(input.now));
  const lastMs = parseIsoMs(updatedAt) ?? input.now;

  // Drop old archived/landed pieces outside the lookback window unless retaining history for Links.
  if (!input.includeHistorical) {
    if (land) {
      const landMs = parseIsoMs(land.at) ?? lastMs;
      if (input.now - landMs > input.windowMs) return null;
    } else if (archived && input.now - lastMs > input.windowMs) {
      return null;
    }
  }

  // Determine stage & state using the deterministic precedence ladder.
  const anyImplRunning = effectiveImplementers.some((p) => p.status === "running");
  const anyReviewRunning = reviewers.some((p) => p.status === "running");
  const anyParticipantRunning = participants.some((p) => p.status === "running");
  const anyFailed = participants.some((p) => p.status === "failed");
  const askingUser = participants.filter((p) => p.waitingOnUserCount > 0);
  const landCmdRunning =
    latestLandCmd !== undefined && isRunningStatus(latestLandCmd.source.status);
  const landCmdFailed =
    latestLandCmd !== undefined &&
    !landCmdRunning &&
    !land &&
    (latestLandCmd.source.status === "failed" ||
      (latestLandCmd.source.exitCode !== null && latestLandCmd.source.exitCode !== 0) ||
      latestLandCmd.source.outputIndicatesFailure) &&
    (parseIsoMs(latestLandCmd.source.completedAt ?? latestLandCmd.source.updatedAt) ?? 0) >=
      effectiveMutationMs;

  const latestReviewDoneMs = review?.status === "completed" ? (parseIsoMs(review.at) ?? 0) : 0;
  const implStartedAfterReview =
    latestReviewDoneMs > 0 &&
    effectiveImplementers.some(
      (p) => (parseIsoMs(p.startedAt) ?? 0) >= latestReviewDoneMs && p.status === "running",
    );
  const mutatedAfterReview =
    latestReviewDoneMs > 0 && latestReviewStartMs > 0 && effectiveMutationMs > latestReviewStartMs;

  let stage: WorkMapStage;
  let state: WorkMapPieceState;
  let waitsOn: string | null = null;
  let sinceMs: number | null = lastMs;
  let reason: string | null = null;

  if (land) {
    stage = "landed";
    state = "done";
    sinceMs = parseIsoMs(land.at) ?? lastMs;
    reason =
      land.source === "xwing_event"
        ? "landed via xwing"
        : land.source === "command"
          ? "xwing env land succeeded"
          : land.source === "git_cherry"
            ? "cherry-picked into base"
            : "merged into base";
  } else if (landCmdRunning || landCmdFailed) {
    stage = "batch_and_verify";
    if (landCmdFailed) {
      state = "failing";
      sinceMs =
        parseIsoMs(latestLandCmd?.source.completedAt ?? latestLandCmd?.source.updatedAt) ?? lastMs;
      reason = "xwing env land failed";
    } else {
      state = "working";
      sinceMs = parseIsoMs(latestLandCmd?.source.startedAt) ?? lastMs;
      reason = "running xwing env land";
    }
  } else if (
    !dirty &&
    ahead > 0 &&
    !anyParticipantRunning &&
    review?.fresh === true &&
    gate?.fresh === true
  ) {
    stage = "ready_to_land";
    const readyMs = Math.max(parseIsoMs(review.at) ?? 0, parseIsoMs(gate.at) ?? 0) || lastMs;
    sinceMs = readyMs;
    waitsOn = "landing";
    state = input.now - readyMs > READY_TO_LAND_BLOCK_MS ? "blocked" : "waiting";
    reason = `waited ${formatDuration(input.now - readyMs)} to land`;
  } else if (
    implStartedAfterReview ||
    mutatedAfterReview ||
    (gate?.status === "failed" && !anyReviewRunning)
  ) {
    stage = "fixing";
    if (anyParticipantRunning || gate?.status === "running") {
      state = "working";
      sinceMs =
        Math.max(
          ...participants
            .filter((p) => p.status === "running")
            .map((p) => parseIsoMs(p.startedAt) ?? 0),
        ) || lastMs;
      reason = gate?.status === "failed" ? `fixing ${gate.command} failure` : "addressing review";
    } else if (askingUser.length > 0) {
      state = "waits_on_you";
      waitsOn = "you";
      sinceMs = Math.min(
        ...askingUser.map((p) => parseIsoMs(p.waitingOnUserSince ?? p.updatedAt) ?? input.now),
      );
    } else if (gate?.status === "failed" || anyFailed) {
      state = "failing";
      sinceMs = parseIsoMs(gate?.at) ?? lastMs;
      reason = gate?.status === "failed" ? `${gate.command} failed` : "run failed";
    } else {
      state = input.now - lastMs > STALLED_MS ? "stalled" : "waiting";
      reason = dirty ? "uncommitted fixes" : "fixes pending re-review";
    }
  } else if (
    anyReviewRunning ||
    review?.status === "waiting" ||
    review?.fresh === true ||
    (!anyImplRunning &&
      effectiveImplementers.some((p) => p.status === "completed") &&
      (ahead > 0 || gate?.fresh === true))
  ) {
    stage = "in_review";
    if (anyReviewRunning) {
      state = "working";
      sinceMs = parseIsoMs(latestReviewer?.startedAt) ?? lastMs;
      reason = "review in progress";
    } else if (askingUser.length > 0) {
      state = "waits_on_you";
      waitsOn = "you";
      sinceMs = Math.min(
        ...askingUser.map((p) => parseIsoMs(p.waitingOnUserSince ?? p.updatedAt) ?? input.now),
      );
    } else if (anyFailed || review?.status === "failed") {
      state = "failing";
      reason = review?.status === "failed" ? "review failed" : "run failed";
    } else if (review?.fresh) {
      const reviewedMs = parseIsoMs(review.at) ?? lastMs;
      sinceMs = reviewedMs;
      state = input.now - reviewedMs > STALLED_MS ? "stalled" : "waiting";
      const missing: string[] = [];
      if (dirty) missing.push("dirty worktree");
      if (ahead === 0) missing.push("no commits ahead");
      if (!gate?.fresh) missing.push(gate ? "gate stale" : "gate not run");
      reason = `reviewed ${formatDuration(input.now - reviewedMs)} ago · ${missing.join(", ")}`;
    } else {
      waitsOn = "reviewers";
      state = input.now - lastMs > STALLED_MS ? "stalled" : "waiting";
      reason = gate?.fresh ? "gate passed · awaiting review" : "awaiting review";
    }
  } else if (
    anyImplRunning ||
    gate?.status === "running" ||
    dirty ||
    ahead > 0 ||
    effectiveImplementers.some((p) => p.status !== "idle")
  ) {
    stage = "implementing";
    if (anyParticipantRunning || gate?.status === "running") {
      state = "working";
      sinceMs =
        Math.max(
          ...participants
            .filter((p) => p.status === "running")
            .map((p) => parseIsoMs(p.startedAt) ?? 0),
        ) || lastMs;
      if (gate?.status === "running") reason = `running ${gate.command}`;
    } else if (askingUser.length > 0) {
      state = "waits_on_you";
      waitsOn = "you";
      sinceMs = Math.min(
        ...askingUser.map((p) => parseIsoMs(p.waitingOnUserSince ?? p.updatedAt) ?? input.now),
      );
    } else if (anyFailed) {
      state = "failing";
      reason = "implementation failed";
    } else {
      state = input.now - lastMs > STALLED_MS ? "stalled" : "waiting";
      if (dirty) reason = "uncommitted changes";
    }
  } else {
    stage = "briefed";
    state = input.now - lastMs > STALLED_MS ? "stalled" : "not_started";
  }

  const primaryImpl =
    draft.implSubagents[0]?.title ??
    implementers[0]?.title ??
    draft.xwingEnv?.name ??
    branch ??
    draft.laneLead.title;
  const blocked = state === "blocked" || state === "waits_on_you";

  return {
    key: draft.key,
    laneLead: draft.laneLead,
    kind: draft.kind,
    ...(draft.xwingEnv ? { xwingEnvironmentId: draft.xwingEnv.id } : {}),
    ...(draft.xwingEnv?.number !== undefined ? { xwingNumber: draft.xwingEnv.number } : {}),
    ...(draft.xwingEnv ? { xwingName: draft.xwingEnv.name } : {}),
    ...(pinned ? { pinned: true } : {}),
    projectId: draft.projectId,
    repositoryName: draft.repositoryName,
    repositorySource: draft.repositorySource,
    branch,
    title: primaryImpl,
    stage,
    state,
    waitsOn,
    blocked,
    sinceMs,
    reason,
    participants,
    ...(git ? { git } : {}),
    ...(gate ? { gate } : {}),
    ...(review ? { review } : {}),
    ...(land ? { land } : {}),
    pullRequests: [...prMap.values()],
    tickets: [...ticketMap.values()],
    updatedAt,
  };
}
