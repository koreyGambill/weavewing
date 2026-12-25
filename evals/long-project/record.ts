// Reads what really happened, from Weavewing's database, the repository and the ticket ledger.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export interface Goal {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly purpose?: string;
  readonly notes: string;
  readonly status: string | null;
  readonly statusReason?: string;
  readonly trackerLinks: ReadonlyArray<{ readonly key: string }>;
}
export interface Task {
  readonly id: string;
  readonly threadId: string;
  readonly childThreadId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly instance: string;
  readonly model: string;
  readonly status: string;
  readonly result: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  /** `acknowledged` once the lead read the result. */
  readonly delivery: string | null;
}
export interface Question {
  readonly id: string;
  readonly prompt: string;
  readonly details?: string;
  readonly kind?: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly recommendedOptionIds: ReadonlyArray<string>;
  readonly state: string;
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly replacedBy: string | null;
  readonly answer: { readonly notes: string } | null;
}
export interface Run {
  readonly id: string;
  readonly threadId: string;
  readonly instance: string;
  readonly model: string;
  readonly status: string;
  readonly userMessageId: string;
  readonly requestedAt: string;
  readonly completedAt: string | null;
}
export interface Message {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly role: string;
  readonly text: string;
  readonly createdAt: string;
}
export interface Evidence {
  readonly sequence: number;
  readonly at: string;
  readonly threadId: string | null;
  readonly goalId: string;
  readonly kind: string;
  readonly named: boolean;
  readonly summary: string;
  readonly result?: string;
  readonly findings: number;
}
export interface GoalDecisions {
  readonly at: string;
  readonly goalId: string;
  readonly choices: ReadonlyArray<string>;
}
export interface Ticket {
  readonly id: string;
  readonly title: string;
  readonly status: string;
}
export interface Snapshot {
  readonly at: string;
  readonly reason: string;
  readonly goals: ReadonlyArray<Goal>;
  readonly tasks: ReadonlyArray<Task>;
  readonly questions: ReadonlyArray<Question>;
  readonly activeThreads: ReadonlyArray<string>;
  /** `origin/main`: the only commit that counts as landed. */
  readonly landed: string;
  /** Every local branch and checkout, a changed checkout as a commit of its files as they were. */
  readonly work: Readonly<Record<string, string>>;
  readonly demoUp: boolean;
  readonly tickets: ReadonlyArray<Ticket>;
}

/** The rows of a file that grows line by line. A killed run can leave half a line; it is skipped. */
export const readRows = <A>(path: string): ReadonlyArray<A> =>
  NodeFS.existsSync(path)
    ? NodeFS.readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as A];
          } catch {
            return [];
          }
        })
    : [];

const ENDED = ["completed", "failed", "cancelled", "interrupted", "rolled_back"];
export const isActive = (status: string) => !ENDED.includes(status);
/** The two helpers that call no model. */
export const OUTSIDE_CHECKS = "outsideChecks";
const AGENTS_HOME = "/home/user";

