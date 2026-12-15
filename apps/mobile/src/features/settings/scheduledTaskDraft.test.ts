import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
  ProviderDriverKind,
  ChannelId,
  ProviderInstanceId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  DEFAULT_REVIEW_TARGETS,
  MAX_EVENT_CONTEXT_PERCENT,
  MAX_EVENT_EVERY_TURNS,
  MAX_EVENT_FILTER_THREADS,
  MAX_REVIEW_RULES,
  type ScheduledTask,
  type ScheduledTaskEventSchedule,
  type ScheduledTaskGrant,
  type ScheduledTaskReviewAgent,
} from "@weave/contracts";
import {
  changeDraftAgent,
  changeDraftEventKind,
  changeDraftProject,
  changeNewReviewKind,
  createDraft,
  draftConfiguresRunThread,
  draftDestinationError,
  draftWithResolvedEventTrigger,
  draftWorkspace,
  editDraft,
  grantUpdateFromDraft,
  limitsDraftErrors,
  eventTriggerErrors,
  eventTriggerForNewEnvironment,
  eventTriggerForRunProject,
  eventTriggerNeedsMultipleProjects,
  newEventTriggerDraft,
  newReviewAgentFromDraft,
  reviewAgentUpdateFromDraft,
  reviewForNewEnvironment,
  reviewSettingsEdited,
  reviewSettingsErrors,
  toggleReviewThread,
  updateReviewSettings,
  type ReviewSettingsDraft,
  hasScheduledTaskDraftChanges,
  moveDraftToThread,
  scheduledTaskDefaultModel,
  DEFAULT_SCHEDULE,
  scheduleDraftForTask,
  scheduleFromDraft,
  toggleEventTriggerProject,
  toggleEventTriggerThread,
  updateEventTrigger,
  type EventTriggerDraft,
  type ScheduleDraft,
  type ScheduledTaskDraft,
} from "./scheduledTaskDraft";

describe("draftWorkspace", () => {
  it("runs a new-worktree draft in the project checkout unless the machine allows Weave worktrees", () => {
    expect(draftWorkspace({ workspace: "worktree" }, "weave")).toBe("worktree");
    expect(draftWorkspace({ workspace: "worktree" }, "xwing")).toBe("root");
    expect(draftWorkspace({ workspace: "worktree" }, "off")).toBe("root");
    expect(draftWorkspace({ workspace: "existing_worktree" }, "off")).toBe("existing_worktree");
    const saved = {
      workspace: "worktree",
      task: { workspaceStrategy: { type: "worktree", baseRef: "main" } },
    } as const;
    expect(draftWorkspace(saved, "off")).toBe("worktree");
    expect(draftWorkspace(saved, "xwing")).toBe("worktree");
  });
});

describe("scheduleDraftForTask", () => {
  it("opens legacy sub-minute schedules at the writable minimum", () => {
    const draft = scheduleDraftForTask({ schedule: { type: "interval", everyMs: 30_000 } });
    expect(draft.intervalMinutes).toBe("1");
    expect(scheduleFromDraft(draft)).toEqual({ type: "interval", everyMs: 60_000 });
  });

  it("round-trips dedupe settings and rejects invalid windows", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 3600,
    };
    const draft = scheduleDraftForTask({ schedule: { type: "webhook", signature: null, dedupe } });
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
    for (const coalesceWindowSeconds of ["9", "3601", "1.5", "abc"]) {
      expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds })).toBeNull();
    }
  });

  it("keeps a webhook signature on save without sending a secret", () => {
    const signature = {
      header: "x-hub-signature-256",
      encoding: "hex" as const,
      prefix: "sha256=",
    };
    const saved = scheduleFromDraft(
      scheduleDraftForTask({ schedule: { type: "webhook", signature } }),
    );
    expect(saved).toEqual({ type: "webhook", signature, dedupe: {} });
    expect(saved?.type === "webhook" && saved.signature && "secret" in saved.signature).toBe(false);
  });

  it("round-trips webhook filters and refuses an invalid one", () => {
    const filters = [
      { path: "headers.x-github-event", op: "equals", value: "pull_request" },
      { path: "body.label.name", op: "in", value: ["needs review", "agent:fix"] },
    ] as const;
    const draft = scheduleDraftForTask({ schedule: { type: "webhook", signature: null, filters } });
    // Untouched rows are left out, so the server keeps whatever is stored now.
    expect(scheduleFromDraft(draft)).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
    expect(scheduleFromDraft({ ...draft, filters: draft.filters.slice(1) })).toMatchObject({
      filters: filters.slice(1),
    });
    expect(
      scheduleFromDraft({ ...draft, filters: [{ id: "f1", path: "", op: "exists", value: "" }] }),
    ).toBeNull();
  });
});

