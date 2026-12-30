import { EnvironmentId, ThreadId, type ThreadWorkspace } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  selectContextThread,
  summarizeThreadTools,
  talkedWithThreads,
  withDelegates,
  threadToolsAttention,
} from "./threadContextSidebar";
import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  scopedThreadRef,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "./panelThreadScope";
import { applyTileAction, syncTileLayout } from "./threadTileLayout";
import { useThreadContextSidebarStore } from "./threadContextSidebarStore";
import { provideSideAreaContext, useToolSidebarStore } from "./toolSidebarStore";

const owner = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("owner") };
const child = { environmentId: owner.environmentId, threadId: ThreadId.make("child") };
const surfaces = [{ id: "side-chat:child", kind: "side-chat", threadId: child.threadId }] as const;

describe("thread context sidebar selection", () => {
  it("follows the active thread through split, floating, maximized and Focus layouts", () => {
    const split = syncTileLayout(undefined, [], ["side-chat:child"], "side-chat:child", true);
    expect(selectContextThread(owner, split, surfaces)).toEqual(child);
    const mainGroup = split.root.kind === "split" ? split.root.first.id : "";
    const main = applyTileAction(split, { type: "focus", groupId: mainGroup });
    expect(selectContextThread(owner, main, surfaces)).toEqual(owner);
    const floating = applyTileAction(split, {
      type: "float-group",
      groupId: "panels-group",
      rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 },
    });
    expect(selectContextThread(owner, floating, surfaces)).toEqual(child);
    const maximized = applyTileAction(floating, { type: "maximize", groupId: "panels-group" });
    expect(selectContextThread(owner, maximized, surfaces)).toEqual(child);
    const paired = applyTileAction(
      applyTileAction(split, { type: "maximize", groupId: mainGroup }),
      { type: "show-beside", groupId: "panels-group" },
    );
    expect(selectContextThread(owner, paired, surfaces)).toEqual(child);
    const left = applyTileAction(paired, { type: "focus", groupId: mainGroup });
    expect(selectContextThread(owner, left, surfaces)).toEqual(owner);
  });

  it("has no thread without a route", () => {
    expect(selectContextThread(null, null, [])).toBeNull();
  });
});

describe("thread tool signals", () => {
  const workspace = (
    items: ThreadWorkspace["items"],
    artifacts: ThreadWorkspace["artifacts"] = [],
  ): ThreadWorkspace => ({
    threadId: owner.threadId,
    revision: 1,
    items,
    artifacts,
    questions: [],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: null,
  });
  const item = (
    state: ThreadWorkspace["items"][number]["state"],
    linkStates?: ThreadWorkspace["items"][number]["linkStates"],
  ): ThreadWorkspace["items"][number] => ({
    id: `item-${state}`,
    text: state,
    state,
    owner: "agent",
    createdAt: "2026-11-13T00:00:00.000Z",
    doneAt: null,
    details: "",
    parentId: null,
    links: [],
    ...(linkStates ? { linkStates } : {}),
  });

  it("counts only open personal to-dos", () => {
    const yours = { ...item("open"), id: "item-yours", owner: "you" as const };
    expect(
      summarizeThreadTools(workspace([item("open"), yours, { ...yours, id: "second" }])).listCount,
    ).toBe(2);
  });

  it("counts open items, unanswered latest questions and the first ticket state", () => {
    const question = (id: string) => ({
      id,
      prompt: id,
      options: [],
      recommendedOptionIds: [],
      multiSelect: false,
    });
    const signals = summarizeThreadTools(
      workspace(
        [
          item("open", [{ type: "ticket", target: "BW-1", state: "closed", label: "Done" }]),
          item("done"),
          item("dropped"),
        ],
        [
          {
            id: "a",
            title: "A",
            format: "markdown",
            versions: [
              {
                version: 1,
                title: "A",
                format: "markdown",
                content: "",
                createdAt: "2026-11-13T00:00:00.000Z",
                questions: [question("old")],
                answers: {},
              },
              {
                version: 2,
                title: "A",
                format: "markdown",
                content: "",
                createdAt: "2026-11-13T00:00:00.000Z",
                questions: [question("answered"), question("open")],
                answers: {
                  answered: {
                    chosenOptionIds: [],
                    notes: "",
                    submittedAt: "2026-11-13T00:00:00.000Z",
                  },
                },
              },
            ],
          },
        ],
      ),
    );
    expect(signals).toEqual({ listCount: 0, questionCount: 1, ticketState: "closed" });
    expect(summarizeThreadTools(null)).toEqual({
      listCount: 0,
      questionCount: 0,
      ticketState: null,
    });
  });
});

