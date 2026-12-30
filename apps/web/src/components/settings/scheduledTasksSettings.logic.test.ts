import { newReviewDraft } from "./reviewAgentDraft.logic";
import {
  ChannelId,
  EnvironmentId,
  ProjectId,
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTask,
  ThreadId,
} from "@weave/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  scheduledTaskDefaultModel,
  defaultScheduledTaskProjectId,
  listsScheduledTask,
  matchesScheduledTaskScope,
  scheduleDraftErrors,
  scheduleFromDraft,
  scheduleLabel,
  taskToDraft,
  eventKindPatch,
  grantFromDraft,
  limitsDraftErrors,
  unbindDraftFromThread,
  moveDraftToThread,
} from "./scheduledTasksSettings.logic";

const laptopId = EnvironmentId.make("laptop");
const serverId = EnvironmentId.make("server");
const environments = [
  { environmentId: laptopId, label: "Laptop" },
  { environmentId: serverId, label: "Server" },
];

function member(id: string, environmentId: EnvironmentId): SidebarProjectGroupMember {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: "Weavewing",
    workspaceRoot: `/repos/${id}`,
    physicalProjectKey: `${environmentId}:/repos/${id}`,
    environmentLabel:
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
  };
}

const first = member("first", laptopId);
const second = member("second", laptopId);
const third = member("third", serverId);
const other = member("other", serverId);

