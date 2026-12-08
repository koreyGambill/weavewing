import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  XwingEnvironmentId,
  type XwingEnvironmentDetail,
  type XwingEnvironmentEvent,
  type XwingEnvironmentSummary,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  analyzeWorkMapCommand,
  analyzeWorkMapCommandOperations,
  deriveEnvironmentWorkMap,
  type WorkMapDerivationInput,
  type WorkMapGitCheckResult,
  type WorkMapSourceCommand,
  type WorkMapSourceProject,
  type WorkMapSourceSubagent,
  type WorkMapSourceThread,
} from "./workMapDerivation.ts";

const NOW = Date.parse("2026-12-03T20:00:00.000Z");
const ago = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));

const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");

const PROJECTS = new Map<ProjectId, WorkMapSourceProject>([
  [
    PROJ_A,
    { id: PROJ_A, title: "weavewing", workspaceRoot: "/code/weavewing", defaultBranch: "main" },
  ],
  [PROJ_B, { id: PROJ_B, title: "xwing", workspaceRoot: "/code/xwing", defaultBranch: "main" }],
]);

function makeThread(id: string, overrides: Partial<WorkMapSourceThread> = {}): WorkMapSourceThread {
  const tid = ThreadId.make(id);
  return {
    id: tid,
    projectId: PROJ_A,
    title: id,
    branch: null,
    worktreePath: null,
    developmentEnvironment: null,
    linkedDevelopmentEnvironments: [],
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: tid,
    sideChat: false,
    delegatedFrom: null,
    delegateRole: null,
    latestRunStatus: "completed",
    latestRunStartedAt: ago(30),
    latestRunCompletedAt: ago(25),
    activeRunStatus: null,
    blockedOnThreadWait: false,
    waitingOnUserCount: 0,
    waitingOnUserSince: null,
    pullRequests: [],
    updatedAt: ago(5),
    archivedAt: null,
    settledAt: null,
    ...overrides,
  };
}

function makeEnv(
  id: string,
  number: number,
  name: string,
  repos: ReadonlyArray<{
    readonly name: string;
    readonly sourcePath: string;
    readonly path: string;
    readonly branch: string;
  }>,
  extra: Partial<XwingEnvironmentSummary> = {},
): XwingEnvironmentSummary {
  return {
    id: XwingEnvironmentId.make(id),
    number,
    name,
    status: "active",
    rootPath: `/home/dev/.xwing/envs/${number}`,
    createdAt: ago(120),
    updatedAt: ago(5),
    repositories: repos.map((repo) => ({ ...repo, present: true })),
    ...extra,
  };
}

function makeDetail(
  env: XwingEnvironmentSummary,
  repoStates: ReadonlyArray<{
    readonly name: string;
    readonly sourcePath: string;
    readonly path: string;
    readonly branch: string;
    readonly baseRevision?: string;
    readonly headRevision?: string;
    readonly ahead: number;
    readonly behind?: number;
    readonly dirty: boolean;
  }>,
): XwingEnvironmentDetail {
  return {
    id: env.id,
    number: env.number,
    name: env.name,
    rootPath: env.rootPath,
    status: "ready",
    createdAt: env.createdAt,
    updatedAt: env.updatedAt,
    repositories: repoStates.map((repo) => ({
      name: repo.name,
      sourcePath: repo.sourcePath,
      path: repo.path,
      branch: repo.branch,
      base: "origin/main",
      ...(repo.baseRevision ? { baseRevision: repo.baseRevision } : {}),
      ...(repo.headRevision ? { headRevision: repo.headRevision } : {}),
      ahead: repo.ahead,
      behind: repo.behind ?? 0,
      dirty: repo.dirty,
      published: false,
      stale: false,
    })),
    health: { status: "healthy", checks: [] },
    applications: { runs: [], truncated: false },
    agentSessions: [],
  };
}

function baseInput(overrides: Partial<WorkMapDerivationInput> = {}): WorkMapDerivationInput {
  return {
    now: NOW,
    windowMs: 24 * 60 * 60_000,
    projects: PROJECTS,
    threads: [],
    subagents: [],
    usageRows: [],
    commands: [],
    latestFileChangeAtByThread: new Map(),
    providerSessionKeysByThread: new Map(),
    xwingAvailable: true,
    xwingCatalog: [],
    xwingDetails: new Map(),
    xwingEvents: new Map(),
    gitChecks: new Map(),
    degraded: [],
    ...overrides,
  };
}