describe("thread tools attention", () => {
  const quiet = { listCount: 0, questionCount: 0, ticketState: null } as const;
  const empty = { unread: 0, severity: null } as const;

  it("shows nothing when nothing needs the user", () => {
    expect(threadToolsAttention(quiet, empty)).toBeNull();
    expect(threadToolsAttention({ ...quiet, ticketState: "open" }, empty)).toBeNull();
    expect(threadToolsAttention(quiet, { unread: 4, severity: "info" })).toBeNull();
  });

  it("raises unread warning and critical notifications at their severity", () => {
    expect(threadToolsAttention(quiet, { unread: 2, severity: "critical" })).toEqual({
      tone: "alert",
      summary: "2 unread notifications",
    });
    expect(
      threadToolsAttention(
        { ...quiet, questionCount: 1 },
        {
          unread: 1,
          severity: "warning",
        },
      ),
    ).toEqual({ tone: "question", summary: "1 unanswered question · 1 unread notification" });
  });

  it("takes its tone from the most urgent signal and lists every one", () => {
    expect(
      threadToolsAttention({ listCount: 3, questionCount: 2, ticketState: "needs_review" }, empty),
    ).toEqual({
      tone: "question",
      summary: "2 unanswered questions · Ticket needs review · 3 open todos",
    });
    expect(threadToolsAttention({ ...quiet, questionCount: 1, listCount: 1 }, empty)).toEqual({
      tone: "question",
      summary: "1 unanswered question · 1 open todo",
    });
    expect(threadToolsAttention({ ...quiet, ticketState: "needs_review" }, empty)?.tone).toBe(
      "review",
    );
    expect(threadToolsAttention({ ...quiet, listCount: 4 }, empty)?.tone).toBe("todo");
  });
});

describe("thread tool views", () => {
  it("lists threads this one talked with, not siblings", () => {
    const shell = (id: string, parent: string | null = null, forkOf?: string) => ({
      id,
      title: id,
      lineage: {
        parentThreadId: parent,
        relationshipToParent:
          forkOf && parent === forkOf ? ("fork" as const) : parent ? ("subagent" as const) : null,
      },
      forkedFrom: forkOf ? { type: "run", threadId: forkOf } : null,
    });
    const self = shell("self", "lead", "origin");
    const related = talkedWithThreads({
      threadId: "self",
      self,
      shells: [
        self,
        shell("lead"),
        shell("origin"),
        shell("worker", "self"),
        shell("sibling", "lead"),
        shell("copy", "self", "self"),
        {
          ...shell("side", "self", "self"),
          lineage: { ...shell("side", "self", "self").lineage, sideChat: true },
        },
        shell("asker"),
        shell("peer"),
        shell("stranger"),
      ],
      messagedBy: new Set(["asker"]),
      transfers: [{ sourceThreadId: "self", targetThreadId: "peer" }],
    });
    expect(related.map(({ entry, relation }) => [entry.id, relation])).toEqual([
      ["lead", "Delegated this thread"],
      ["origin", "Forked from"],
      ["worker", "Delegated to"],
      ["copy", "Fork"],
      ["side", "Side chat"],
      ["asker", "Messaged this thread"],
      ["peer", "Shared context"],
    ]);
  });

  it("adds finished delegates the shell list leaves out, once, and skips remote ones", () => {
    const rows = [
      {
        id: "worker",
        title: "Worker",
        branch: null,
        relation: "Delegated to" as const,
        role: "implementation" as const,
      },
    ];
    expect(
      withDelegates(rows, [
        { childThreadId: "worker", title: "Worker" },
        { childThreadId: "short", title: "Short wait", delegateRole: "review" },
        { childThreadId: "short", title: "Short wait follow-up" },
        { childThreadId: "legacy", title: "Older delegate" },
        { childThreadId: null, title: "Native" },
        { childThreadId: "remote", title: "Remote", remoteChild: {} },
      ]).map((row) => [row.id, row.title, row.relation, row.role]),
    ).toEqual([
      ["worker", "Worker", "Delegated to", "implementation"],
      ["short", "Short wait", "Delegated to", "review"],
      ["legacy", "Older delegate", "Delegated to", null],
    ]);
  });
});