describe("scheduleFromDraft", () => {
  it("rejects an empty day selection rather than silently scheduling every day", () => {
    expect(scheduleFromDraft({ ...DEFAULT_SCHEDULE, weekdays: [] })).toBeNull();
  });

  it.each([
    ["1.5", 90_000],
    ["2,5", 150_000],
    [" 2,5 ", 150_000],
    [String(60_001 / 60_000), 60_001],
  ])("preserves a valid %s minute interval when saving", (intervalMinutes, everyMs) => {
    expect(scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "interval", intervalMinutes })).toEqual({
      type: "interval",
      everyMs,
    });
  });

  it.each(["0,5", "2,5,0", "Infinity", "150119987580", ""])(
    "rejects invalid interval minutes: %s",
    (intervalMinutes) => {
      expect(
        scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "interval", intervalMinutes }),
      ).toBeNull();
    },
  );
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
  const resolve = scheduledTaskDefaultModel;
  it("prefers the project's configured model", () => {
    expect(resolve(config, { id: projectId, defaultModelSelection: projectSelection })).toEqual(
      projectSelection,
    );
    expect(
      resolve(
        {
          ...config,
          settings: {
            ...config.settings,
            projectSettingsOverrides: {
              [projectId]: { defaultModelSelection: projectSelection },
            },
          },
        },
        { id: projectId },
      ),
    ).toEqual(projectSelection);
  });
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
  it("does not choose an implicit model on a disabled provider", () => {
    expect(
      resolve(
        {
          ...config,
          settings: {
            ...config.settings,
            providerInstances: {
              [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
            },
          },
          providers: config.providers.map((provider) => ({ ...provider, enabled: false })),
        },
        null,
      ),
    ).toBeNull();
  });
});

it("rejects dedupe keys without valid request placeholders", () => {
  expect(
    scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "webhook", replayKey: "literal" }),
  ).toBeNull();
  expect(
    scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "webhook", coalesceKey: "{{body.bad" }),
  ).toBeNull();
});