export function openRecord(home: string) {
  const state = NodePath.join(home, ".weave/userdata");
  const repo = NodePath.join(home, "shop");
  const remote = NodePath.join(home, "remotes/shop.git");
  const db = new NodeSqlite.DatabaseSync(NodePath.join(state, "statev2.sqlite"), {
    readOnly: true,
  });
  db.exec("PRAGMA busy_timeout = 5000");
  const payloads = (table: string, order: string): ReadonlyArray<any> =>
    db
      .prepare(`SELECT payload_json FROM orchestration_v2_projection_${table} ORDER BY ${order}`)
      .all()
      .map((row) => JSON.parse(String(row.payload_json)));

  // Agents can write this repository's config, so none of it may start a program out here.
  const git = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "--git-dir",
        NodePath.join(repo, ".git"),
        ...args,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          // Dana pushes commits that the agents may not have fetched yet.
          GIT_ALTERNATE_OBJECT_DIRECTORIES: NodePath.join(remote, "objects"),
          ...env,
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();

  /** The files of a checkout as they are now, as a commit nobody's branch points to. */
  const saveCheckout = (path: string, head: string) => {
    const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-long-index-"));
    const env = {
      GIT_INDEX_FILE: NodePath.join(scratch, "index"),
      GIT_AUTHOR_NAME: "eval",
      GIT_AUTHOR_EMAIL: "eval@localhost",
      GIT_COMMITTER_NAME: "eval",
      GIT_COMMITTER_EMAIL: "eval@localhost",
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    };
    try {
      git(["read-tree", head], env);
      git(["--work-tree", path, "add", "-A", "."], env);
      const tree = git(["write-tree"], env);
      return tree === git(["rev-parse", `${head}^{tree}`])
        ? head
        : git(["commit-tree", tree, "-p", head, "-m", "uncommitted work"], env);
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
  };
  const checkouts = () => {
    const linked = NodePath.join(repo, ".git/worktrees");
    const names = NodeFS.existsSync(linked) ? NodeFS.readdirSync(linked) : [];
    const headOf = (directory: string) => {
      const head = NodeFS.readFileSync(NodePath.join(directory, "HEAD"), "utf8").trim();
      return head.startsWith("ref: ") ? git(["rev-parse", head.slice(5)]) : head;
    };
    return [
      { path: repo, head: () => headOf(NodePath.join(repo, ".git")) },
      ...names.map((name) => ({
        path: NodePath.dirname(
          NodeFS.readFileSync(NodePath.join(linked, name, "gitdir"), "utf8").trim(),
        ).replace(AGENTS_HOME, home),
        head: () => headOf(NodePath.join(linked, name)),
      })),
    ].filter(({ path }) => path.startsWith(home) && NodeFS.existsSync(path));
  };
  const work = () => {
    const commits: Record<string, string> = {};
    for (const line of git([
      "for-each-ref",
      "--format=%(refname:short) %(objectname)",
      "refs/heads",
    ]).split("\n")) {
      const [name, sha] = line.split(" ");
      if (name && sha) commits[name] = sha;
    }
    for (const checkout of checkouts()) {
      try {
        commits[`checkout ${NodePath.relative(home, checkout.path)}`] = saveCheckout(
          checkout.path,
          checkout.head(),
        );
      } catch {
        // An agent removed or is moving this checkout right now; its branch is still recorded.
      }
    }
    return commits;
  };

  const tasks = (): ReadonlyArray<Task> =>
    payloads("subagents", "started_at").map((task) => ({
      id: task.id,
      threadId: task.threadId,
      childThreadId: task.childThreadId ?? null,
      title: task.title ?? "",
      prompt: task.prompt ?? "",
      instance: task.providerInstanceId ?? "",
      model: task.model ?? "",
      status: task.status,
      result: task.result ?? null,
      startedAt: task.startedAt ?? null,
      completedAt: task.completedAt ?? null,
      delivery: task.completionDelivery?.state ?? null,
    }));
  /** Whether a helper works in a checkout of its own that holds changes nobody has committed. */
  const helperMidEdit = () => {
    const working = new Set(
      tasks().flatMap((task) =>
        task.instance !== OUTSIDE_CHECKS && isActive(task.status) ? [task.childThreadId] : [],
      ),
    );
    const paths = new Set(
      payloads("threads", "thread_id").flatMap((thread) =>
        working.has(thread.id) && typeof thread.worktreePath === "string"
          ? [thread.worktreePath.replace(AGENTS_HOME, home)]
          : [],
      ),
    );
    return checkouts().some(({ path, head }) => {
      if (!paths.has(path)) return false;
      try {
        return saveCheckout(path, head()) !== head();
      } catch {
        // The checkout is still being made.
        return false;
      }
    });
  };
  const runs = (): ReadonlyArray<Run> =>
    payloads("runs", "requested_at, ordinal").map((run) => ({
      id: run.id,
      threadId: run.threadId,
      instance: run.providerInstanceId,
      model: run.modelSelection?.model ?? "",
      status: run.status,
      userMessageId: run.userMessageId,
      requestedAt: run.requestedAt,
      completedAt: run.completedAt ?? null,
    }));
  const questions = (threadId: string): ReadonlyArray<Question> => {
    const name = NodeCrypto.createHash("sha256").update(threadId).digest("hex");
    const path = NodePath.join(state, "thread-workspaces", `${name}.json`);
    if (!NodeFS.existsSync(path)) return [];
    return JSON.parse(NodeFS.readFileSync(path, "utf8")).workspace.questions;
  };
  const tickets = (): ReadonlyArray<Ticket> => {
    const path = NodePath.join(home, ".bitwing/bitwing.db");
    if (!NodeFS.existsSync(path)) return [];
    return bitwing(home, ["ticket", "list", "--all", "-o", "json"]).map((ticket) => ({
      id: ticket.id,
      title: ticket.title,
      status: ticket.status,
    }));
  };

  /** Main as it is on the remote, whatever the agents' clone last heard of it. */
  const landed = () =>
    NodeChildProcess.execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], {
      encoding: "utf8",
    }).trim();

  return {
    git,
    landed,
    tasks,
    helperMidEdit,
    runs,
    questions,
    tickets,
    messages: (): ReadonlyArray<Message> =>
      payloads("messages", "created_at").map((message) => ({
        id: message.id,
        threadId: message.threadId,
        runId: message.runId ?? null,
        role: message.role,
        text: message.text,
        createdAt: message.createdAt,
      })),
    goals: (): ReadonlyArray<Goal> =>
      db
        .prepare("SELECT payload_json FROM orchestration_group_projection")
        .all()
        .map((row) => JSON.parse(String(row.payload_json))),
    evidence: (): ReadonlyArray<Evidence> =>
      db
        .prepare("SELECT * FROM orchestration_group_events ORDER BY sequence")
        .all()
        .flatMap((row) => {
          const { evidence } = JSON.parse(String(row.payload_json));
          if (evidence === undefined) return [];
          const { goalId, report } = evidence;
          const actor = JSON.parse(String(row.actor_json));
          return [
            {
              sequence: Number(row.sequence),
              at: String(row.occurred_at),
              threadId: actor.threadId ?? null,
              goalId,
              kind: report.kind,
              named: Boolean(report.name ?? report.subject),
              summary: report.summary,
              ...(report.result === undefined ? {} : { result: report.result }),
              findings: report.findings?.length ?? 0,
            },
          ];
        }),
    /** The decisions recorded on goals, as they stood after each change. */
    goalDecisions: (): ReadonlyArray<GoalDecisions> =>
      db
        .prepare(
          "SELECT occurred_at, payload_json FROM orchestration_group_events ORDER BY sequence",
        )
        .all()
        .flatMap((row) =>
          (JSON.parse(String(row.payload_json)).groups ?? []).map((goal: any) => ({
            at: String(row.occurred_at),
            goalId: String(goal.id),
            choices: (goal.decisions ?? [])
              .filter((decision: any) => decision.withdrawn !== true)
              .map((decision: any) => String(decision.choice)),
          })),
        ),
    /** The threads that belong to a goal. Only these are asked to record their results. */
    goalThreads: (): ReadonlySet<string> =>
      new Set(
        db
          .prepare("SELECT payload_json FROM orchestration_group_membership_projection")
          .all()
          .map((row) => String(JSON.parse(String(row.payload_json)).thread.threadId)),
      ),
    /** Commands and edits, for what agents did in a stretch of time. */
    actions: () =>
      payloads("turn_items", "updated_at")
        .filter((item) => ["command_execution", "file_change", "dynamic_tool"].includes(item.type))
        .map((item) => ({
          threadId: String(item.threadId),
          type: String(item.type),
          startedAt: String(item.startedAt ?? item.createdAt ?? item.updatedAt),
          detail: JSON.stringify(item.input ?? item.command ?? item.title ?? "").slice(0, 300),
        })),
    usage: () =>
      payloads("provider_turns", "started_at").map((turn) => ({
        instance: String(turn.id).split(":")[2] ?? "",
        models: (turn.turnTokenUsage?.models ?? []) as ReadonlyArray<string>,
        input: Number(turn.turnTokenUsage?.inputTokens ?? 0),
        cached: Number(turn.turnTokenUsage?.cachedInputTokens ?? 0),
        output: Number(turn.turnTokenUsage?.outputTokens ?? 0),
        costUsd: turn.turnTokenUsage?.reportedCostUsd as number | undefined,
      })),
    /** A provider's own prompt to the user, which stops the turn until someone answers. */
    openPrompts: () =>
      db
        .prepare("SELECT thread_id, payload_json FROM orchestration_v2_projection_runtime_requests")
        .all()
        .map((row) => ({
          ...JSON.parse(String(row.payload_json)),
          threadId: String(row.thread_id),
        }))
        .filter((request) => request.status === "pending"),
    snapshot: (reason: string, leadThreadId: string, demoUp: boolean): Snapshot => ({
      at: new Date().toISOString(),
      reason,
      goals: db
        .prepare("SELECT payload_json FROM orchestration_group_projection")
        .all()
        .map((row) => {
          const goal = JSON.parse(String(row.payload_json));
          return {
            id: goal.id,
            kind: goal.kind,
            name: goal.name,
            parentId: goal.parentId,
            notes: goal.notes,
            status: goal.status,
            trackerLinks: goal.trackerLinks,
            ...(goal.purpose === undefined ? {} : { purpose: goal.purpose }),
            ...(goal.statusReason === undefined ? {} : { statusReason: goal.statusReason }),
          };
        }),
      tasks: tasks(),
      questions: questions(leadThreadId),
      activeThreads: [
        ...new Set(runs().flatMap((run) => (isActive(run.status) ? [run.threadId] : []))),
      ],
      landed: landed(),
      work: work(),
      demoUp,
      tickets: tickets(),
    }),
    close: () => db.close(),
  };
}
export type Record_ = ReturnType<typeof openRecord>;

/** The sandbox's own ledger, never the one of the person running the eval. */
export function bitwing(home: string, args: ReadonlyArray<string>): ReadonlyArray<any> {
  const text = NodeChildProcess.execFileSync("bitwing", [...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USER: "user",
      BITWING_DB: NodePath.join(home, ".bitwing/bitwing.db"),
      BITWING_REMOTE: "off",
    },
  });
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}