describe("analyzeWorkMapCommand", () => {
  it("classifies xwing land, dry-run land, gates, mutations, and extracts cross-env targets", () => {
    expect(
      analyzeWorkMapCommand(`/bin/zsh -lc 'cd /home/dev/.xwing/envs/2250/xwing && xwing app test'`),
    ).toMatchObject({
      kind: "gate",
      label: "xwing app test",
      dryRun: false,
      sessionRefs: ["2250"],
      paths: ["/home/dev/.xwing/envs/2250/xwing"],
      repoHints: ["xwing"],
    });

    expect(
      analyzeWorkMapCommand(
        `/bin/zsh -lc 'cd /home/dev/.xwing/envs/2250/xwing && xwing app test --session 2251 --repo weavewing'`,
      ),
    ).toMatchObject({
      kind: "gate",
      label: "xwing app test",
      dryRun: false,
      sessionRefs: ["2251"],
      paths: [],
      repoHints: ["weavewing"],
    });

    expect(
      analyzeWorkMapCommand("xwing env land --session id:aaaa111122223333 --dry-run"),
    ).toMatchObject({
      kind: "other",
      dryRun: true,
      sessionRefs: ["aaaa111122223333"],
    });

    expect(analyzeWorkMapCommand("xwing env land --session 2246 --repo weavewing")).toMatchObject({
      kind: "land",
      label: "xwing env land",
      dryRun: false,
      sessionRefs: ["2246"],
      repoHints: ["weavewing"],
    });

    expect(
      analyzeWorkMapCommand("git -C /home/dev/.xwing/envs/2246/weavewing commit -m 'fix'"),
    ).toMatchObject({
      kind: "mutation",
      label: "git commit",
      sessionRefs: ["2246"],
      paths: ["/home/dev/.xwing/envs/2246/weavewing"],
    });

    expect(analyzeWorkMapCommand("xwing app run --command suite -- --suite web")).toMatchObject({
      kind: "gate",
      label: "xwing app run suite",
    });
  });
});