function group(
  projectKey: string,
  members: readonly SidebarProjectGroupMember[],
): SidebarProjectSnapshot {
  const firstMember = members[0]!;
  return {
    ...firstMember,
    projectKey,
    displayName: projectKey,
    icon: {
      environmentId: firstMember.environmentId,
      workspaceRoot: firstMember.workspaceRoot,
      title: projectKey,
      faviconPath: firstMember.faviconPath ?? null,
      projectIcon: firstMember.projectIcon ?? null,
    },
    pinnedAt: firstMember.pinnedAt ?? null,
    memberProjects: members,
    memberProjectRefs: members.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
    groupedProjectCount: members.length,
    environmentPresence: "mixed",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

const sameIdElsewhere = member("first", serverId);
const groups = [group("weave", [first, second, third]), group("other", [other, sameIdElsewhere])];
const tasks = [first, second, third, other, sameIdElsewhere].map((project, index) => ({
  id: `task-${index}`,
  environmentId: project.environmentId,
  projectId: project.id,
}));

describe("scheduled task settings scope", () => {
  it.each<{ search: SettingsScopeSearch; expected: string[] }>([
    { search: {}, expected: ["task-0", "task-1", "task-2", "task-3", "task-4"] },
    { search: { machine: laptopId }, expected: ["task-0", "task-1"] },
    { search: { project: "weave" }, expected: ["task-0", "task-1", "task-2"] },
    { search: { project: "weave", machine: serverId }, expected: ["task-2"] },
    { search: { project: "weave", checkout: second.physicalProjectKey }, expected: ["task-1"] },
    { search: { project: "missing" }, expected: [] },
    { search: { machine: "removed" }, expected: [] },
    { search: { project: "weave", checkout: "removed" }, expected: [] },
    { search: { project: "other", machine: laptopId }, expected: [] },
  ])("lists only matching tasks for $search", ({ search, expected }) => {
    const scope = resolveSettingsScope(search, groups, environments);
    expect(
      tasks
        .filter((task) => matchesScheduledTaskScope(scope, task.environmentId, task.projectId))
        .map((task) => task.id),
    ).toEqual(expected);
  });

  it("defaults a new task to a pinned open project, and to an archived one only when scoped to it", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const project = (id: string, pinnedAt: string | null, archivedAt: string | null) => ({
      id: ProjectId.make(id),
      pinnedAt,
      archivedAt,
    });
    const all = resolveSettingsScope({}, groups, environments);
    const scoped = resolveSettingsScope({ project: "weave" }, groups, environments);
    expect(
      defaultScheduledTaskProjectId([project("a", null, null), project("b", at, null)], all),
    ).toBe("b");
    expect(defaultScheduledTaskProjectId([project("x", null, at)], all)).toBe("");
    expect(defaultScheduledTaskProjectId([project("x", null, at)], scoped)).toBe("x");
  });

  it("lists automations in scope and no agent's wakes", () => {
    const scope = resolveSettingsScope({}, groups, environments);
    const projectId = ProjectId.make("weave");
    expect(listsScheduledTask(scope, laptopId, { projectId })).toBe(true);
    expect(listsScheduledTask(scope, laptopId, { projectId, wake: true })).toBe(false);
  });

  it("keeps tasks with removed projects manageable at environment scope", () => {
    const removedProject = ProjectId.make("removed");
    expect(
      matchesScheduledTaskScope(
        resolveSettingsScope({}, groups, environments),
        laptopId,
        removedProject,
      ),
    ).toBe(true);
    expect(
      matchesScheduledTaskScope(
        resolveSettingsScope({ project: "weave" }, groups, environments),
        laptopId,
        removedProject,
      ),
    ).toBe(false);
  });
});

const legacyTask: ScheduledTask = {
  id: ScheduledTaskId.make("legacy-task"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: ProjectId.make("project"),
  threadId: null,
  workspaceStrategy: { type: "worktree", baseRef: "release" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("editing scheduled task branch settings", () => {
  it("keeps an omitted origin flag on the local base branch", () => {
    const draft = taskToDraft(legacyTask);
    expect(draft.baseRef).toBe("release");
    expect(draft.startFromOrigin).toBe(false);
  });
});

describe("choosing an event trigger kind", () => {
  it("starts a new channel trigger with a 60-second cooldown and drops it when switching away", () => {
    const draft = {
      ...taskToDraft(legacyTask),
      editingId: null,
      scheduleMode: "event" as const,
      eventCooldownSeconds: "",
    };
    const channel = { ...draft, ...eventKindPatch(draft, "channel_post") };
    expect(channel.eventCooldownSeconds).toBe("60");
    expect(scheduleFromDraft({ ...channel, eventChannelId: "channel:builds" })).toMatchObject({
      event: "channel_post",
      cooldownSeconds: 60,
    });
    expect(eventKindPatch(channel, "thread_created")).toEqual({
      eventKind: "thread_created",
      eventCooldownSeconds: "",
    });
  });

  it("round-trips a channel trigger's repeat wake and sends it switched off by default", () => {
    const schedule = {
      type: "event" as const,
      event: "channel_post" as const,
      channelId: ChannelId.make("00000000-0000-4000-8000-0000000000b1"),
      wakeOnRepeats: true,
    };
    const draft = taskToDraft({ ...legacyTask, schedule });
    expect(draft.eventWakeOnRepeats).toBe(true);
    expect(scheduleFromDraft(draft)).toMatchObject({ wakeOnRepeats: true });
    expect(scheduleFromDraft({ ...draft, eventWakeOnRepeats: false })).toMatchObject({
      wakeOnRepeats: false,
    });
    const { wakeOnRepeats: _wake, ...unset } = schedule;
    expect(taskToDraft({ ...legacyTask, schedule: unset }).eventWakeOnRepeats).toBe(false);
  });

  it("keeps a typed cooldown and a saved task's cooldown", () => {
    const draft = { ...taskToDraft(legacyTask), editingId: null, eventCooldownSeconds: "5" };
    expect(eventKindPatch(draft, "channel_post")).toEqual({ eventKind: "channel_post" });
    const saved = { ...taskToDraft(legacyTask), eventCooldownSeconds: "" };
    expect(eventKindPatch(saved, "channel_post")).toEqual({ eventKind: "channel_post" });
  });
});

describe("fixed-time scheduled tasks", () => {
  it("pads a stored single-digit hour so the time input shows it", () => {
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "fixed_time", timeOfDay: "9:05" },
    });
    expect(draft.timeOfDay).toBe("09:05");
  });

  it("keeps a fixed run time and rejects a cleared one", () => {
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "fixed_time", timeOfDay: "14:30" },
    });
    expect(scheduleFromDraft(draft)).toEqual({ type: "fixed_time", timeOfDay: "14:30" });
    // A native time input reports "" when it is cleared or only partly filled.
    expect(scheduleFromDraft({ ...draft, timeOfDay: "" })).toBeNull();
  });
});

describe("scheduled task destination", () => {
  it("unbinding leaves the shared checkout for a new worktree from the remote", () => {
    const rootBound = taskToDraft({
      ...legacyTask,
      threadId: ThreadId.make("thread:bound"),
      workspaceStrategy: { type: "root" },
    });
    const detached = unbindDraftFromThread(rootBound);
    expect(detached).toMatchObject({
      threadId: "",
      detachFromThread: true,
      workspaceMode: "worktree",
      startFromOrigin: true,
    });
    expect(
      moveDraftToThread(detached, {
        id: ThreadId.make("thread:replacement"),
        projectId: ProjectId.make("project:replacement"),
      }),
    ).toMatchObject({ threadId: "thread:replacement", detachFromThread: false });
  });
});