describe("event trigger drafts", () => {
  const first = ProjectId.make("project-a");
  const second = ProjectId.make("project-b");
  const gone = ProjectId.make("project-gone");
  const thread = ThreadId.make("thread-a");
  const channel = ChannelId.make("8c1b8a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b");
  const withEvent = (
    schedule: ScheduledTaskEventSchedule,
    edit: (event: EventTriggerDraft) => EventTriggerDraft = (event) => event,
  ): ScheduleDraft => {
    const draft = scheduleDraftForTask({ schedule });
    if (!draft.event) throw new Error("Missing event draft");
    return { ...draft, event: edit(draft.event) };
  };

  it.each<ScheduledTaskEventSchedule>([
    { type: "event", event: "run_ended" },
    { type: "event", event: "thread_settled", projectId: gone },
    { type: "event", event: "thread_created", projectIds: [first] },
    { type: "event", event: "run_ended", projectId: first, projectIds: [first, gone] },
    { type: "event", event: "run_ended", threadIds: [], includeDescendants: false },
    { type: "event", event: "run_ended", threadIds: [thread], includeDescendants: true },
    { type: "event", event: "run_ended", cooldownSeconds: 60, coalesceSeconds: 0 },
    { type: "event", event: "run_ended", everyTurns: 5 },
    { type: "event", event: "channel_post", channelId: channel, cooldownSeconds: 300 },
    { type: "event", event: "channel_post", channelId: channel, wakeOnRepeats: true },
    { type: "event", event: "run_ended", contextPercent: 80, unlessToolUsed: "question_ask" },
  ])("saves an untouched trigger exactly as stored: %j", (schedule) => {
    expect(scheduleFromDraft(withEvent(schedule))).toEqual(schedule);
  });

  it("keeps unchanged project filters, including unavailable ones, when threads change", () => {
    const schedule: ScheduledTaskEventSchedule = {
      type: "event",
      event: "run_ended",
      projectIds: [gone],
    };
    expect(
      scheduleFromDraft(
        withEvent(schedule, (event) => ({
          ...toggleEventTriggerThread(event, thread),
          includeDescendants: true,
        })),
      ),
    ).toEqual({ ...schedule, threadIds: [thread], includeDescendants: true });
  });

  it("sends the first project for older servers and the full list for newer ones", () => {
    const schedule: ScheduledTaskEventSchedule = {
      type: "event",
      event: "run_ended",
      projectId: first,
    };
    expect(
      scheduleFromDraft(
        withEvent(schedule, (event) => toggleEventTriggerProject(event, second, true)),
      ),
    ).toEqual({ ...schedule, projectId: first, projectIds: [first, second] });
    expect(
      scheduleFromDraft(
        withEvent(schedule, (event) => toggleEventTriggerProject(event, second, false)),
      ),
    ).toEqual({ ...schedule, projectId: second });
    expect(
      scheduleFromDraft(
        withEvent(schedule, (event) => toggleEventTriggerProject(event, null, true)),
      ),
    ).toEqual({ type: "event", event: "run_ended" });
  });

  it("refuses an empty project selection and out-of-range timing", () => {
    const schedule: ScheduledTaskEventSchedule = { type: "event", event: "run_ended" };
    expect(
      scheduleFromDraft(
        withEvent(schedule, (event) => toggleEventTriggerProject(event, null, true)),
      ),
    ).toBeNull();
    for (const cooldownSeconds of ["-1", "1.5", "86401", "soon"])
      expect(
        scheduleFromDraft(withEvent(schedule, (event) => ({ ...event, cooldownSeconds }))),
      ).toBeNull();
    for (const coalesceSeconds of ["-1", "3601"])
      expect(
        scheduleFromDraft(withEvent(schedule, (event) => ({ ...event, coalesceSeconds }))),
      ).toBeNull();
    expect(
      scheduleFromDraft(
        withEvent({ ...schedule, cooldownSeconds: 30 }, (event) => ({
          ...event,
          cooldownSeconds: " ",
          coalesceSeconds: "3600",
        })),
      ),
    ).toEqual({ ...schedule, coalesceSeconds: 3600 });
  });

  it("runs a turn-end trigger every N turns and clears a stored count with 1", () => {
    const schedule: ScheduledTaskEventSchedule = { type: "event", event: "run_ended" };
    const setEvery = (stored: ScheduledTaskEventSchedule, everyTurns: string) =>
      scheduleFromDraft(withEvent(stored, (event) => ({ ...event, everyTurns })));
    expect(withEvent({ ...schedule, everyTurns: 5 }).event?.everyTurns).toBe("5");
    expect(setEvery(schedule, " 3 ")).toEqual({ ...schedule, everyTurns: 3 });
    expect(setEvery(schedule, String(MAX_EVENT_EVERY_TURNS))).toEqual({
      ...schedule,
      everyTurns: MAX_EVENT_EVERY_TURNS,
    });
    expect(setEvery({ ...schedule, everyTurns: 5 }, "")).toEqual({ ...schedule, everyTurns: 1 });
    expect(setEvery(schedule, "")).toEqual(schedule);
    for (const everyTurns of ["0", "1.5", String(MAX_EVENT_EVERY_TURNS + 1), "often"])
      expect(setEvery(schedule, everyTurns)).toBeNull();
  });

  it("runs a turn-end trigger at a context percent and clears a stored percent with 0", () => {
    const schedule: ScheduledTaskEventSchedule = { type: "event", event: "run_ended" };
    const setPercent = (stored: ScheduledTaskEventSchedule, contextPercent: string) =>
      scheduleFromDraft(withEvent(stored, (event) => ({ ...event, contextPercent })));
    expect(withEvent({ ...schedule, contextPercent: 80 }).event?.contextPercent).toBe("80");
    expect(setPercent(schedule, " 75 ")).toEqual({ ...schedule, contextPercent: 75 });
    expect(setPercent({ ...schedule, contextPercent: 80 }, "")).toEqual({
      ...schedule,
      contextPercent: 0,
    });
    expect(setPercent(schedule, "")).toEqual(schedule);
    for (const contextPercent of ["0", "12.5", String(MAX_EVENT_CONTEXT_PERCENT + 1), "half"]) {
      const event = withEvent(schedule, (draft) => ({ ...draft, contextPercent })).event;
      if (!event) throw new Error("Missing event draft");
      expect(eventTriggerErrors(event)).toEqual([
        `At context must be a whole percent from 1 to ${MAX_EVENT_CONTEXT_PERCENT}, or blank.`,
      ]);
    }
  });

  it("refuses a context percent combined with a turn count", () => {
    const event = withEvent({ type: "event", event: "run_ended" }, (draft) => ({
      ...draft,
      contextPercent: "80",
      everyTurns: "3",
    })).event;
    if (!event) throw new Error("Missing event draft");
    expect(eventTriggerErrors(event)).toEqual([
      "A context percent can't be combined with a turn count.",
    ]);
    expect(eventTriggerErrors({ ...event, everyTurns: "1" })).toEqual([]);
  });

  it("skips a turn-end trigger after a tool call and clears a stored tool with an empty name", () => {
    const schedule: ScheduledTaskEventSchedule = { type: "event", event: "run_ended" };
    const setTool = (stored: ScheduledTaskEventSchedule, unlessToolUsed: string) =>
      scheduleFromDraft(withEvent(stored, (event) => ({ ...event, unlessToolUsed })));
    expect(withEvent({ ...schedule, unlessToolUsed: "question_ask" }).event?.unlessToolUsed).toBe(
      "question_ask",
    );
    expect(setTool(schedule, " question_ask ")).toEqual({
      ...schedule,
      unlessToolUsed: "question_ask",
    });
    expect(setTool({ ...schedule, unlessToolUsed: "question_ask" }, "  ")).toEqual({
      ...schedule,
      unlessToolUsed: "",
    });
    expect(setTool(schedule, "")).toEqual(schedule);
  });

  it("ignores turn-end conditions on other events", () => {
    const created: ScheduledTaskEventSchedule = { type: "event", event: "thread_created" };
    expect(
      scheduleFromDraft(
        withEvent(created, (event) => ({
          ...event,
          contextPercent: "half",
          unlessToolUsed: "question_ask",
        })),
      ),
    ).toEqual(created);
  });

  it("ignores a turn count on other events", () => {
    const created: ScheduledTaskEventSchedule = { type: "event", event: "thread_created" };
    expect(
      scheduleFromDraft(withEvent(created, (event) => ({ ...event, everyTurns: "often" }))),
    ).toEqual(created);
  });

  it("stops adding watched threads at the limit", () => {
    let event = withEvent({ type: "event", event: "run_ended" }).event;
    if (!event) throw new Error("Missing event draft");
    for (let index = 0; index <= MAX_EVENT_FILTER_THREADS; index += 1)
      event = toggleEventTriggerThread(event, ThreadId.make(`thread-${index}`));
    expect(event.threadIds).toHaveLength(MAX_EVENT_FILTER_THREADS);
  });

  it("flags only a newly chosen multi-project selection", () => {
    const stored = withEvent({ type: "event", event: "run_ended", projectIds: [first, second] });
    if (!stored.event) throw new Error("Missing event draft");
    expect(eventTriggerNeedsMultipleProjects(stored.event)).toBe(false);
    const added = withEvent({ type: "event", event: "run_ended", projectId: first }, (event) =>
      toggleEventTriggerProject(event, second, true),
    );
    if (!added.event) throw new Error("Missing event draft");
    expect(eventTriggerNeedsMultipleProjects(added.event)).toBe(true);
  });

  it("counts event filter edits as unsaved changes", () => {
    const task = {
      id: ScheduledTaskId.make("task"),
      title: "Task",
      prompt: "Prompt",
      enabled: true,
      schedule: { type: "event", event: "run_ended", projectIds: [first, second] },
      projectId: first,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      runtimeMode: "full-access",
      interactionMode: "default",
    } as unknown as ScheduledTask;
    const initial = editDraft(task);
    const edit = (update: (event: EventTriggerDraft) => EventTriggerDraft) =>
      hasScheduledTaskDraftChanges(initial, updateEventTrigger(initial, update));
    expect(edit((event) => ({ ...event, projectIds: [second, first] }))).toBe(false);
    expect(edit((event) => toggleEventTriggerProject(event, second, true))).toBe(true);
    expect(edit((event) => toggleEventTriggerThread(event, thread))).toBe(true);
    expect(edit((event) => ({ ...event, includeDescendants: true }))).toBe(true);
    expect(edit((event) => ({ ...event, cooldownSeconds: "5" }))).toBe(true);
    expect(edit((event) => ({ ...event, coalesceSeconds: "5" }))).toBe(true);
    expect(edit((event) => ({ ...event, everyTurns: "3" }))).toBe(true);
    expect(edit((event) => ({ ...event, contextPercent: "80" }))).toBe(true);
    expect(edit((event) => ({ ...event, unlessToolUsed: "question_ask" }))).toBe(true);
  });
});