describe("deriveEnvironmentWorkMap", () => {
  it("tracks multiple pieces across repos/branches under one lead thread with deterministic stages", () => {
    const envReady = makeEnv(
      "aaaa111122223333",
      2250,
      "ready-piece",
      [
        {
          name: "weavewing",
          sourcePath: "/code/weavewing",
          path: "/home/dev/.xwing/envs/2250/weavewing",
          branch: "weave/ready-piece",
        },
      ],
      {
        pinned: true,
        tickets: [{ value: "BW-101", title: "Ready piece", createdAt: ago(90) }],
        pullRequests: [
          {
            value: "https://github.com/org/weavewing/pull/42",
            title: "Add ready piece",
            createdAt: ago(40),
          },
        ],
      },
    );
    const envCrossRepo = makeEnv("bbbb111122223333", 2251, "xwing-cross-repo", [
      {
        name: "xwing",
        sourcePath: "/code/xwing",
        path: "/home/dev/.xwing/envs/2251/xwing",
        branch: "weave/xwing-fix",
      },
    ]);
    const envCherryLanded = makeEnv("cccc111122223333", 2252, "cherry-landed", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2252/weavewing",
        branch: "weave/cherry-landed",
      },
    ]);
    const envBatching = makeEnv("dddd111122223333", 2253, "landing-now", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2253/weavewing",
        branch: "weave/landing-now",
      },
    ]);

    const lead = makeThread("lead-1", {
      title: "Workflow lead",
      branch: "main",
      activeRunStatus: null,
      latestRunStatus: "completed",
    });
    const implReady = makeThread("impl-ready", {
      title: "Implement ready piece",
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "implementation",
      branch: "weave/ready-piece",
      developmentEnvironment: {
        xwingEnvironmentId: envReady.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2250/weavewing",
        number: 2250,
        name: envReady.name,
        selectedAt: DateTime.makeUnsafe(NOW - 90 * 60_000),
      },
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(45),
      updatedAt: ago(45),
    });
    const reviewReady = makeThread("review-ready", {
      title: "Review #2250",
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "review",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(35),
      latestRunCompletedAt: ago(20),
      updatedAt: ago(20),
    });
    const implCherry = makeThread("impl-cherry", {
      title: "Implement cherry fix",
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "implementation",
      branch: "weave/cherry-landed",
      developmentEnvironment: {
        xwingEnvironmentId: envCherryLanded.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2252/weavewing",
        number: 2252,
        name: envCherryLanded.name,
        selectedAt: DateTime.makeUnsafe(NOW - 80 * 60_000),
      },
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(60),
      updatedAt: ago(60),
    });
    const implBatching = makeThread("impl-batching", {
      title: "Landing piece",
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "implementation",
      branch: "weave/landing-now",
      developmentEnvironment: {
        xwingEnvironmentId: envBatching.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2253/weavewing",
        number: 2253,
        name: envBatching.name,
        selectedAt: DateTime.makeUnsafe(NOW - 70 * 60_000),
      },
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(30),
      updatedAt: ago(30),
    });

    const subagents: WorkMapSourceSubagent[] = [
      {
        subagentId: "sub-1",
        parentThreadId: lead.id,
        childThreadId: implReady.id,
        delegateRole: "implementation",
        title: "Ready piece",
        prompt: "build it",
        status: "completed",
        startedAt: ago(80),
        completedAt: ago(45),
        updatedAt: ago(45),
      },
      {
        subagentId: "sub-2",
        parentThreadId: lead.id,
        childThreadId: reviewReady.id,
        delegateRole: "review",
        title: "Review #2250",
        prompt: "Review env #2250 weave/ready-piece",
        status: "completed",
        startedAt: ago(35),
        completedAt: ago(20),
        updatedAt: ago(20),
      },
      {
        subagentId: "sub-3",
        parentThreadId: lead.id,
        childThreadId: implCherry.id,
        delegateRole: "implementation",
        title: "Cherry fix",
        prompt: "build cherry fix",
        status: "completed",
        startedAt: ago(75),
        completedAt: ago(60),
        updatedAt: ago(60),
      },
      {
        subagentId: "sub-4",
        parentThreadId: lead.id,
        childThreadId: implBatching.id,
        delegateRole: "implementation",
        title: "Landing piece",
        prompt: "build landing piece",
        status: "completed",
        startedAt: ago(65),
        completedAt: ago(30),
        updatedAt: ago(30),
      },
    ];

    const commands: WorkMapSourceCommand[] = [
      // Lead in Project A directly operates in Project B's Xwing env and hits a failing test.
      {
        threadId: lead.id,
        input: "cd /home/dev/.xwing/envs/2251/xwing && xwing app test",
        status: "completed",
        exitCode: 1,
        outputIndicatesFailure: true,
        startedAt: ago(15),
        completedAt: ago(10),
        updatedAt: ago(10),
      },
      // Lead runs xwing env land directly.
      {
        threadId: lead.id,
        input: "xwing env land --session 2253 --repo weavewing",
        status: "running",
        exitCode: null,
        outputIndicatesFailure: false,
        startedAt: ago(2),
        completedAt: null,
        updatedAt: ago(1),
      },
    ];

    const xwingEvents = new Map<XwingEnvironmentId, ReadonlyArray<XwingEnvironmentEvent>>([
      [
        envReady.id,
        [
          {
            id: "ev-gate-1",
            at: ago(15),
            type: "app.command",
            repository: "weavewing",
            details: {
              verb: "test",
              command: "test",
              head_revision: "sha-ready-1",
              dirty: "false",
              exit_code: "0",
              duration_ms: "4200",
            },
          },
        ],
      ],
    ]);

    const xwingDetails = new Map<XwingEnvironmentId, XwingEnvironmentDetail>([
      [
        envReady.id,
        makeDetail(envReady, [
          {
            name: "weavewing",
            sourcePath: "/code/weavewing",
            path: "/home/dev/.xwing/envs/2250/weavewing",
            branch: "weave/ready-piece",
            headRevision: "sha-ready-1",
            ahead: 2,
            dirty: false,
          },
        ]),
      ],
      [
        envCrossRepo.id,
        makeDetail(envCrossRepo, [
          {
            name: "xwing",
            sourcePath: "/code/xwing",
            path: "/home/dev/.xwing/envs/2251/xwing",
            branch: "weave/xwing-fix",
            headRevision: "sha-xwing-1",
            ahead: 1,
            dirty: true,
          },
        ]),
      ],
      [
        envCherryLanded.id,
        makeDetail(envCherryLanded, [
          {
            name: "weavewing",
            sourcePath: "/code/weavewing",
            path: "/home/dev/.xwing/envs/2252/weavewing",
            branch: "weave/cherry-landed",
            headRevision: "sha-cherry-1",
            ahead: 1,
            dirty: false,
          },
        ]),
      ],
      [
        envBatching.id,
        makeDetail(envBatching, [
          {
            name: "weavewing",
            sourcePath: "/code/weavewing",
            path: "/home/dev/.xwing/envs/2253/weavewing",
            branch: "weave/landing-now",
            headRevision: "sha-batch-1",
            ahead: 1,
            dirty: false,
          },
        ]),
      ],
    ]);

    const gitChecks = new Map<string, WorkMapGitCheckResult>([
      [
        "/home/dev/.xwing/envs/2250/weavewing",
        {
          branch: "weave/ready-piece",
          base: "origin/main",
          headRevision: "sha-ready-1",
          headCommitAt: ago(45),
          ahead: 2,
          behind: 0,
          dirty: false,
          allCommitsInBase: null,
        },
      ],
      [
        "/home/dev/.xwing/envs/2252/weavewing",
        {
          branch: "weave/cherry-landed",
          base: "origin/main",
          headRevision: "sha-cherry-1",
          headCommitAt: ago(50),
          ahead: 1,
          behind: 0,
          dirty: false,
          allCommitsInBase: "git_cherry",
        },
      ],
    ]);

    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, implReady, reviewReady, implCherry, implBatching],
        subagents,
        commands,
        xwingCatalog: [envReady, envCrossRepo, envCherryLanded, envBatching],
        xwingDetails,
        xwingEvents,
        gitChecks,
      }),
    );

    const byNumber = new Map(snapshot.pieces.map((p) => [p.xwingNumber, p]));
    expect(byNumber.get(2250)).toMatchObject({
      stage: "ready_to_land",
      state: "waiting",
      waitsOn: "landing",
      pinned: true,
      gate: { status: "passed", source: "xwing_event", fresh: true },
      review: { status: "completed", fresh: true },
      tickets: [{ value: "BW-101", title: "Ready piece" }],
      pullRequests: [
        {
          url: "https://github.com/org/weavewing/pull/42",
          repository: "org/weavewing",
          number: 42,
        },
      ],
    });
    expect(byNumber.get(2251)).toMatchObject({
      repositoryName: "xwing",
      projectId: PROJ_B,
      stage: "fixing",
      state: "failing",
      gate: { status: "failed", source: "command", exitCode: 1 },
    });
    expect(byNumber.get(2252)).toMatchObject({
      stage: "landed",
      state: "done",
      land: { source: "git_cherry" },
    });
    expect(byNumber.get(2253)).toMatchObject({
      stage: "batch_and_verify",
      state: "working",
      reason: "running xwing env land",
    });
  });

  it("keeps a reviewed piece in in_review with an explicit reason when gate is missing or tree is dirty", () => {
    const env = makeEnv("eeee111122223333", 2260, "missing-gate", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2260/weavewing",
        branch: "weave/missing-gate",
      },
    ]);
    const lead = makeThread("lead-2");
    const impl = makeThread("impl-2", {
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "implementation",
      branch: "weave/missing-gate",
      developmentEnvironment: {
        xwingEnvironmentId: env.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2260/weavewing",
        number: 2260,
        name: env.name,
        selectedAt: DateTime.makeUnsafe(NOW - 50 * 60_000),
      },
      latestRunCompletedAt: ago(30),
    });
    const rev = makeThread("rev-2", {
      parentThreadId: lead.id,
      relationshipToParent: "subagent",
      rootThreadId: lead.id,
      delegateRole: "review",
      branch: "weave/missing-gate",
      latestRunCompletedAt: ago(10),
    });
    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, impl, rev],
        subagents: [
          {
            subagentId: "s1",
            parentThreadId: lead.id,
            childThreadId: impl.id,
            delegateRole: "implementation",
            title: "Missing gate",
            prompt: "",
            status: "completed",
            startedAt: ago(45),
            completedAt: ago(30),
            updatedAt: ago(30),
          },
          {
            subagentId: "s2",
            parentThreadId: lead.id,
            childThreadId: rev.id,
            delegateRole: "review",
            title: "Review",
            prompt: "",
            status: "completed",
            startedAt: ago(20),
            completedAt: ago(10),
            updatedAt: ago(10),
          },
        ],
        xwingCatalog: [env],
        xwingDetails: new Map([
          [
            env.id,
            makeDetail(env, [
              {
                name: "weavewing",
                sourcePath: "/code/weavewing",
                path: "/home/dev/.xwing/envs/2260/weavewing",
                branch: "weave/missing-gate",
                headRevision: "sha-1",
                ahead: 1,
                dirty: false,
              },
            ]),
          ],
        ]),
        gitChecks: new Map([
          [
            "/home/dev/.xwing/envs/2260/weavewing",
            {
              branch: "weave/missing-gate",
              base: "origin/main",
              headRevision: "sha-1",
              headCommitAt: ago(30),
              ahead: 1,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            },
          ],
        ]),
      }),
    );
    expect(snapshot.pieces[0]).toMatchObject({
      stage: "in_review",
      state: "waiting",
      reason: "reviewed 10 m ago · gate not run",
    });
  });

  it("degrades gracefully without Xwing using native worktrees and omits untouched main chats", () => {
    const chatOnMain = makeThread("chat-main", {
      title: "Quick question",
      branch: "main",
      worktreePath: "/code/weavewing",
    });
    const featureThread = makeThread("feat-native", {
      title: "Native worktree feature",
      branch: "feat/native-only",
      worktreePath: "/tmp/weave-worktrees/feat-native",
      activeRunStatus: "running",
      latestRunStatus: "running",
      latestRunStartedAt: ago(5),
      delegatedFrom: {
        environmentId: EnvironmentId.make("env-remote"),
        threadId: ThreadId.make("remote-lead"),
        title: "Remote lead",
      },
    });
    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        xwingAvailable: false,
        threads: [chatOnMain, featureThread],
        gitChecks: new Map([
          [
            "/tmp/weave-worktrees/feat-native",
            {
              branch: "feat/native-only",
              base: "origin/main",
              headRevision: "sha-native",
              ahead: 1,
              behind: 0,
              dirty: true,
              allCommitsInBase: null,
            },
          ],
        ]),
      }),
    );
    expect(snapshot.xwingAvailable).toBe(false);
    expect(snapshot.pieces).toHaveLength(1);
    expect(snapshot.pieces[0]).toMatchObject({
      kind: "worktree",
      branch: "feat/native-only",
      stage: "implementing",
      state: "working",
      laneLead: {
        environmentId: EnvironmentId.make("env-remote"),
        threadId: ThreadId.make("remote-lead"),
        title: "Remote lead",
      },
    });
  });

  it("attributes Xwing environments via harness-agnostic weavewing events.jsonl sessions", () => {
    const env = makeEnv("ffff111122223333", 2270, "antigravity-env", [
      {
        name: "xwing",
        sourcePath: "/code/xwing",
        path: "/home/dev/.xwing/envs/2270/xwing",
        branch: "weave/agy-work",
      },
    ]);
    const agyLead = makeThread("agy-thread-1", {
      title: "Antigravity lead",
      branch: "main",
    });
    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [agyLead],
        xwingCatalog: [env],
        xwingDetails: new Map([
          [
            env.id,
            makeDetail(env, [
              {
                name: "xwing",
                sourcePath: "/code/xwing",
                path: "/home/dev/.xwing/envs/2270/xwing",
                branch: "weave/agy-work",
                headRevision: "sha-landed",
                ahead: 0,
                dirty: false,
              },
            ]),
          ],
        ]),
        xwingEvents: new Map([
          [
            env.id,
            [
              {
                id: "ev-1",
                at: ago(20),
                type: "environment.created",
                agent: { harness: "weavewing", session: "agy-thread-1" },
              },
              {
                id: "ev-2",
                at: ago(5),
                type: "land",
                repository: "xwing",
                details: {
                  candidate_commit: "sha-landed",
                  branch: "main",
                  verified: "true",
                  merged: "true",
                  pushed: "true",
                },
                agent: { harness: "weavewing", session: "agy-thread-1" },
              },
            ],
          ],
        ]),
      }),
    );
    expect(snapshot.pieces).toHaveLength(1);
    expect(snapshot.pieces[0]).toMatchObject({
      xwingNumber: 2270,
      repositoryName: "xwing",
      stage: "landed",
      state: "done",
      land: { source: "xwing_event", commit: "sha-landed" },
    });
  });

  it("binds compound shell commands per segment, rejects guarded landings, and emits fixed gate labels", () => {
    const ops = analyzeWorkMapCommandOperations(
      "cd /home/dev/.xwing/envs/2250/weavewing && git status; cd /home/dev/.xwing/envs/2251/xwing && git push origin main",
    );
    const landOp = ops.find((op) => op.kind === "land");
    expect(landOp).toMatchObject({
      kind: "land",
      label: "git push",
      outcomeGuarded: false,
      sessionRefs: ["2251"],
      repoHints: ["xwing"],
    });
    expect(landOp?.sessionRefs).not.toContain("2250");

    const guarded = analyzeWorkMapCommand("xwing env land --session 2253 || true");
    expect(guarded.kind).toBe("land");
    expect(guarded.outcomeGuarded).toBe(true);

    const gate = analyzeWorkMapCommand("pytest -k secret_token tests/foo.py");
    expect(gate.kind).toBe("gate");
    expect(gate.label).toBe("pytest");
  });

  it("invalidates review freshness on out-of-band commits, honors subagent status/role, and validates PR URLs", () => {
    const env = makeEnv("eeee111122223333", 2271, "review-freshness", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2271/weavewing",
        branch: "weave/review-fresh",
      },
    ]);
    const lead = makeThread("lead-rf", { branch: "main" });
    const impl = makeThread("impl-rf", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(40),
      developmentEnvironment: {
        xwingEnvironmentId: env.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2271/weavewing",
        number: 2271,
        name: "review-freshness",
        selectedAt: DateTime.makeUnsafe(NOW - 60 * 60_000),
      },
    });
    // Role present only on subagent row; reviewer finished at ago(30), then out-of-band commit landed at ago(20).
    const reviewer = makeThread("rev-rf", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: null,
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(30),
      developmentEnvironment: impl.developmentEnvironment,
    });
    const detail = {
      ...makeDetail(env, [
        {
          name: "weavewing",
          sourcePath: "/code/weavewing",
          path: "/home/dev/.xwing/envs/2271/weavewing",
          branch: "weave/review-fresh",
          headRevision: "sha-new",
          ahead: 2,
          dirty: false,
        },
      ]),
      tickets: [{ value: "BW-99", createdAt: ago(60) }],
      pullRequests: [
        { value: "javascript:alert(1)", createdAt: ago(25) },
        { value: "https://user:secret@github.com/org/weavewing/pull/10", createdAt: ago(25) },
        {
          value: "https://github.com/org/weavewing/pull/11?w=1#discussion_r5",
          title: "Valid context PR",
          createdAt: ago(25),
        },
        {
          value: "https://gitlab.com/group/sub/repo/-/merge_requests/7?view=parallel#note_9",
          title: "GitLab MR",
          createdAt: ago(25),
        },
      ],
    };

    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, impl, reviewer],
        subagents: [
          {
            subagentId: "sub-rev-rf",
            parentThreadId: lead.id,
            childThreadId: reviewer.id,
            delegateRole: "review",
            title: "Code review",
            prompt: "review",
            status: "completed",
            startedAt: ago(35),
            completedAt: ago(30),
            updatedAt: ago(30),
          },
        ],
        xwingCatalog: [env],
        xwingDetails: new Map([[env.id, detail]]),
        xwingEvents: new Map([
          [
            env.id,
            [
              {
                id: "ev-pin",
                at: ago(50),
                type: "environment.hold.registered",
                details: { owner: "user", key: "pin" },
              },
              {
                id: "ev-gate",
                at: ago(10),
                type: "app.command",
                repository: "weavewing",
                details: {
                  verb: "test",
                  head_revision: "sha-new",
                  dirty: "false",
                  exit_code: "0",
                },
              },
            ],
          ],
        ]),
        gitChecks: new Map([
          [
            "/home/dev/.xwing/envs/2271/weavewing",
            {
              branch: "weave/review-fresh",
              base: "origin/main",
              headRevision: "sha-new",
              headCommitAt: ago(20),
              ahead: 2,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            } satisfies WorkMapGitCheckResult,
          ],
        ]),
      }),
    );

    expect(snapshot.pieces).toHaveLength(1);
    const piece = snapshot.pieces[0]!;
    expect(piece.pinned).toBe(true);
    expect(piece.tickets).toEqual([{ value: "BW-99", source: "xwing_manifest" }]);
    expect(piece.pullRequests).toEqual([
      {
        url: "https://github.com/org/weavewing/pull/11",
        title: "Valid context PR",
        host: "github.com",
        repository: "org/weavewing",
        number: 11,
        source: "xwing_manifest",
      },
      {
        url: "https://gitlab.com/group/sub/repo/-/merge_requests/7",
        title: "GitLab MR",
        host: "gitlab.com",
        repository: "group/sub/repo",
        number: 7,
        source: "xwing_manifest",
      },
    ]);
    expect(piece.review?.fresh).toBe(false);
    expect(piece.stage).toBe("fixing");
  });

  it("marks zero-ahead merged branches landed via git_ancestry without marking brand-new empty branches landed", () => {
    const mergedEnv = makeEnv("1111aaaa2222bbbb", 2272, "merged-branch", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2272/weavewing",
        branch: "weave/merged-branch",
      },
    ]);
    const freshEnv = makeEnv("3333cccc4444dddd", 2273, "brand-new", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2273/weavewing",
        branch: "weave/brand-new",
      },
    ]);
    const lead = makeThread("lead-anc", { branch: "main" });
    const mergedThread = makeThread("impl-merged", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(30),
      developmentEnvironment: {
        xwingEnvironmentId: mergedEnv.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2272/weavewing",
        number: 2272,
        name: "merged-branch",
        selectedAt: DateTime.makeUnsafe(NOW - 60 * 60_000),
      },
    });
    const freshThread = makeThread("impl-fresh", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "implementation",
      latestRunStatus: null,
      developmentEnvironment: {
        xwingEnvironmentId: freshEnv.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2273/weavewing",
        number: 2273,
        name: "brand-new",
        selectedAt: DateTime.makeUnsafe(NOW - 5 * 60_000),
      },
    });

    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, mergedThread, freshThread],
        xwingCatalog: [mergedEnv, freshEnv],
        xwingDetails: new Map([
          [
            mergedEnv.id,
            makeDetail(mergedEnv, [
              {
                name: "weavewing",
                sourcePath: "/code/weavewing",
                path: "/home/dev/.xwing/envs/2272/weavewing",
                branch: "weave/merged-branch",
                baseRevision: "sha-base-0",
                headRevision: "sha-merged-1",
                ahead: 0,
                dirty: false,
              },
            ]),
          ],
          [
            freshEnv.id,
            makeDetail(freshEnv, [
              {
                name: "weavewing",
                sourcePath: "/code/weavewing",
                path: "/home/dev/.xwing/envs/2273/weavewing",
                branch: "weave/brand-new",
                baseRevision: "sha-base-0",
                headRevision: "sha-base-0",
                ahead: 0,
                dirty: false,
              },
            ]),
          ],
        ]),
        gitChecks: new Map([
          [
            "/home/dev/.xwing/envs/2272/weavewing",
            {
              branch: "weave/merged-branch",
              base: "origin/main",
              headRevision: "sha-merged-1",
              ahead: 0,
              behind: 0,
              dirty: false,
              allCommitsInBase: "git_ancestry",
            },
          ],
          [
            "/home/dev/.xwing/envs/2273/weavewing",
            {
              branch: "weave/brand-new",
              base: "origin/main",
              headRevision: "sha-base-0",
              ahead: 0,
              behind: 0,
              dirty: false,
              allCommitsInBase: "git_ancestry",
            },
          ],
        ]),
      }),
    );

    const byNum = new Map(snapshot.pieces.map((p) => [p.xwingNumber, p]));
    expect(byNum.get(2272)?.stage).toBe("landed");
    expect(byNum.get(2272)?.land?.source).toBe("git_ancestry");
    expect(byNum.get(2273)?.stage).toBe("briefed");
  });

  it("blocks unresolved explicit targets from leaking, guards stale in-place branch checks, and checks start-time freshness", () => {
    const env = makeEnv("7777aaaa8888bbbb", 2274, "isolated-piece", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2274/weavewing",
        branch: "weave/isolated-piece",
      },
    ]);
    const lead = makeThread("lead-iso", { branch: "main" });
    const impl = makeThread("impl-iso", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunCompletedAt: ago(40),
      developmentEnvironment: {
        xwingEnvironmentId: env.id,
        repositorySource: "/code/weavewing",
        checkoutPath: "/home/dev/.xwing/envs/2274/weavewing",
        number: 2274,
        name: "isolated-piece",
        selectedAt: DateTime.makeUnsafe(NOW - 60 * 60_000),
      },
    });
    // Reviewer started at ago(30) and finished at ago(10), while HEAD moved at ago(20) mid-run.
    const reviewer = makeThread("rev-iso", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "review",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(30),
      latestRunCompletedAt: ago(10),
      developmentEnvironment: impl.developmentEnvironment,
    });
    // Old in-place branch thread on project checkout now switched to a different branch.
    const oldBranchThread = makeThread("old-branch", {
      branch: "feat/old-branch",
      worktreePath: null,
    });

    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, impl, reviewer, oldBranchThread],
        commands: [
          // Explicit push in an uncatalogued repo MUST NOT mark env 2274 landed.
          {
            threadId: impl.id,
            input: "cd /tmp/other-uncatalogued-repo && git push origin main",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(5),
            completedAt: ago(4),
            updatedAt: ago(4),
          },
          // Gate started at ago(25) and finished at ago(8), straddling commit at ago(20).
          {
            threadId: impl.id,
            input: "xwing app test",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(25),
            completedAt: ago(8),
            updatedAt: ago(8),
          },
        ],
        xwingCatalog: [env],
        xwingDetails: new Map([
          [
            env.id,
            makeDetail(env, [
              {
                name: "weavewing",
                sourcePath: "/code/weavewing",
                path: "/home/dev/.xwing/envs/2274/weavewing",
                branch: "weave/isolated-piece",
                headRevision: "sha-b",
                ahead: 1,
                dirty: false,
              },
            ]),
          ],
        ]),
        gitChecks: new Map([
          [
            "/home/dev/.xwing/envs/2274/weavewing",
            {
              branch: "weave/isolated-piece",
              base: "origin/main",
              headRevision: "sha-b",
              headCommitAt: ago(20),
              ahead: 1,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            },
          ],
          [
            "/code/weavewing",
            {
              branch: "feat/new-branch",
              base: "origin/main",
              headRevision: "sha-new-checkout",
              headCommitAt: ago(2),
              ahead: 3,
              behind: 0,
              dirty: true,
              allCommitsInBase: null,
            },
          ],
        ]),
      }),
    );

    const xwingPiece = snapshot.pieces.find((p) => p.xwingNumber === 2274);
    expect(xwingPiece?.land).toBeUndefined();
    expect(xwingPiece?.gate?.fresh).toBe(false);
    expect(xwingPiece?.review?.fresh).toBe(false);
    expect(xwingPiece?.stage).not.toBe("ready_to_land");
    expect(xwingPiece?.stage).not.toBe("landed");

    const oldBranchPiece = snapshot.pieces.find((p) => p.branch === "feat/old-branch");
    expect(oldBranchPiece?.git?.branch).toBe("feat/old-branch");
    expect(oldBranchPiece?.git?.headRevision).toBeUndefined();
    expect(oldBranchPiece?.git?.dirty).toBe(false);
  });

  it("blocks conflicting reviewer singleton joins, unmerged native pushes, missing start times, and detects native fast-forwards", () => {
    const lead = makeThread("lead-edge", { branch: "main" });
    const nativeFeature = makeThread("feat-unmerged", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      projectId: PROJ_A,
      branch: "feat/unmerged",
      worktreePath: "/tmp/wt/unmerged",
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(45),
      latestRunCompletedAt: ago(40),
      createdAt: ago(50),
    });
    // Reviewer has SAME project & branch metadata as `feat/unmerged`, yet explicitly ran in another checkout — must NOT join!
    const otherRepoReviewer = makeThread("rev-other", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      projectId: PROJ_A,
      branch: "feat/unmerged",
      worktreePath: "/tmp/wt/xwing-other",
      delegateRole: "review",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(20),
      latestRunCompletedAt: ago(15),
    });
    // Solo native branch whose commit was made outside the thread (reflog moved) then fast-forwarded.
    const ffLead = makeThread("lead-ff", {
      projectId: PROJ_A,
      branch: "feat/native-ff",
      worktreePath: "/tmp/wt/native-ff",
      latestRunStatus: null,
      latestRunStartedAt: null,
      latestRunCompletedAt: null,
      createdAt: ago(40),
    });
    // Existing thread whose untouched branch was cut from a newer `main` commit — must stay `briefed`!
    const untouchedCut = makeThread("lead-untouched-cut", {
      projectId: PROJ_A,
      branch: "feat/untouched-cut",
      worktreePath: "/tmp/wt/untouched-cut",
      latestRunStatus: null,
      latestRunStartedAt: null,
      latestRunCompletedAt: null,
      createdAt: ago(40),
    });
    // Native branch with unresolved base (`base: null`, `ahead: 0`) pushing `main` — must NOT mark landed!
    const unknownBaseThread = makeThread("lead-unknown-base", {
      projectId: PROJ_A,
      branch: "feat/unknown-base",
      worktreePath: "/tmp/wt/unknown-base",
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(30),
      latestRunCompletedAt: ago(25),
    });

    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        xwingAvailable: false,
        threads: [lead, nativeFeature, otherRepoReviewer, ffLead, untouchedCut, unknownBaseThread],
        commands: [
          // Reviewer explicitly targeted another checkout while naming the local branch in diff args.
          {
            threadId: otherRepoReviewer.id,
            input: "git -C /tmp/wt/xwing-other diff origin/main...feat/unmerged",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(19),
            completedAt: ago(18),
            updatedAt: ago(18),
          },
          // Pushing `main` when native feature still has 2 commits ahead MUST NOT mark landed.
          {
            threadId: nativeFeature.id,
            input: "git push origin main",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(10),
            completedAt: ago(9),
            updatedAt: ago(9),
          },
          // Pushing `main` on an unmoved branch at base tip MUST NOT mark it landed.
          {
            threadId: untouchedCut.id,
            input: "git push origin main",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(10),
            completedAt: ago(9),
            updatedAt: ago(9),
          },
          // Pushing `main` when base comparison is unresolved MUST NOT mark landed.
          {
            threadId: unknownBaseThread.id,
            input: "git push origin main",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(10),
            completedAt: ago(9),
            updatedAt: ago(9),
          },
          // Gate with missing `startedAt` MUST NOT become fresh by falling back to `completedAt`.
          {
            threadId: nativeFeature.id,
            input: "vp test",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: null,
            completedAt: ago(5),
            updatedAt: ago(5),
          },
        ],
        gitChecks: new Map([
          [
            "/tmp/wt/unmerged",
            {
              branch: "feat/unmerged",
              base: "origin/main",
              headRevision: "sha-unmerged",
              headCommitAt: ago(30),
              ahead: 2,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            },
          ],
          [
            "/tmp/wt/native-ff",
            {
              branch: "feat/native-ff",
              base: "origin/main",
              headRevision: "sha-ff",
              headCommitAt: ago(15),
              ahead: 0,
              behind: 0,
              dirty: false,
              allCommitsInBase: "git_ancestry",
              branchMoved: true,
            },
          ],
          [
            "/tmp/wt/untouched-cut",
            {
              branch: "feat/untouched-cut",
              base: "origin/main",
              headRevision: "sha-newer-main",
              headCommitAt: ago(10),
              ahead: 0,
              behind: 0,
              dirty: false,
              allCommitsInBase: "git_ancestry",
              branchMoved: false,
            },
          ],
          [
            "/tmp/wt/unknown-base",
            {
              branch: "feat/unknown-base",
              base: null,
              headRevision: "sha-unknown",
              headCommitAt: ago(26),
              ahead: 0,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            },
          ],
        ]),
      }),
    );

    const unmerged = snapshot.pieces.find((p) => p.branch === "feat/unmerged");
    expect(unmerged?.review).toBeUndefined();
    expect(unmerged?.land).toBeUndefined();
    expect(unmerged?.gate?.fresh).toBe(false);
    expect(unmerged?.stage).not.toBe("ready_to_land");
    expect(unmerged?.stage).not.toBe("landed");

    const nativeFf = snapshot.pieces.find((p) => p.branch === "feat/native-ff");
    expect(nativeFf?.stage).toBe("landed");
    expect(nativeFf?.land?.source).toBe("git_ancestry");

    const untouched = snapshot.pieces.find((p) => p.branch === "feat/untouched-cut");
    expect(untouched?.stage).toBe("briefed");

    const unknownBase = snapshot.pieces.find((p) => p.branch === "feat/unknown-base");
    expect(unknownBase?.land).toBeUndefined();
    expect(unknownBase?.stage).not.toBe("landed");
  });

  it("blocks direct Xwing-bound reviewer from joining when its command explicitly targets another checkout", () => {
    const env = makeEnv("9999aaaa0000bbbb", 2275, "bound-review-conflict", [
      {
        name: "weavewing",
        sourcePath: "/code/weavewing",
        path: "/home/dev/.xwing/envs/2275/weavewing",
        branch: "weave/bound-piece",
      },
    ]);
    const binding = {
      xwingEnvironmentId: env.id,
      repositorySource: "/code/weavewing",
      checkoutPath: "/home/dev/.xwing/envs/2275/weavewing",
      number: 2275,
      name: "bound-review-conflict",
      selectedAt: DateTime.makeUnsafe(NOW - 60 * 60_000),
    };
    const lead = makeThread("lead-brc", { branch: "main" });
    const impl = makeThread("impl-brc", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "implementation",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(45),
      latestRunCompletedAt: ago(40),
      developmentEnvironment: binding,
    });
    const reviewer = makeThread("rev-brc", {
      parentThreadId: lead.id,
      rootThreadId: lead.id,
      delegateRole: "review",
      latestRunStatus: "completed",
      latestRunStartedAt: ago(20),
      latestRunCompletedAt: ago(15),
      developmentEnvironment: binding,
    });
    const snapshot = deriveEnvironmentWorkMap(
      baseInput({
        threads: [lead, impl, reviewer],
        commands: [
          {
            threadId: reviewer.id,
            input: "git -C /tmp/other-repo diff origin/main...HEAD",
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: false,
            startedAt: ago(19),
            completedAt: ago(18),
            updatedAt: ago(18),
          },
        ],
        xwingCatalog: [env],
        xwingDetails: new Map([
          [
            env.id,
            makeDetail(env, [
              {
                name: "weavewing",
                sourcePath: "/code/weavewing",
                path: "/home/dev/.xwing/envs/2275/weavewing",
                branch: "weave/bound-piece",
                headRevision: "sha-brc",
                ahead: 1,
                dirty: false,
              },
            ]),
          ],
        ]),
        xwingEvents: new Map([
          [
            env.id,
            [
              {
                id: "ev-gate-brc",
                at: ago(10),
                type: "app.command",
                repository: "weavewing",
                details: {
                  verb: "test",
                  head_revision: "sha-brc",
                  dirty: "false",
                  exit_code: "0",
                },
              },
            ],
          ],
        ]),
        gitChecks: new Map([
          [
            "/home/dev/.xwing/envs/2275/weavewing",
            {
              branch: "weave/bound-piece",
              base: "origin/main",
              headRevision: "sha-brc",
              headCommitAt: ago(35),
              ahead: 1,
              behind: 0,
              dirty: false,
              allCommitsInBase: null,
            },
          ],
        ]),
      }),
    );

    expect(snapshot.pieces).toHaveLength(1);
    expect(snapshot.pieces[0]?.review).toBeUndefined();
    expect(snapshot.pieces[0]?.stage).toBe("in_review");
  });
});
