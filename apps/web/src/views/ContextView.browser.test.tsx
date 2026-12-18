import {
  EnvironmentId,
  GroupId,
  GroupMembershipId,
  GroupTrackerLinkId,
  ProjectId,
  type ScopedThreadRef,
  ThreadId,
  type GroupProjection,
  type ThreadBrief,
  type ThreadWorkspace,
} from "@weave/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { act, render } from "../../test/render";
import { openPendingDecisions } from "../components/decisions/decisionReveal";
import { useBriefDrafts } from "../components/reviews/ThreadBriefEditor";
import type { ContextTab } from "../components/ToolSidebar.logic";
import { getTileGroups } from "../threadTileLayout";
import { selectThreadTileLayout, useRightPanelStore } from "../rightPanelStore";
import { DraftId } from "../composerDraftStore";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";
import { useToolSidebarStore } from "../toolSidebarStore";
import { ContextView } from "./ContextView";
import { ThreadViewBody } from "./ThreadViewBody";

const mounts = vi.hoisted(() => ({ thread: 0, usage: 0 }));
const state = vi.hoisted(() => ({
  projection: null as GroupProjection | null,
  workspace: null as ThreadWorkspace | null,
  groupsEnabled: true,
  workspaceGet: vi.fn(),
  toolsAvailable: true as boolean | undefined,
}));
const measured = vi.hoisted(() => ({ totalTokens: 4321 }));

vi.mock(import("../components/ThreadToolViews"), async () => {
  const { useEffect } = await import("react");
  return {
    ThreadSummary: (() => null) as never,
    ThreadDetailsSlot: (({ threadRef }: { threadRef: { threadId: string } }) => {
      useEffect(() => {
        mounts.thread += 1;
      }, []);
      return <p>Details of {threadRef.threadId}</p>;
    }) as never,
    ThreadInspect: (({ draftId }: { draftId?: string }) => {
      useEffect(() => {
        mounts.usage += 1;
      }, []);
      return <p>{draftId ? `Usage of ${draftId}` : "Usage body"}</p>;
    }) as never,
  };
});
// Overrides' own behavior has its tests; here it only says which thread it was given.
vi.mock(import("../components/decisions/DecisionsView"), () => ({
  DecisionsView: ({ threadRef }: { threadRef: { threadId: string } }) => (
    <p>Overrides of {threadRef.threadId}</p>
  ),
}));
// The Tools panel's own behavior has its tests; here it says which thread and measurement it got.
vi.mock(import("../components/chat/ComposerToolsControl"), () => ({
  useThreadToolsSource: ((ref: { threadId: string }) =>
    state.toolsAvailable === undefined
      ? undefined
      : state.toolsAvailable
        ? { thread: { id: ref.threadId } }
        : null) as never,
  ThreadToolsPanel: (({
    source,
    measured: reading,
  }: {
    source: { thread: { id: string } };
    measured: { totalTokens: number } | null;
  }) => (
    <p>
      Tools of {source.thread.id}, {reading ? `measured ${reading.totalTokens}` : "unmeasured"}
    </p>
  )) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null
      ? null
      : {
          projection: {
            thread: { activeProviderThreadId: "provider-thread" },
            providerThreads: [{ id: "provider-thread" }],
            providerTurns: [
              {
                providerThreadId: "provider-thread",
                ordinal: 1,
                status: "completed",
                contextBreakdown: measured,
              },
            ],
          },
        }) as never,
}));
vi.mock(import("../components/initiative/state"), () => ({
  useInitiativesEnabled: () => state.groupsEnabled,
  useGroupProjection: (() => ({ data: state.projection, error: null })) as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: state.workspace, error: null, refresh: () => {} })) as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../state/threadWorkspace"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    threadWorkspaceGet: state.workspaceGet as never,
    threadBriefUpdate: { permissionAtom: () => allowed } as never,
  };
});
vi.mock(import("../state/use-atom-command"), () => ({ useAtomCommand: (() => vi.fn()) as never }));