describe("new event triggers", () => {
  const run = ProjectId.make("project-run");
  const other = ProjectId.make("project-other");
  const thread = ThreadId.make("thread-a");
  const newEventDraft = (): ScheduledTaskDraft => {
    const draft = createDraft(run, null);
    return {
      ...draft,
      schedule: { ...draft.schedule, mode: "event", event: newEventTriggerDraft() },
    };
  };
  const save = (draft: ScheduledTaskDraft) =>
    scheduleFromDraft(draftWithResolvedEventTrigger(draft).schedule);
  const editTrigger = (
    draft: ScheduledTaskDraft,
    update: (event: EventTriggerDraft) => EventTriggerDraft,
  ) => updateEventTrigger(draft, update);

  it("watches the run project by default and refuses to save the trigger unresolved", () => {
    const draft = newEventDraft();
    expect(save(draft)).toEqual({ type: "event", event: "run_ended", projectId: run });
    expect(scheduleFromDraft(draft.schedule)).toBeNull();
    expect(save({ ...draft, projectId: null })).toBeNull();
  });

  it("follows the run project until trigger projects are chosen", () => {
    const moved = changeDraftProject(newEventDraft(), other);
    expect(save(moved)).toEqual({ type: "event", event: "run_ended", projectId: other });
    const chosen = editTrigger(newEventDraft(), (event) =>
      toggleEventTriggerProject(eventTriggerForRunProject(event, run), other, true),
    );
    expect(save(changeDraftProject(chosen, other))).toEqual({
      type: "event",
      event: "run_ended",
      projectId: run,
      projectIds: [run, other],
    });
    const everywhere = editTrigger(newEventDraft(), (event) =>
      toggleEventTriggerProject(eventTriggerForRunProject(event, run), null, true),
    );
    expect(save(changeDraftProject(everywhere, other))).toEqual({
      type: "event",
      event: "run_ended",
    });
  });

  it("keeps thread filters across thread kinds", () => {
    const filtered = editTrigger(newEventDraft(), (event) => ({
      ...toggleEventTriggerThread(event, thread),
      includeDescendants: true,
      cooldownSeconds: "30",
    }));
    expect(save(changeDraftEventKind(filtered, "thread_settled"))).toEqual({
      type: "event",
      event: "thread_settled",
      projectId: run,
      threadIds: [thread],
      includeDescendants: true,
      cooldownSeconds: 30,
    });
  });

  it("keeps a saved trigger's kind", () => {
    const task = {
      id: ScheduledTaskId.make("task"),
      title: "Task",
      prompt: "Prompt",
      enabled: true,
      schedule: { type: "event", event: "run_ended" },
      projectId: run,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      runtimeMode: "full-access",
      interactionMode: "default",
    } as unknown as ScheduledTask;
    const draft = editDraft(task);
    expect(changeDraftEventKind(draft, "thread_settled")).toBe(draft);
  });

  it("clears environment references and keeps kind and timing", () => {
    const threads = editTrigger(
      changeDraftEventKind(newEventDraft(), "thread_settled"),
      (trigger) => ({
        ...toggleEventTriggerThread(
          toggleEventTriggerProject(eventTriggerForRunProject(trigger, run), other, true),
          thread,
        ),
        coalesceSeconds: "10",
      }),
    ).schedule.event;
    if (!threads) throw new Error("Missing event draft");
    expect(eventTriggerForNewEnvironment(threads)).toMatchObject({
      saved: { event: "thread_settled" },
      coalesceSeconds: "10",
      followsRunProject: true,
      threadIds: [],
      includeDescendants: false,
    });
  });

  it("reopens a created trigger and saves it untouched exactly as created", () => {
    const created = save(
      editTrigger(changeDraftEventKind(newEventDraft(), "thread_settled"), (event) => ({
        ...toggleEventTriggerThread(
          toggleEventTriggerProject(eventTriggerForRunProject(event, run), other, true),
          thread,
        ),
        coalesceSeconds: "5",
      })),
    );
    if (created?.type !== "event") throw new Error("Expected an event schedule");
    expect(scheduleFromDraft(scheduleDraftForTask({ schedule: created }))).toEqual(created);
  });

  it("counts a kind change as an unsaved change", () => {
    const initial = newEventDraft();
    const changed = changeDraftEventKind(initial, "thread_created");
    expect(hasScheduledTaskDraftChanges(initial, changed)).toBe(true);
  });
});

