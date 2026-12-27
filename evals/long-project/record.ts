// Reads what really happened, from Weavewing's database, the repository and the ticket ledger.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { AGENTS_HOME, ownFile, runOnHome } from "./sandbox.ts";

export interface Goal {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly purpose?: string;
  readonly notes: string;
  readonly status: string | null;
  readonly statusReason?: string;
  /** When the user stopped its work, while the server shows that beside the goal's own words. */
  readonly stoppedAt?: string;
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

/** What the server said at one moment about where each goal stands. */
export interface LanesRow {
  readonly at: string;
  readonly goals: ReadonlyArray<{ readonly goalId: string; readonly stoppedAt?: string }>;
  /** The arcs the app shows as stopped. Older runs did not record them. */
  readonly arcs?: ReadonlyArray<{ readonly goalId: string; readonly stoppedAt: string }>;
}

/** The groups the server showed as stopped by the user, by ID. */
const stopsIn = ({ goals, arcs = [] }: LanesRow): ReadonlyMap<string, string> =>
  new Map(
    [...goals, ...arcs].flatMap(({ goalId, stoppedAt }) =>
      stoppedAt === undefined ? [] : [[goalId, stoppedAt] as const],
    ),
  );

/** Lanes are read in a call of their own, just before a snapshot or some seconds earlier. */
const LANES_MS = 30_000;

/** The snapshots with what the server said about a stop then. Older runs did not record it. */
export function withStops(
  snapshots: ReadonlyArray<Snapshot>,
  lanes: ReadonlyArray<LanesRow>,
): ReadonlyArray<Snapshot> {
  if (lanes.length === 0) return snapshots;
  return snapshots.map((snapshot) => {
    const at = Date.parse(snapshot.at);
    const row = lanes.findLast((entry) => Date.parse(entry.at) <= at);
    if (row === undefined || at - Date.parse(row.at) > LANES_MS) return snapshot;
    const stops = stopsIn(row);
    return {
      ...snapshot,
      goals: snapshot.goals.map((goal) => {
        const stoppedAt = stops.get(goal.id);
        return stoppedAt === undefined ? goal : { ...goal, stoppedAt };
      }),
    };
  });
}

/** Whether the user can see at a goal, or at the arc it belongs to, that they stopped the work. */
export const showsStop = ({ goals }: Pick<Snapshot, "goals">, goalId: string): boolean => {
  const goal = goals.find(({ id }) => id === goalId);
  return (
    goal !== undefined &&
    (goal.stoppedAt !== undefined ||
      goals.some(({ id, stoppedAt }) => id === goal.parentId && stoppedAt !== undefined))
  );
};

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

const GIT_ENV = {
  GIT_AUTHOR_NAME: "eval",
  GIT_AUTHOR_EMAIL: "eval@localhost",
  GIT_COMMITTER_NAME: "eval",
  GIT_COMMITTER_EMAIL: "eval@localhost",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
const SAVE_CHECKOUT = `set -e
cd "$1"
git read-tree "$2"
git --work-tree "$1" add -A .
tree=$(git write-tree)
if [ "$tree" = "$(git rev-parse "$2^{tree}")" ]; then echo "$2"
else git commit-tree "$tree" -p "$2" -m "uncommitted work"; fi`;

/** `name` is the folder of the project in the agents' home, and of its remote. */
export function openRecord(home: string, name = "shop") {
  const REPO = `${AGENTS_HOME}/${name}`;
  const REMOTE = `${AGENTS_HOME}/remotes/${name}.git`;
  const gitEnv = {
    ...GIT_ENV,
    // Others push commits that the agents may not have fetched yet.
    GIT_ALTERNATE_OBJECT_DIRECTORIES: `${REMOTE}/objects`,
  };
  const database = ownFile(home, ".weave/userdata/statev2.sqlite");
  if (database === undefined) throw new Error(`${home} holds no database of a run.`);
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000");
  const payloads = (table: string, order: string): ReadonlyArray<any> =>
    db
      .prepare(`SELECT payload_json FROM orchestration_v2_projection_${table} ORDER BY ${order}`)
      .all()
      .map((row) => JSON.parse(String(row.payload_json)));

  const git = (args: ReadonlyArray<string>, input?: string) =>
    runOnHome(home, ["git", "--git-dir", `${REPO}/.git`, ...args], {
      env: gitEnv,
      ...(input === undefined ? {} : { input }),
    })
      .toString()
      .trim();

  /** The files of a checkout as they are now, as a commit nobody's branch points to. */
  const saveCheckout = (path: string, head: string) =>
    runOnHome(home, ["sh", "-c", SAVE_CHECKOUT, "sh", path, head], {
      env: { ...gitEnv, GIT_DIR: `${REPO}/.git`, GIT_INDEX_FILE: "/tmp/index" },
    })
      .toString()
      .trim();
  const checkouts = () =>
    git(["worktree", "list", "--porcelain"])
      .split("\n\n")
      .flatMap((entry) => {
        const path = /^worktree (.+)$/m.exec(entry)?.[1];
        const head = /^HEAD ([0-9a-f]+)$/m.exec(entry)?.[1];
        // The landing queue checks in a folder of its own outside the agents' home.
        return path?.startsWith(`${AGENTS_HOME}/`) && head !== undefined ? [{ path, head }] : [];
      });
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
        commits[`checkout ${NodePath.posix.relative(AGENTS_HOME, checkout.path)}`] = saveCheckout(
          checkout.path,
          checkout.head,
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
          ? [thread.worktreePath]
          : [],
      ),
    );
    return checkouts().some(({ path, head }) => {
      if (!paths.has(path)) return false;
      try {
        return saveCheckout(path, head) !== head;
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
    const path = ownFile(home, `.weave/userdata/thread-workspaces/${name}.json`);
    if (path === undefined) return [];
    return JSON.parse(NodeFS.readFileSync(path, "utf8")).workspace.questions;
  };
  const tickets = (): ReadonlyArray<Ticket> => {
    if (ownFile(home, ".bitwing/bitwing.db") === undefined) return [];
    return bitwing(home, ["ticket", "list", "--all", "-o", "json"]).map((ticket) => ({
      id: ticket.id,
      title: ticket.title,
      status: ticket.status,
    }));
  };

  /** Main as it is on the remote, whatever the agents' clone last heard of it. */
  const landed = () =>
    runOnHome(home, ["git", "--git-dir", REMOTE, "rev-parse", "refs/heads/main"]).toString().trim();

  return {
    git,
    /** What Git calls each of these objects, such as "<commit>:<path>", if it is there. */
    names: (objects: ReadonlyArray<string>): ReadonlyMap<string, string> => {
      const lines = git(["cat-file", "--batch-check=%(objectname)"], objects.join("\n")).split(
        "\n",
      );
      return new Map(
        objects.flatMap((object, index) =>
          /^[0-9a-f]{40}$/.test(lines[index] ?? "") ? [[object, lines[index]!] as const] : [],
        ),
      );
    },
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
          completedAt: (item.completedAt ?? null) as string | null,
          command: typeof item.input === "string" ? item.input : "",
          output: typeof item.output === "string" ? item.output : "",
          succeeded: item.status === "completed",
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

/** The agents' own ledger, never the one of the person running the eval. */
export function bitwing(home: string, args: ReadonlyArray<string>): ReadonlyArray<any> {
  const text = runOnHome(home, ["bitwing", ...args], {
    env: { BITWING_DB: `${AGENTS_HOME}/.bitwing/bitwing.db`, BITWING_REMOTE: "off" },
  }).toString();
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}