const environmentId = EnvironmentId.make("context-tabs");
const threadRef = { environmentId, threadId: ThreadId.make("context-tabs") };
const otherRef = { environmentId, threadId: ThreadId.make("context-tabs-other") };
const brief: ThreadBrief = {
  revision: 1,
  author: "user",
  text: "Saved brief.",
  updatedAt: "2026-12-01T00:00:00Z",
  sourceThreadId: threadRef.threadId,
  sourceRunId: null,
  sourceRunAt: null,
};

/** A tile holds its Context tab outside the view, as a tile surface does. */
function ContextTile() {
  const [tab, setTab] = useState<ContextTab>();
  return <ContextView threadRef={threadRef} host="tile" tab={tab} onTabChange={setTab} />;
}

function setup() {
  useBriefDrafts.setState(useBriefDrafts.getInitialState(), true);
  state.projection = { sequence: 1, groups: [], memberships: [] };
  mounts.thread = 0;
  mounts.usage = 0;
  state.workspace = {
    threadId: threadRef.threadId,
    revision: 1,
    items: [],
    artifacts: [],
    questions: [],
    summaryNotes: "",
    childPreamble: "",
    updatedAt: brief.updatedAt,
    brief,
  };
  state.toolsAvailable = true;
  state.groupsEnabled = true;
  state.workspaceGet.mockClear();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useThreadContextSidebarStore.setState(useThreadContextSidebarStore.getInitialState());
}

it("opens on Thread and mounts the other tabs only once they are shown", async () => {
  setup();
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await expect
    .element(screen.getByRole("tab", { name: "Thread" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Details of context-tabs")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Thread brief" }).query()).toBeNull();
  expect(mounts.usage).toBe(0);
});

it("releases the hidden details slot without losing an unsaved brief", async () => {
  setup();
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await userEvent.click(screen.getByRole("tab", { name: "Brief" }));
  const field = screen.getByRole("textbox", { name: "Thread brief" });
  await userEvent.fill(field, "Unsaved handoff notes.");
  const editor = field.element();
  await userEvent.click(screen.getByRole("tab", { name: "Usage" }));
  await expect.element(screen.getByText("Usage body")).toBeVisible();
  await vi.waitFor(() => expect(editor).not.toBeVisible());
  await userEvent.click(screen.getByRole("tab", { name: "Thread" }));
  await userEvent.click(screen.getByRole("tab", { name: "Usage" }));
  await userEvent.click(screen.getByRole("tab", { name: "Brief" }));
  await expect.element(field).toHaveValue("Unsaved handoff notes.");
  expect(field.element()).toBe(editor);
  expect(screen.getByText("Details of context-tabs").query()).toBeNull();
  await screen.getByRole("button", { name: "Discard edits" }).click();
  expect(mounts).toEqual({ thread: 2, usage: 1 });
  expect(useToolSidebarStore.getState().contextTab).toBe("details:brief");
});