describe("automation limits", () => {
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "helper" };
  const stored: ScheduledTaskGrant = {
    notify: false,
    subagents: { max: 2, models: [model] },
    budget: { maxCostUsd: 1.5, maxTokens: 50_000 },
    maxRunsPerHour: 6,
  };
  const taskWith = (grant: ScheduledTaskGrant | undefined, agent?: ScheduledTask["agent"]) =>
    ({
      id: ScheduledTaskId.make("task"),
      title: "Task",
      prompt: "Prompt",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
      projectId: ProjectId.make("project"),
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      ...(grant === undefined ? {} : { grant }),
      ...(agent === undefined ? {} : { agent }),
    }) as unknown as ScheduledTask;
  const edited = (task: ScheduledTask, limits: Partial<ScheduledTaskDraft["limits"]>) => {
    const draft = editDraft(task);
    return { ...draft, limits: { ...draft.limits, ...limits } };
  };

  it("opens stored limits as text and counts limit edits as unsaved changes", () => {
    const initial = editDraft(taskWith(stored));
    expect(initial.limits).toEqual({
      maxCostUsd: "1.5",
      maxTokens: "50000",
      maxSubagents: "2",
      maxRunsPerHour: "6",
    });
    expect(hasScheduledTaskDraftChanges(initial, edited(taskWith(stored), {}))).toBe(false);
    expect(
      hasScheduledTaskDraftChanges(initial, edited(taskWith(stored), { maxSubagents: "0" })),
    ).toBe(true);
  });

  it("omits the grant when no limit changed, even if the live grant moved on", () => {
    const draft = editDraft(taskWith(stored));
    expect(grantUpdateFromDraft(draft, { maxRunsPerHour: 30 })).toBeUndefined();
    expect(grantUpdateFromDraft(createDraft(null, null), undefined)).toBeUndefined();
  });

  it("applies an edited limit over the live grant and keeps every other field", () => {
    const live: ScheduledTaskGrant = { ...stored, maxRunsPerHour: 30 };
    expect(grantUpdateFromDraft(edited(taskWith(stored), { maxCostUsd: "$2" }), live)).toEqual({
      notify: false,
      subagents: { max: 2, models: [model] },
      budget: { maxCostUsd: 2, maxTokens: 50_000 },
      maxRunsPerHour: 30,
    });
  });

  it("allows zero subagents and keeps the saved subagent models", () => {
    expect(
      grantUpdateFromDraft(edited(taskWith(stored), { maxSubagents: "0" }), stored)?.subagents,
    ).toEqual({ max: 0, models: [model] });
    expect(
      grantUpdateFromDraft(edited(taskWith(undefined), { maxSubagents: "0" }), undefined),
    ).toEqual({ subagents: { max: 0, models: [] } });
  });

  it("clears one limit and removes a grant left empty", () => {
    expect(
      grantUpdateFromDraft(edited(taskWith(stored), { maxTokens: "" }), stored)?.budget,
    ).toEqual({ maxCostUsd: 1.5 });
    const onlyRuns = taskWith({ maxRunsPerHour: 6 });
    expect(grantUpdateFromDraft(edited(onlyRuns, { maxRunsPerHour: " " }), onlyRuns.grant)).toBe(
      null,
    );
    const notifyOnly = taskWith({ notify: false, maxRunsPerHour: 6 });
    expect(
      grantUpdateFromDraft(edited(notifyOnly, { maxRunsPerHour: "" }), notifyOnly.grant),
    ).toEqual({ notify: false });
  });

  it("sets limits on a new task", () => {
    const draft = createDraft(null, null);
    expect(
      grantUpdateFromDraft({ ...draft, limits: { ...draft.limits, maxRunsPerHour: "12" } }, null),
    ).toEqual({ maxRunsPerHour: 12 });
  });

  it("never writes the grant of a review automation", () => {
    const review = taskWith(stored, {
      type: "review",
      kind: "standards",
      rules: [{ id: "sample", title: "Sample rule", instructions: "Check the sample" }],
      targets: DEFAULT_REVIEW_TARGETS,
      delivery: "alerts",
    });
    expect(grantUpdateFromDraft(edited(review, { maxCostUsd: "3" }), stored)).toBeUndefined();
  });

  it("matches the contract bounds for each limit", () => {
    const errors = (limits: Partial<ScheduledTaskDraft["limits"]>) =>
      limitsDraftErrors({ ...createDraft(null, null).limits, ...limits }).map(
        (error) => error.field,
      );
    expect(errors({})).toEqual([]);
    expect(errors({ maxCostUsd: "$" })).toEqual(["maxCostUsd"]);
    expect(
      errors({ maxCostUsd: "0.01", maxTokens: "1", maxSubagents: "0", maxRunsPerHour: "1" }),
    ).toEqual([]);
    expect(
      errors({ maxCostUsd: "50", maxTokens: "9", maxSubagents: "10", maxRunsPerHour: "120" }),
    ).toEqual([]);
    expect(
      errors({ maxCostUsd: "0", maxTokens: "0", maxSubagents: "11", maxRunsPerHour: "121" }),
    ).toEqual(["maxCostUsd", "maxTokens", "maxSubagents", "maxRunsPerHour"]);
    expect(
      errors({ maxCostUsd: "50.01", maxTokens: "1.5", maxSubagents: "-1", maxRunsPerHour: "0" }),
    ).toEqual(["maxCostUsd", "maxTokens", "maxSubagents", "maxRunsPerHour"]);
  });
});