describe("thread views store", () => {
  const reset = () => {
    usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
    useThreadContextSidebarStore.setState(useThreadContextSidebarStore.getInitialState());
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  };

  const lockedElsewhere = { locked: child };
  // One row per entry point that opened a rail view: [entry, view, target, side panel before,
  // side panel after, what the views store remembers]. The owner thread's route is open and the
  // side panel follows it.
  it.each([
    [
      "palette: open artifacts",
      "links",
      { section: "links:artifacts" },
      {},
      { view: "links", revealSection: "links:artifacts", locked: null },
      {},
    ],
    [
      "palette: open environments",
      "work-map",
      { thread: owner, section: "work-map:map" },
      {},
      { view: "work-map", workTab: "work-map:map", locked: null, revealSection: "work-map:map" },
      {},
    ],
    ["palette: open inbox", "inbox", {}, lockedElsewhere, { view: "inbox", locked: child }, {}],
    [
      "palette: open automations",
      "automations",
      { thread: owner },
      lockedElsewhere,
      { view: "automations", locked: child },
      {},
    ],
    [
      "title menu: checklist, the followed thread",
      "checklist",
      { thread: owner },
      lockedElsewhere,
      { view: "checklist", locked: null },
      {},
    ],
    [
      "title menu: checklist, another thread",
      "checklist",
      { thread: child },
      {},
      { view: "checklist", locked: child },
      {},
    ],
    [
      "title menu: automations, another thread",
      "automations",
      { thread: child },
      {},
      { view: "automations", locked: null },
      {},
    ],
    ["automation marker", "automations", {}, {}, { view: "automations" }, {}],
    [
      "review reminder, from another thread",
      "links",
      { thread: child, section: "links:artifacts", artifactId: "r1", arriving: true },
      {},
      {
        view: "links",
        revealSection: "links:artifacts",
        locked: null,
        arrival: child,
        revealDocument: { thread: child, id: "r1" },
      },
      {},
    ],
    [
      "review reminder, on its thread",
      "links",
      { thread: owner, section: "links:artifacts", artifactId: "r1", arriving: true },
      lockedElsewhere,
      {
        view: "links",
        revealSection: "links:artifacts",
        locked: null,
        arrival: null,
        revealDocument: { thread: owner, id: "r1" },
      },
      {},
    ],
    [
      "review panel, reviews button",
      "links",
      { thread: owner, section: "links:artifacts" },
      lockedElsewhere,
      { view: "links", revealSection: "links:artifacts", locked: null, revealDocument: null },
      {},
    ],
    [
      "checklist summary inside a locked panel",
      "checklist",
      { thread: child },
      lockedElsewhere,
      { view: "checklist", locked: child },
      {},
    ],
    [
      "waiting strip row",
      "checklist",
      { thread: owner },
      {},
      { view: "checklist", locked: null },
      {},
    ],
    [
      "links: open an Xwing environment in Work",
      "work-map",
      { thread: child, environmentId: "e", section: "work-map:map" },
      lockedElsewhere,
      { view: "work-map", workTab: "work-map:map", locked: child, revealSection: "work-map:map" },
      { environmentSelection: { thread: child, id: "e" } },
    ],
  ] as const)("opens %s in the side panel", (_entry, view, target, before, after, remembered) => {
    reset();
    // The side panel remembers what had focus when it opened.
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    using _context = {
      [Symbol.dispose]: provideSideAreaContext(() => ({ route: owner, selected: owner })),
    };
    useToolSidebarStore.setState(before);
    useThreadContextSidebarStore.getState().show(view, target);
    expect(useToolSidebarStore.getState()).toMatchObject({ open: true, ...after });
    expect(useThreadContextSidebarStore.getState()).toMatchObject(remembered);
    vi.unstubAllGlobals();
  });

  it.each([
    [
      "palette or composer chip, the thread on screen",
      { thread: owner },
      null,
      CURRENT_THREAD_SCOPE,
    ],
    ["title menu, another thread", { thread: child }, null, { kind: "thread", thread: child }],
    ["automation marker, one rule", {}, { environmentId: "e", taskId: "t" }, ALL_THREADS_SCOPE],
    ["no rule and no thread", {}, null, CURRENT_THREAD_SCOPE],
  ] as const)("opens Automations from the %s with its scope", (_entry, target, rule, scope) => {
    reset();
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    using _context = {
      [Symbol.dispose]: provideSideAreaContext(() => ({ route: owner, selected: owner })),
    };
    setPanelThreadScope("automations", ALL_THREADS_SCOPE);
    const store = useThreadContextSidebarStore.getState();
    store.selectAutomation(rule);
    store.show("automations", target);
    expect(usePanelThreadScopes.getState().automations).toEqual(scope);
    vi.unstubAllGlobals();
  });

  it("follows the attached thread after the palette opens Automations on it", () => {
    reset();
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    using _context = {
      [Symbol.dispose]: provideSideAreaContext(() => ({ route: owner, selected: owner })),
    };
    useThreadContextSidebarStore.getState().show("automations", { thread: owner });
    expect(scopedThreadRef(usePanelThreadScopes.getState().automations, child)).toEqual(child);
    vi.unstubAllGlobals();
  });

  it("opens a scoped panel from the rail on its attached thread, and keeps a moved view's scope", () => {
    reset();
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    const side = useToolSidebarStore.getState();
    setPanelThreadScope("questions", ALL_THREADS_SCOPE);
    side.dispatch({ type: "pressStripView", view: "questions" });
    expect(usePanelThreadScopes.getState().questions).toEqual(CURRENT_THREAD_SCOPE);
    side.dispatch({ type: "close" });
    setPanelThreadScope("questions", ALL_THREADS_SCOPE);
    side.dispatch({ type: "show", view: "questions", keepScope: true });
    expect(usePanelThreadScopes.getState().questions).toEqual(ALL_THREADS_SCOPE);
    vi.unstubAllGlobals();
  });

  it("expands a collapsed section an opener asks for and remembers collapsed ones", () => {
    reset();
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    const store = useThreadContextSidebarStore.getState();
    store.toggleSection("details:brief");
    store.toggleSection("details:inspect");
    expect(useThreadContextSidebarStore.getState().collapsedSections).toEqual([
      "details:brief",
      "details:inspect",
    ]);
    store.show("details", { section: "details:brief" });
    expect(useThreadContextSidebarStore.getState()).toMatchObject({
      collapsedSections: ["details:inspect"],
    });
    const panel = useToolSidebarStore.getState();
    panel.consumeRevealSection("details:inspect");
    expect(useToolSidebarStore.getState().revealSection).toBe("details:brief");
    panel.consumeRevealSection("details:brief");
    expect(useToolSidebarStore.getState().revealSection).toBeNull();
    vi.unstubAllGlobals();
  });

  it("opens a view on the item it names", () => {
    reset();
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    const store = useThreadContextSidebarStore.getState();
    store.show("links", { thread: child, section: "links:artifacts", artifactId: "plan" });
    expect(useToolSidebarStore.getState().revealDocument).toEqual({
      thread: child,
      id: "plan",
    });
    store.show("links", { artifactThread: child, section: "links:artifacts", artifactId: "plan" });
    expect(useToolSidebarStore.getState().revealDocument).toEqual({
      thread: child,
      id: "plan",
    });
    store.show("work-map", { thread: child, environmentId: "e", section: "work-map:map" });
    expect(useThreadContextSidebarStore.getState().environmentSelection).toEqual({
      thread: child,
      id: "e",
    });
    vi.unstubAllGlobals();
  });

  it("hands the rail's stored selection to the side panel once and keeps only view choices", () => {
    reset();
    const { migrate, partialize } = useThreadContextSidebarStore.persist.getOptions();
    const rail = {
      view: "timeline",
      lastTool: "inspect",
      hidden: ["inbox"],
      todoScope: "all",
    };
    expect(migrate?.(rail, 2)).toEqual({ todoScope: "all" });
    expect(useToolSidebarStore.getState()).toMatchObject({
      open: true,
      view: "work-map",
      workTab: "work-map:activity",
      threadView: "details",
    });
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    expect(migrate?.({ view: "links", lastTool: "links" }, 1)).toEqual({});
    expect(useToolSidebarStore.getState().open).toBe(false);
    expect(
      Object.keys(partialize!(useThreadContextSidebarStore.getState()) as object).toSorted(),
    ).toEqual(["collapsedSections", "todoFilter", "todoScope", "todoShowClosed"]);
  });
});