describe("one-time scheduled tasks", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips the run time through the local date-time input", () => {
    const runAt = "2026-11-03T17:00:42.000Z";
    const draft = taskToDraft({ ...legacyTask, schedule: { type: "once", runAt } });
    expect(draft.scheduleMode).toBe("once");
    expect(scheduleFromDraft(draft)).toEqual({ type: "once", runAt });
    const moved = scheduleFromDraft({ ...draft, runAt: "2026-11-04T09:30" });
    expect(moved).toEqual({ type: "once", runAt: new Date("2026-11-04T09:30").toISOString() });
    expect(scheduleFromDraft({ ...draft, runAt: "" })).toBeNull();
  });

  it("rejects a time skipped by daylight saving", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "once", runAt: "2027-03-14T18:00:00.000Z" },
    });
    expect(scheduleFromDraft({ ...draft, runAt: "2027-03-14T02:30" })).toBeNull();
  });

  it("keeps the saved offset when an edit stays in an hour that repeats", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    // 01:30 PST, the second 01:30 on 2026-11-01.
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "once", runAt: "2026-11-01T09:30:00.000Z" },
    });
    expect(scheduleFromDraft({ ...draft, runAt: "2026-11-01T01:35" })).toEqual({
      type: "once",
      runAt: "2026-11-01T09:35:00.000Z",
    });
  });
});

describe("event scheduled tasks", () => {
  it("round-trips thread filters and timing, and drops filters the event does not use", () => {
    const schedule = {
      type: "event",
      event: "run_ended",
      projectId: legacyTask.projectId,
      threadIds: [ThreadId.make("thread:a"), ThreadId.make("thread:b")],
      includeDescendants: true,
      cooldownSeconds: 600,
      coalesceSeconds: 30,
    } as const;
    const draft = taskToDraft({ ...legacyTask, schedule });
    expect(draft.scheduleMode).toBe("event");
    expect(scheduleFromDraft(draft)).toEqual({
      ...schedule,
      everyTurns: 1,
      contextPercent: 0,
      unlessToolUsed: "",
    });
    expect(
      scheduleFromDraft({
        ...draft,
        eventProjectIds: null,
        eventThreadIds: [],
        eventCoalesceSeconds: "",
      }),
    ).toEqual({
      type: "event",
      event: "run_ended",
      cooldownSeconds: 600,
      everyTurns: 1,
      contextPercent: 0,
      unlessToolUsed: "",
    });
    const projectIds = [ProjectId.make("project:other"), legacyTask.projectId];
    expect(scheduleFromDraft({ ...draft, eventProjectIds: [] })).toBeNull();
    const selected = { ...schedule, projectId: projectIds[0]!, projectIds };
    expect(scheduleFromDraft(taskToDraft({ ...legacyTask, schedule: selected }))).toEqual({
      ...selected,
      everyTurns: 1,
      contextPercent: 0,
      unlessToolUsed: "",
    });
    expect(scheduleFromDraft({ ...draft, eventCoalesceSeconds: "3601" })).toBeNull();
  });

  it("round-trips a turn count, sends 1 to clear it, and offers it only for turn ends", () => {
    const schedule = { type: "event", event: "run_ended", everyTurns: 5 } as const;
    const draft = taskToDraft({ ...legacyTask, schedule });
    expect(draft.eventEveryTurns).toBe("5");
    expect(scheduleFromDraft(draft)).toMatchObject({ everyTurns: 5 });
    expect(scheduleFromDraft({ ...draft, eventEveryTurns: "" })).toMatchObject({ everyTurns: 1 });
    expect(scheduleFromDraft({ ...draft, eventEveryTurns: "0" })).toBeNull();
    expect(scheduleFromDraft({ ...draft, eventEveryTurns: "1001" })).toBeNull();
    expect(scheduleDraftErrors({ ...draft, eventEveryTurns: "2.5" })).toEqual([
      expect.objectContaining({ title: "Invalid turn count" }),
    ]);
    const created = scheduleFromDraft({ ...draft, eventKind: "thread_created" });
    expect(created).not.toHaveProperty("everyTurns");
    expect(scheduleLabel(schedule)).toBe("Every 5 turns");
  });

  it("round-trips a context percent, sends 0 to clear it, and rejects it with a turn count", () => {
    const schedule = { type: "event", event: "run_ended", contextPercent: 80 } as const;
    const draft = taskToDraft({ ...legacyTask, schedule });
    expect(draft.eventContextPercent).toBe("80");
    expect(scheduleFromDraft(draft)).toMatchObject({ contextPercent: 80 });
    expect(scheduleFromDraft({ ...draft, eventContextPercent: "" })).toMatchObject({
      contextPercent: 0,
    });
    expect(scheduleFromDraft({ ...draft, eventContextPercent: "100" })).toBeNull();
    expect(scheduleDraftErrors({ ...draft, eventEveryTurns: "3" })).toEqual([
      expect.objectContaining({ title: "Choose one turn condition" }),
    ]);
    const created = scheduleFromDraft({ ...draft, eventKind: "thread_created" });
    expect(created).not.toHaveProperty("contextPercent");
    expect(scheduleLabel(schedule)).toBe("When context reaches 80%");
  });
  it("keeps the triggering thread for event triggers and rejects it for other triggers", () => {
    const schedule = { type: "event", event: "run_ended", contextPercent: 80 } as const;
    const draft = taskToDraft({ ...legacyTask, threadMode: "triggering_thread", schedule });
    expect(draft.threadMode).toBe("triggering_thread");
    expect(scheduleDraftErrors(draft)).toEqual([]);
    expect(scheduleDraftErrors({ ...draft, scheduleMode: "interval" })).toEqual([
      expect.objectContaining({ title: "Choose another destination" }),
    ]);
  });
});