describe("review settings", () => {
  const saved: ScheduledTaskReviewAgent = {
    type: "review",
    kind: "standards",
    rules: [{ id: "rule-a", title: "Sample rule", instructions: "Check the sample" }],
    instructionFiles: ["~/sample-standards.md"],
    includeProjectAgents: true,
    targets: { ...DEFAULT_REVIEW_TARGETS, minAgeMs: 60_000, updatedWithinMs: 3_600_000 },
    delivery: "thread-or-alert",
  };
  const reviewTask = (agent: ScheduledTaskReviewAgent) =>
    ({
      id: ScheduledTaskId.make("task"),
      title: "Review",
      prompt: "Read-only review",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
      projectId: ProjectId.make("project"),
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      agent,
    }) as unknown as ScheduledTask;
  const edit = (update: (review: ReviewSettingsDraft) => ReviewSettingsDraft) =>
    updateReviewSettings(editDraft(reviewTask(saved)), update);

  it("opens only review automations with their saved settings", () => {
    expect(createDraft(null, null).review).toBeUndefined();
    expect(editDraft(reviewTask(saved)).review).toMatchObject({
      rules: saved.rules,
      instructionFiles: "~/sample-standards.md",
      includeProjectAgents: true,
      targetState: "active",
      threadIds: [],
      includeChildren: true,
      delivery: "thread-or-alert",
    });
  });

  it("omits the agent when nothing changed, even if the live review moved on", () => {
    const draft = editDraft(reviewTask(saved));
    expect(reviewSettingsEdited(draft)).toBe(false);
    expect(reviewAgentUpdateFromDraft(draft, { ...saved, delivery: "alerts" })).toBeUndefined();
  });

  it("applies edited fields over the live review and keeps the rest", () => {
    const live: ScheduledTaskReviewAgent = {
      ...saved,
      kind: "context-review",
      rules: [...saved.rules, { id: "rule-b", title: "Other rule", instructions: "Check more" }],
      instructionFiles: [],
      targets: { ...saved.targets, state: "all" },
    };
    const draft = edit((review) => ({ ...review, delivery: "alerts", includeChildren: false }));
    expect(reviewSettingsEdited(draft)).toBe(true);
    expect(reviewAgentUpdateFromDraft(draft, live)).toEqual({
      ...live,
      targets: { ...live.targets, includeChildren: false },
      delivery: "alerts",
    });
  });

  it("trims edited rules and target threads replace the saved list", () => {
    const thread = ThreadId.make("thread-a");
    const draft = edit((review) =>
      toggleReviewThread(
        {
          ...review,
          rules: [{ id: "rule-a", title: "  Renamed rule ", instructions: " Check again " }],
        },
        thread,
      ),
    );
    expect(reviewAgentUpdateFromDraft(draft, saved)).toMatchObject({
      rules: [{ id: "rule-a", title: "Renamed rule", instructions: "Check again" }],
      targets: { threadIds: [thread], minAgeMs: 60_000, updatedWithinMs: 3_600_000 },
    });
    expect(toggleReviewThread(draft.review!, thread).threadIds).toEqual([]);
  });

  it("clears instruction files and the project AGENTS option by dropping their keys", () => {
    const update = reviewAgentUpdateFromDraft(
      edit((review) => ({ ...review, instructionFiles: " \n ", includeProjectAgents: false })),
      saved,
    );
    expect(update).not.toHaveProperty("instructionFiles");
    expect(update).not.toHaveProperty("includeProjectAgents");
  });

  it("accepts absolute and ~/ instruction paths, one per line", () => {
    const draft = edit((review) => ({
      ...review,
      instructionFiles: "/srv/sample/AGENTS.md\n\n  ~/notes/standards.md  ",
    }));
    expect(reviewAgentUpdateFromDraft(draft, saved)?.instructionFiles).toEqual([
      "/srv/sample/AGENTS.md",
      "~/notes/standards.md",
    ]);
  });

  it("refuses relative paths, blank rules and out-of-bounds counts", () => {
    const errors = (patch: Partial<ReviewSettingsDraft>) => {
      const draft = edit((review) => ({ ...review, ...patch }));
      expect(reviewAgentUpdateFromDraft(draft, saved)).toBeNull();
      return reviewSettingsErrors(draft.review!).map((error) => error.message);
    };
    expect(errors({ instructionFiles: "docs/standards.md" })).toEqual([
      "Use an absolute or ~/ path for instruction file docs/standards.md.",
    ]);
    expect(errors({ instructionFiles: Array(33).fill("~/a.md").join("\n") })).toEqual([
      "Use at most 32 instruction files.",
    ]);
    expect(errors({ rules: [{ id: "rule-a", title: " ", instructions: "" }] })).toEqual([
      "Rule 1 needs a title.",
      "Rule 1 needs instructions.",
    ]);
    expect(errors({ rules: [] })).toEqual([`Add between 1 and ${MAX_REVIEW_RULES} rules.`]);
  });

  it("counts review edits as unsaved changes", () => {
    const initial = editDraft(reviewTask(saved));
    expect(hasScheduledTaskDraftChanges(initial, editDraft(reviewTask(saved)))).toBe(false);
    expect(
      hasScheduledTaskDraftChanges(
        initial,
        updateReviewSettings(initial, (review) => ({ ...review, targetState: "closed" })),
      ),
    ).toBe(true);
  });
});