it("holds the thread's instructions in a tab, where a link to its decisions lands", async () => {
  setup();
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await expect
    .element(screen.getByRole("tab", { name: "Overrides" }))
    .toHaveAttribute("aria-selected", "false");
  expect(screen.getByText("Overrides of context-tabs").query()).toBeNull();
  await act(() => openPendingDecisions(threadRef));
  await expect
    .element(screen.getByRole("tab", { name: "Overrides" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Overrides of context-tabs")).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "details" });
  await vi.waitFor(() => expect(useToolSidebarStore.getState().revealSection).toBeNull());
});

it("reveals a requested tab over the remembered one and releases the request", async () => {
  setup();
  await act(() =>
    useToolSidebarStore.getState().dispatch({ type: "selectContextTab", tab: "details:inspect" }),
  );
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await act(() =>
    useThreadContextSidebarStore.getState().show("details", { section: "details:brief" }),
  );
  await expect
    .element(screen.getByRole("tab", { name: "Brief" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("textbox", { name: "Thread brief" })).toBeVisible();
  await vi.waitFor(() => expect(useToolSidebarStore.getState().revealSection).toBeNull());
});

it("lands a Tools reveal on the thread's tools with the provider's latest measurement", async () => {
  setup();
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  expect(screen.getByText(/Tools of/).query()).toBeNull();
  await act(() =>
    useThreadContextSidebarStore.getState().show("details", { section: "details:tools" }),
  );
  await expect
    .element(screen.getByRole("tab", { name: "Tools" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Tools of context-tabs, measured 4321")).toBeVisible();
  await vi.waitFor(() => expect(useToolSidebarStore.getState().revealSection).toBeNull());

  await userEvent.click(screen.getByRole("tab", { name: "Thread" }));
  expect(screen.getByText(/Tools of/).query()).toBeNull();
  await screen.rerender(<ContextView threadRef={otherRef} host="panel" />);
  await userEvent.click(screen.getByRole("tab", { name: "Tools" }));
  await expect
    .element(screen.getByText("Tools of context-tabs-other, measured 4321"))
    .toBeVisible();
});

it("waits for thread data before reporting whether tools are available", async () => {
  setup();
  state.toolsAvailable = undefined;
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await userEvent.click(screen.getByRole("tab", { name: "Tools" }));
  await expect.element(screen.getByText("Loading tools…")).toBeVisible();
  expect(screen.getByText(/This thread has no tools/).query()).toBeNull();
  expect(screen.getByText(/Tools of/).query()).toBeNull();
});

it("says so when the thread has no tools to change", async () => {
  setup();
  state.toolsAvailable = false;
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await userEvent.click(screen.getByRole("tab", { name: "Tools" }));
  await expect.element(screen.getByText(/This thread has no tools to change here/)).toBeVisible();
  expect(screen.getByText(/Tools of/).query()).toBeNull();
});

it("keeps a tile's tab its own and leaves panel reveals to the panel", async () => {
  setup();
  await using screen = await render(<ContextTile />);
  await userEvent.click(screen.getByRole("tab", { name: "Usage" }));
  expect(useToolSidebarStore.getState().contextTab).toBe("details:thread");
  await act(() =>
    useThreadContextSidebarStore.getState().show("details", { section: "details:brief" }),
  );
  await expect
    .element(screen.getByRole("tab", { name: "Usage" }))
    .toHaveAttribute("aria-selected", "true");
  expect(useToolSidebarStore.getState().revealSection).toBe("details:brief");
});

it("mounts only the shown tab after the thread changes", async () => {
  setup();
  await using screen = await render(<ContextView threadRef={threadRef} host="panel" />);
  await userEvent.click(screen.getByRole("tab", { name: "Usage" }));
  await userEvent.click(screen.getByRole("tab", { name: "Thread" }));
  expect(mounts.usage).toBe(1);
  await screen.rerender(<ContextView threadRef={otherRef} host="panel" />);
  await expect.element(screen.getByText("Details of context-tabs-other")).toBeVisible();
  expect(screen.getByText("Usage body").query()).toBeNull();
});

it("shows a draft's usage without tabs and releases a usage reveal", async () => {
  setup();
  const draftId = DraftId.make("context-draft");
  await act(() =>
    useThreadContextSidebarStore.getState().show("details", { section: "details:inspect" }),
  );
  await using screen = await render(
    <ThreadViewBody
      view="details"
      title="Context"
      host="panel"
      target={{ threadRef: null, draft: { threadRef, draftId } }}
    />,
  );
  await expect.element(screen.getByText("Usage of context-draft")).toBeVisible();
  expect(screen.getByRole("tablist").query()).toBeNull();
  await vi.waitFor(() => expect(useToolSidebarStore.getState().revealSection).toBeNull());
});

it.each([280, 420])("sizes Context tabs to their labels at %i px", async (width) => {
  setup();
  await using screen = await render(
    <div style={{ width }}>
      <ContextView threadRef={threadRef} host="panel" />
    </div>,
  );
  const list = screen.getByRole("tablist", { name: "Context tabs" }).element();
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
  for (const tab of tabs) {
    const content = document.createRange();
    content.selectNodeContents(tab);
    expect(tab.getBoundingClientRect().width).toBeLessThan(
      content.getBoundingClientRect().width + 24,
    );
  }
  expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(
    list.parentElement!.getBoundingClientRect().right,
  );
});

it.each([280, 300, 420])(
  "keeps labels and icons within their Context tabs at %i px",
  async (width) => {
    setup();
    await using screen = await render(
      <div style={{ width }}>
        <ContextView threadRef={threadRef} host="panel" />
      </div>,
    );
    const first = screen.getByRole("tab", { name: "Thread" }).element().getBoundingClientRect();
    for (const name of ["Thread", "Brief", "Overrides", "Usage", "Tools"]) {
      const tab = screen.getByRole("tab", { name }).element();
      const bounds = tab.getBoundingClientRect();
      if (width === 300) expect(bounds.top).toBe(first.top);
      const content = document.createRange();
      content.selectNodeContents(tab);
      const label = content.getBoundingClientRect();
      expect(label.left).toBeGreaterThanOrEqual(bounds.left - 0.5);
      expect(label.right).toBeLessThanOrEqual(bounds.right + 0.5);
    }
  },
);

it("opens scoped sources without questions and clears them when the environment changes", async () => {
  setup();
  const groupId = GroupId.make("00000000-0000-4000-8000-000000000001");
  const foreignId = GroupId.make("00000000-0000-4000-8000-000000000002");
  const foreignRef = { ...threadRef, environmentId: EnvironmentId.make("other-context") };
  const at = brief.updatedAt;
  const linkedGoal = {
    id: groupId,
    kind: "goal",
    parentId: null,
    name: "Ship the panel",
    order: 0,
    homeProject: { environmentId, projectId: ProjectId.make("test-project") },
    notes: "",
    notesEditedAt: null,
    status: "active",
    statusChangedAt: null,
    leadThread: threadRef,
    briefRef: null,
    trackerLinks: [
      {
        id: GroupTrackerLinkId.make("00000000-0000-4000-8000-000000000004"),
        tracker: "bitwing",
        target: "ticket",
        key: "DEMO-12",
        title: "Verify export",
        createdAt: at,
        updatedAt: at,
      },
    ],
    createdAt: at,
    updatedAt: at,
  } satisfies GroupProjection["groups"][number];
  const membership = {
    id: GroupMembershipId.make("00000000-0000-4000-8000-000000000003"),
    groupId,
    thread: threadRef,
    relation: "member",
    order: 0,
    addedBy: { kind: "user" },
    createdAt: at,
    updatedAt: at,
  } satisfies GroupProjection["memberships"][number];
  state.projection = {
    sequence: 1,
    groups: [
      linkedGoal,
      { ...linkedGoal, id: foreignId, name: "Wrong environment", leadThread: foreignRef },
    ],
    memberships: [membership, { ...membership, groupId: foreignId, thread: foreignRef }],
  };
  const artifactVersion = {
    version: 1,
    title: "Design notes",
    format: "markdown",
    content: "",
    questions: [],
    answers: {},
    createdAt: at,
  } as const;
  state.workspace = {
    ...state.workspace!,
    artifacts: [
      {
        id: "design",
        title: artifactVersion.title,
        format: "markdown",
        versions: [artifactVersion, { ...artifactVersion, version: 2 }],
      },
    ],
  };
  await using screen = await render(
    <ContextView threadRef={threadRef} host="tile" tab="details:brief" />,
  );
  expect(screen.getByText(linkedGoal.name).query()).toBeNull();
  await userEvent.click(screen.getByText("Sources", { exact: true }));
  await expect.element(screen.getByText(linkedGoal.name)).toBeVisible();
  expect(screen.getByText("Wrong environment").query()).toBeNull();
  await expect.element(screen.getByText(/Lead thread/)).toBeVisible();
  expect(state.workspaceGet).toHaveBeenCalled();
  for (const [target] of state.workspaceGet.mock.calls) {
    expect(target).toEqual({
      environmentId,
      input: { threadId: threadRef.threadId, includeBriefSource: true, briefOnly: true },
    });
  }
  await expect.element(screen.getByText("v1, v2")).toBeVisible();
  await expect.element(screen.getByText("DEMO-12 · Verify export")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: artifactVersion.title }));
  expect(useThreadContextSidebarStore.getState().artifactSelection).toEqual({
    id: "design",
    thread: threadRef,
  });

  state.workspace = null;
  state.projection = null;
  await screen.rerender(<ContextView threadRef={foreignRef} host="tile" tab="details:brief" />);
  expect(screen.getByText(linkedGoal.name).query()).toBeNull();
  await userEvent.click(screen.getByText("Sources", { exact: true }));
  await expect.element(screen.getByText("Saved sources unavailable.")).toBeVisible();
  expect(screen.getByText("No sources linked to this thread.").query()).toBeNull();
});

function NavigatingContextPanel({ target = threadRef }: { target?: ScopedThreadRef }) {
  const view = useToolSidebarStore((state) => state.view);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          useThreadContextSidebarStore.getState().show("details", { section: "details:brief" })
        }
      >
        Open Context
      </button>
      {view === "details" ? (
        <ContextView threadRef={target} host="panel" />
      ) : (
        <p>Open tool: {view}</p>
      )}
    </>
  );
}

it("keeps the draft and its base revision after a source opens another side tool", async () => {
  setup();
  state.workspace = {
    ...state.workspace!,
    artifacts: [{ id: "plan", title: "Saved plan", format: "markdown", versions: [] }],
  };
  await using screen = await render(<NavigatingContextPanel />);
  await screen.getByRole("button", { name: "Open Context" }).click();
  const field = screen.getByRole("textbox", { name: "Thread brief", exact: true });
  await field.fill("Draft handoff");
  await screen.getByText("Sources", { exact: true }).click();
  await screen.getByRole("button", { name: "Saved plan" }).click();
  await expect.element(screen.getByText("Open tool: links")).toBeVisible();
  expect(field.query()).toBeNull();

  for (const target of [
    otherRef,
    { ...threadRef, environmentId: EnvironmentId.make("remote-context") },
  ]) {
    state.workspace = { ...state.workspace, threadId: target.threadId };
    await screen.rerender(<NavigatingContextPanel target={target} />);
    await screen.getByRole("button", { name: "Open Context" }).click();
    await expect.element(field).toHaveValue(brief.text);
  }

  state.workspace = {
    ...state.workspace,
    threadId: threadRef.threadId,
    brief: { ...brief, revision: 2, text: "New saved handoff" },
  };
  await screen.getByRole("button", { name: "Open Context" }).click();
  await screen.rerender(<NavigatingContextPanel />);
  await expect.element(field).toHaveValue("Draft handoff");
  await expect
    .element(screen.getByRole("textbox", { name: "Latest saved brief" }))
    .toHaveValue("New saved handoff");
  await expect.element(screen.getByRole("button", { name: "Save brief" })).toBeDisabled();
  await screen.getByRole("button", { name: "Discard edits" }).click();
  await expect.element(field).toHaveValue("New saved handoff");
});

it("shows an empty Sources list when initiatives are disabled", async () => {
  setup();
  state.groupsEnabled = false;
  await using screen = await render(
    <ContextView threadRef={threadRef} host="tile" tab="details:brief" />,
  );
  await screen.getByText("Sources", { exact: true }).click();
  await expect.element(screen.getByText("No sources linked to this thread.")).toBeVisible();
  expect(screen.getByText("Linked goals unavailable.").query()).toBeNull();
});

it("opens Waiting beside the thread when the chat cannot reveal a saved question", async () => {
  setup();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.workspace = {
    ...state.workspace!,
    questions: [
      {
        id: "Q1",
        prompt: "Proceed with export?",
        options: [],
        recommendedOptionIds: [],
        multiSelect: false,
        state: "open",
        createdAt: brief.updatedAt,
        closedAt: null,
        answer: null,
        answeredBy: null,
        replacedBy: null,
      },
    ],
  };
  await using screen = await render(
    <ContextView threadRef={threadRef} host="tile" tab="details:brief" />,
  );
  await screen.getByText("Sources", { exact: true }).click();
  await screen.getByRole("button", { name: "Q1 · Proceed with export?" }).click();
  const layout = selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef);
  expect(getTileGroups(layout)[1]?.activeTabId).toBe("questions");
});