describe("scheduled task limits", () => {
  it("round-trips a grant, keeps what the form doesn't edit, and clears it when blank", () => {
    const grant = {
      notify: false,
      subagents: {
        max: 2,
        models: [{ instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" }],
      },
      budget: { maxCostUsd: 0.5 },
      maxRunsPerHour: 4,
    };
    const draft = taskToDraft({ ...legacyTask, grant });
    expect(grantFromDraft(draft)).toEqual(grant);
    expect(grantFromDraft({ ...draft, maxCostUsd: "$1.25", maxTokens: "200000" })).toEqual({
      ...grant,
      budget: { maxCostUsd: 1.25, maxTokens: 200_000 },
    });
    const cleared = { ...draft, maxCostUsd: "", maxSubagents: "", maxRunsPerHour: "" };
    // Only `notify`, which the form doesn't show, is left.
    expect(grantFromDraft(cleared)).toEqual({ notify: false });
    expect(grantFromDraft({ ...cleared, savedGrant: null })).toBeNull();
    expect(
      limitsDraftErrors({ ...draft, maxCostUsd: "0", maxSubagents: "11", maxRunsPerHour: "0" }).map(
        (error) => error.title,
      ),
    ).toEqual(["Invalid cost limit", "Invalid subagent limit", "Invalid run limit"]);
    // A review starts no turns or subagents: only its cost and run rate are kept or checked.
    const review = { ...draft, review: newReviewDraft("rule"), maxTokens: "-1" };
    expect(grantFromDraft(review)).toEqual({
      notify: false,
      budget: { maxCostUsd: 0.5 },
      maxRunsPerHour: 4,
    });
    expect(limitsDraftErrors({ ...review, maxSubagents: "11" })).toEqual([]);
  });
});

describe("webhook scheduled tasks", () => {
  const signature = { header: "x-signature", encoding: "base64", prefix: "" } as const;
  const webhookTask: ScheduledTask = {
    ...legacyTask,
    schedule: { type: "webhook", signature },
    webhook: { path: "/api/hooks/legacy-task/token", hasSecret: true },
  };

  it("round-trips dedupe settings, clears them, and rejects invalid windows", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 10,
    };
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature: null, dedupe },
    });
    expect(scheduleFromDraft(draft)).toMatchObject({ dedupe });
    expect(
      scheduleFromDraft({
        ...draft,
        replayKey: " \n ",
        coalesceKey: " \t ",
        coalesceWindowSeconds: "",
      }),
    ).toMatchObject({ dedupe: {} });
    expect(
      scheduleFromDraft({
        ...draft,
        replayKey: `  ${dedupe.replayKey}  `,
        coalesceKey: `\t${dedupe.coalesceKey}\n`,
      }),
    ).toMatchObject({ dedupe });
    expect(
      scheduleFromDraft({ ...draft, replayKey: "", coalesceKey: "", coalesceWindowSeconds: "" }),
    ).toMatchObject({ dedupe: {} });
    expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds: "" })).toMatchObject({
      dedupe: { replayKey: dedupe.replayKey, coalesceKey: dedupe.coalesceKey },
    });
    for (const coalesceWindowSeconds of ["9", "3601", "1.5", "abc"]) {
      expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds })).toBeNull();
    }
  });

  it("keeps a stored secret when the secret field is left blank", () => {
    const draft = taskToDraft(webhookTask);
    expect(draft.scheduleMode).toBe("webhook");
    expect(draft.signatureSecret).toBe("");
    expect(scheduleFromDraft(draft)).toEqual({
      type: "webhook",
      signature,
      dedupe: {},
    });
    expect(scheduleFromDraft({ ...draft, signatureSecret: " new " })).toEqual({
      type: "webhook",
      signature: { ...signature, secret: "new" },
      dedupe: {},
    });
  });

  it("sends filters only when the form changed them", () => {
    const filters = [
      { path: "headers.x-github-event", op: "equals", value: "pull_request" },
      { path: "body.action", op: "in", value: ["opened", "reopened"] },
    ] as const;
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, filters },
    });
    expect(draft.filters.map((filter) => filter.op)).toEqual(["equals", "in"]);
    // A title-only save leaves the key out, so the server keeps whatever is stored now.
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, filters: draft.filters.slice(0, 1) })).toMatchObject({
      filters: filters.slice(0, 1),
    });
    // Removing every row is a change, so it clears the stored filters.
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [{ id: "f1", path: "body.action", op: "in", value: " , " }],
      }),
    ).toBeNull();
  });
});