describe("new review automations", () => {
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "model" };
  const bound = {
    ...createDraft(ProjectId.make("project"), model),
    threadId: ThreadId.make("bound"),
    threadMode: "continue" as const,
    workspace: "worktree" as const,
  };
  const review = changeDraftAgent(bound, "review", "rule-new");
  const filled = updateReviewSettings(review, (settings) => ({
    ...settings,
    rules: [{ id: "rule-new", title: " Sample rule ", instructions: " Check the sample " }],
  }));

  it("starts paused in the project checkout with no thread and the chosen model", () => {
    expect(review).toMatchObject({
      threadId: null,
      threadMode: "new_thread",
      workspace: "root",
      enabled: false,
      modelSelection: model,
      review: {
        saved: { kind: "standards" },
        rules: [{ id: "rule-new", title: "", instructions: "" }],
        targetState: "active",
        threadIds: [],
        includeChildren: true,
        delivery: "thread-or-alert",
      },
    });
    expect(hasScheduledTaskDraftChanges(bound, review)).toBe(true);
  });

  it("builds every review field and refuses the blank first rule", () => {
    expect(newReviewAgentFromDraft(review.review!)).toBeNull();
    expect(
      newReviewAgentFromDraft(
        updateReviewSettings(changeNewReviewKind(filled, "context-review"), (settings) => ({
          ...settings,
          instructionFiles: "~/sample-standards.md",
          includeProjectAgents: true,
          delivery: "alerts",
        })).review!,
      ),
    ).toEqual({
      type: "review",
      kind: "context-review",
      rules: [{ id: "rule-new", title: "Sample rule", instructions: "Check the sample" }],
      instructionFiles: ["~/sample-standards.md"],
      includeProjectAgents: true,
      targets: DEFAULT_REVIEW_TARGETS,
      delivery: "alerts",
    });
  });

  it("counts a kind change as an unsaved change and keeps a saved review's kind", () => {
    expect(
      hasScheduledTaskDraftChanges(filled, changeNewReviewKind(filled, "context-review")),
    ).toBe(true);
    const saved = editDraft({
      id: ScheduledTaskId.make("task"),
      title: "Review",
      prompt: "Read-only review",
      enabled: false,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
      projectId: ProjectId.make("project"),
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: model,
      runtimeMode: "full-access",
      interactionMode: "default",
      agent: newReviewAgentFromDraft(filled.review!)!,
    } as unknown as ScheduledTask);
    expect(changeNewReviewKind(saved, "context-review")).toBe(saved);
    expect(changeDraftAgent(saved, "turn", "rule-other")).toBe(saved);
  });

  it("returns to an ordinary draft without the review and keeps the rest", () => {
    const turn = changeDraftAgent(filled, "turn", "rule-other");
    expect(turn).not.toHaveProperty("review");
    expect(turn).toMatchObject({ enabled: false, workspace: "root", threadId: null });
    expect(changeDraftAgent(turn, "turn", "rule-other")).toBe(turn);
    expect(changeDraftAgent(filled, "review", "rule-other")).toBe(filled);
  });

  it("clears target threads for another environment and keeps the other settings", () => {
    const settings = {
      ...filled.review!,
      threadIds: [ThreadId.make("thread-a")],
      targetState: "closed" as const,
    };
    expect(reviewForNewEnvironment(settings)).toEqual({ ...settings, threadIds: [] });
  });
});

describe("triggering thread destination", () => {
  const triggering = (mode: ScheduleDraft["mode"]) => ({
    threadMode: "triggering_thread" as const,
    schedule: { ...DEFAULT_SCHEDULE, mode },
  });

  it("runs only an event trigger in the thread that triggered it", () => {
    expect(draftDestinationError(triggering("event"))).toBeNull();
    for (const mode of ["fixed_time", "once", "interval", "webhook"] as const)
      expect(draftDestinationError(triggering(mode))).toBe(
        "Only an event trigger can run in the thread that triggered it.",
      );
    expect(draftDestinationError({ ...triggering("interval"), threadMode: "new_thread" })).toBe(
      null,
    );
  });

  it("configures the run thread for every destination but the triggering thread", () => {
    expect(draftConfiguresRunThread({ threadMode: "triggering_thread" })).toBe(false);
    for (const threadMode of ["new_thread", "continue", "fresh_session"] as const)
      expect(draftConfiguresRunThread({ threadMode })).toBe(true);
  });

  it("continues the conversation when a triggering-thread task moves to a thread", () => {
    const draft = {
      ...createDraft(ProjectId.make("project"), null),
      threadMode: "triggering_thread" as const,
    };
    expect(
      moveDraftToThread(draft, { id: ThreadId.make("thread"), projectId: ProjectId.make("moved") }),
    ).toMatchObject({ threadMode: "continue", threadId: "thread", projectId: "moved" });
  });
});