describe("scheduled task model defaults", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const projectId = ProjectId.make("project");
  const environmentSelection = {
    instanceId,
    model: "environment-model",
    options: [{ id: "reasoning", value: "high" }],
  };
  const projectSelection = { instanceId, model: "project-model" };
  const config = {
    settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: environmentSelection },
    providers: [
      {
        instanceId,
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: [
          { slug: "first-model", name: "First", isCustom: false, capabilities: null },
          {
            slug: "catalog-default",
            name: "Default",
            isDefault: true,
            isCustom: false,
            capabilities: null,
          },
          { slug: "environment-model", name: "Environment", isCustom: false, capabilities: null },
          { slug: "project-model", name: "Project", isCustom: false, capabilities: null },
        ],
      },
    ],
  } as unknown as ServerConfig;
  const resolve = (
    value: ServerConfig,
    project: { id: typeof projectId; defaultModelSelection?: typeof projectSelection } | null,
  ) =>
    scheduledTaskDefaultModel(
      value.settings,
      project,
      deriveProviderInstanceEntries(value.providers),
    );
  it("uses the advertised default instead of catalog order when no default is configured", () => {
    expect(
      resolve({ ...config, settings: { ...config.settings, defaultModelSelection: null } }, null),
    ).toEqual({ instanceId, model: "catalog-default" });
  });
  it("falls back to the environment default when the project provider is unavailable", () => {
    expect(
      resolve(config, {
        id: projectId,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("unavailable"),
          model: "missing",
        },
      }),
    ).toEqual(environmentSelection);
  });
});

it("rejects dedupe templates without a request placeholder", () => {
  const draft = taskToDraft({ ...legacyTask, schedule: { type: "webhook", signature: null } });
  expect(scheduleFromDraft({ ...draft, replayKey: "literal" })).toBeNull();
  expect(scheduleFromDraft({ ...draft, coalesceKey: "{{body.bad" })).toBeNull();
});

it("appends the server zone only to fixed-time schedule labels", () => {
  expect(scheduleLabel({ type: "fixed_time", timeOfDay: "16:31" }, "Etc/UTC")).toBe(
    "Daily at 16:31 UTC",
  );
  expect(scheduleLabel({ type: "fixed_time", timeOfDay: "09:00" })).toBe("Daily at 09:00");
  for (const [minutes, label] of [
    [1, "Every 1 min"],
    [60, "Every hour"],
    [90, "Every 90 min"],
    [120, "Every 2 hours"],
  ] as const)
    expect(scheduleLabel({ type: "interval", everyMs: minutes * 60_000 }, "Etc/UTC")).toBe(label);
  expect(scheduleLabel({ type: "webhook", signature: null }, "Etc/UTC")).toBe("On webhook");
});
