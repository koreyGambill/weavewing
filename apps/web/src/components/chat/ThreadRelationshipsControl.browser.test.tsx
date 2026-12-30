import "~/index.css";
import * as DateTime from "effect/DateTime";
import { EnvironmentId, NodeId, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  threadTitles: {} as Record<string, string>,
  archivedThreads: [] as unknown[],
  archivedReadEnvironmentIds: [] as unknown[],
  canReadOrchestration: true,
  titleReads: 0,
  environment: null as unknown,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => {
    if (atom !== null) state.titleReads += 1;
    return atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : { data: state.threadTitles, isSuccess: true, isPending: false };
  }) as never,
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => null) as never,
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => state.environment) as never,
  useEnvironmentProviders: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: ((environmentIds: unknown[]) => {
    state.archivedReadEnvironmentIds = environmentIds;
    return {
      snapshots: environmentIds.includes("environment")
        ? [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }]
        : [],
    };
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_environmentId: unknown, scope: unknown) =>
    scope === "orchestration:read" ? state.canReadOrchestration : false) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import {
  hostRightPanel,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ScrollArea } from "../ui/scroll-area";
import { ToastProvider } from "../ui/toast";
import { RelatedThreadWorkspaceContext } from "../../lib/sideChatPane";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState({ byThreadKey: {} });
  useToolSidebarStore.setState({ open: false, maximized: false });
  state.environment = null;
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.threadTitles = { source: "Source" };
  state.archivedThreads = [];
  state.archivedReadEnvironmentIds = [];
  state.canReadOrchestration = true;
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("reports a rejected %s command and clears the busy state", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
  );

  if (action === "merge") {
    await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
  } else {
    await screen.getByRole("button", { name: "More thread actions" }).click();
    await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
  }

  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: action === "merge" ? "Merge back to source conversation" : "More thread actions",
      }),
    )
    .toBeEnabled();
});

it.each([
  ["merge", "Could not merge back"],
  ["disconnect", "Could not disconnect agent session"],
])("clears the previous %s error after a successful retry", async (action, title) => {
  setup();
  await using screen = await render(
    <ToastProvider timeout={0}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </ToastProvider>,
    { router: "/environment/fork" },
  );

  const runAction = async () => {
    if (action === "merge") {
      await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
    } else {
      await screen.getByRole("button", { name: "More thread actions" }).click();
      await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
    }
  };

  await runAction();
  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");

  state.commandSucceeds = true;
  await runAction();

  await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
  if (action === "merge") {
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(environmentId, threadId),
      ),
    ).toMatchObject({
      kind: "related-thread",
      threadRef: scopeThreadRef(environmentId, ThreadId.make("source")),
    });
  }
  if (action === "disconnect") {
    await expect.element(screen.getByRole("button", { name: "More thread actions" })).toBeEnabled();
  }
});

it("opens an idle child in a workspace tab when its shell has not been loaded", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  await child.click();
  const panel = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    scopeThreadRef(environmentId, projection.thread.id),
  );
  expect(panel.surfaces).toContainEqual(
    expect.objectContaining({
      id: panel.activeSurfaceId,
      kind: "related-thread",
      relation: "subagent",
      threadRef: scopeThreadRef(environmentId, childId),
    }),
  );
});

it("shows a lineage thread's full title in its tooltip", async () => {
  setup();
  const longTitle = "Compare the lineage tooltip against a title that the row truncates";
  const sourceThread = {
    ...(state.projection as { thread: Record<string, unknown> }).thread,
    id: "source",
    title: longTitle,
    lineage: { parentThreadId: null, relationshipToParent: null },
  };
  state.relatedShells = [sourceThread];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("shows a side chat's full title in its tooltip", async () => {
  setup();
  const longTitle = "Side chat question with a title that the side chat row truncates";
  state.relatedShells = [
    {
      id: "side",
      title: longTitle,
      lineage: {
        parentThreadId: threadId,
        relationshipToParent: "fork",
        rootThreadId: threadId,
        sideChat: true,
      },
    },
  ];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("opens a nested drill in the viewing thread's side-chat tab", async () => {
  setup();
  const sideId = ThreadId.make("side");
  const drillId = ThreadId.make("drill");
  state.relatedShells = [
    { id: sideId, title: "Side", lineage: { sideChat: true, parentThreadId: threadId } },
    { id: drillId, title: "Nested drill", lineage: { sideChat: true, parentThreadId: sideId } },
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );
  const viewingRef = scopeThreadRef(environmentId, threadId);
  try {
    await screen.getByRole("button", { name: /Nested drill/ }).click();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, viewingRef)
        .activeSurfaceId,
    ).toBe(`side-chat:${drillId}`);
  } finally {
    useRightPanelStore.getState().closeSurface(viewingRef, `side-chat:${drillId}`);
  }
});

it("opens Activity rows in the workspace thread's tiles, uncovering them, once per thread", async () => {
  setup();
  await using viewport = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  viewport.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  const sideId = ThreadId.make("side");
  const drillId = ThreadId.make("drill");
  const remoteRef = scopeThreadRef(EnvironmentId.make("remote-env"), ThreadId.make("remote"));
  state.environment = {
    label: "Remote",
    entry: { enabled: true },
    connection: { phase: "connected" },
  };
  state.relatedShells = [
    { id: sideId, title: "Side", lineage: { sideChat: true, parentThreadId: threadId } },
    { id: drillId, title: "Nested drill", lineage: { sideChat: true, parentThreadId: sideId } },
  ];
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: "Remote task",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-10-31T20:00:00.000Z"),
        remoteChild: { ...remoteRef, label: "Remote" },
      },
    ],
  };
  const hostRef = scopeThreadRef(environmentId, threadId);
  const surfaces = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, hostRef).surfaces;
  const drillRelated = `related-thread:${scopedThreadKey(scopeThreadRef(environmentId, drillId))}`;
  useRightPanelStore
    .getState()
    .openRelatedThread(hostRef, scopeThreadRef(environmentId, drillId), "thread", "Drill");
  await using screen = await render(
    <RelatedThreadWorkspaceContext value={hostRef}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats
      />
    </RelatedThreadWorkspaceContext>,
  );

  useToolSidebarStore.setState({ open: true, maximized: true });
  await screen.getByRole("button", { name: /Nested drill/ }).click();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, maximized: false });
  expect(surfaces().map((surface) => surface.id)).toEqual([drillRelated]);

  useToolSidebarStore.setState({ maximized: true });
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  await screen.getByRole("button", { name: /Remote task/ }).click();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, maximized: false });
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, hostRef),
  ).toMatchObject({
    kind: "related-thread",
    relation: "subagent",
    title: "Remote task",
    threadRef: remoteRef,
  });
});

it("leaves for the side chat of a thread that is not on screen", async () => {
  setup();
  const drillId = ThreadId.make("drill");
  state.relatedShells = [
    { id: drillId, title: "Drill", lineage: { sideChat: true, parentThreadId: threadId } },
  ];
  const onScreen = scopeThreadRef(environmentId, ThreadId.make("on-screen"));
  await using screen = await render(
    <RelatedThreadWorkspaceContext value={onScreen}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage={false}
        showSideChats
      />
    </RelatedThreadWorkspaceContext>,
  );
  await screen.getByRole("button", { name: /Drill/ }).click();
  await expect
    .poll(() => screen.router!.state.location.pathname)
    .toBe(`/${environmentId}/${drillId}`);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, onScreen).surfaces,
  ).toEqual([]);
});

it.each([
  ["missing", null],
  ["offline", { entry: { enabled: true }, connection: { phase: "offline" } }],
  ["disabled", { entry: { enabled: false }, connection: { phase: "connected" } }],
] as const)(
  "explains why a remote agent stays in place when its machine is %s",
  async (_, machine) => {
    setup();
    state.environment = machine;
    const longTitle = "Investigate a remote subagent issue across linked environments";
    const remoteEnvId = EnvironmentId.make("remote-env");
    const remoteThreadId = ThreadId.make("remote-thread");
    const now = DateTime.makeUnsafe("2026-10-31T20:00:00.000Z");
    state.projection = {
      ...(state.projection as Record<string, unknown>),
      subagents: [
        {
          id: NodeId.make("remote-agent"),
          threadId,
          runId: null,
          parentNodeId: NodeId.make("parent"),
          origin: "app_owned",
          createdBy: "agent",
          driver: "codex",
          providerInstanceId: "provider",
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          prompt: "Run remote task",
          title: longTitle,
          model: null,
          status: "completed",
          result: null,
          startedAt: null,
          completedAt: null,
          updatedAt: now,
          remoteChild: {
            environmentId: remoteEnvId,
            threadId: remoteThreadId,
            label: "Remote VM with a long machine name in the office",
          },
        },
      ],
    };
    await using screen = await render(
      <div style={{ width: 320 }}>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={threadId}
          showLineage
          showSideChats={false}
        />
      </div>,
      { router: "/environment/fork" },
    );

    // A finished remote task sits with the other finished agents, not in its own list.
    await expect
      .element(screen.getByRole("button", { name: new RegExp(longTitle) }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: /Previous agents/ }).click();
    const row = screen.getByRole("button", { name: new RegExp(longTitle) });
    await expect.element(row).toHaveAttribute("aria-disabled", "true");
    // A long environment label must not squeeze the title out of the row.
    expect(
      page.getByText(longTitle, { exact: true }).element().getBoundingClientRect().width,
    ).toBeGreaterThan(0);
    await userEvent.hover(row);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
        longTitle,
      ),
    );
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Runs on Remote VM with a long machine name in the office. Connect to it to open the thread there.",
    );

    await row.click({ force: true });
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");
  },
);

it("explains why Merge back is unavailable before the fork completes a run", async () => {
  setup();
  state.projection = { ...(state.projection as Record<string, unknown>), runs: [] };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const mergeBack = screen.getByRole("button", { name: "Merge back to source conversation" });
  await userEvent.hover(mergeBack);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Complete a run in this fork before merging it back",
    ),
  );

  state.commandSucceeds = true;
  await mergeBack.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it.each([null, { entry: { enabled: true }, connection: { phase: "offline" } }])(
  "keeps a delegated parent unavailable when disconnected (%j)",
  async (machine) => {
    setup();
    state.environment = machine;
    const longTitle = "Parent task delegated from another machine that has a long description";
    state.projection = {
      ...(state.projection as Record<string, unknown>),
      thread: {
        ...(state.projection as { thread: Record<string, unknown> }).thread,
        delegatedFrom: {
          environmentId: EnvironmentId.make("parent-env"),
          threadId: ThreadId.make("parent-thread"),
          title: longTitle,
        },
      },
    };
    await using screen = await render(
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats={false}
      />,
      { router: "/environment/fork" },
    );

    const row = screen.getByRole("button", { name: new RegExp(longTitle) });
    expect(row.element().getAttribute("aria-disabled")).toBe("true");
    await userEvent.hover(row);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
        longTitle,
      ),
    );
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Delegated from a linked environment. Connect to it to open the parent thread.",
    );

    await row.click({ force: true });
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");
  },
);

it("hides a deleted fork and keeps unloaded and archived forks with their current titles", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.threadTitles = { "unloaded-fork": "Unloaded fork", "archived-fork": "Archived fork" };
  state.archivedThreads = [
    {
      ...projection.thread,
      id: ThreadId.make("archived-fork"),
      title: "Old archived title",
      archivedAt: projection.thread.updatedAt,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "fork" },
    },
  ];
  state.projection = {
    ...projection,
    contextTransfers: ["deleted-fork", "unloaded-fork", "archived-fork"].map((id) => ({
      sourceThreadId: projection.thread.id,
      targetThreadId: ThreadId.make(id),
      status: "pending",
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("Unloaded fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Archived fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("deleted-fork", { exact: true })).not.toBeInTheDocument();
});

it.each([1, 18])("continues scrolling the panel past a list of %i subagents", async (count) => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = projection;
  state.relatedShells = Array.from({ length: count }, (_, index) => ({
    id: ThreadId.make(`subagent-${index}`),
    title: `Subagent ${index}`,
    forkedFrom: null,
    lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
    activityRunStatus: "running",
    status: "running",
  }));
  await using screen = await render(
    <div data-testid="panel" style={{ height: 320, width: 280 }}>
      <ScrollArea>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={projection.thread.id}
          showLineage
          showSideChats
        />
        <div style={{ height: 600 }} />
      </ScrollArea>
    </div>,
  );
  if (count > 6) {
    await screen.getByRole("button", { name: "Show 12 more" }).click();
    await expect.element(screen.getByText("Subagent 17", { exact: true })).toBeInTheDocument();
  }
  const list = screen.getByRole("list", { name: "Related threads" }).element();
  const viewport = screen
    .getByTestId("panel")
    .element()
    .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  list.scrollTop = list.scrollHeight;
  if (count > 6) expect(list.scrollTop).toBeGreaterThan(0);
  viewport.scrollTop = 0;
  await userEvent.wheel(list, { delta: { y: 300 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
});

it("opens Activity rows of a thread shown in another thread's tiles in that host's tiles", async () => {
  setup();
  const hostRef = scopeThreadRef(environmentId, ThreadId.make("source"));
  const guestRef = scopeThreadRef(environmentId, threadId);
  const sideId = ThreadId.make("side");
  const drillId = ThreadId.make("drill");
  state.relatedShells = [
    { id: sideId, title: "Side", lineage: { sideChat: true, parentThreadId: threadId } },
    { id: drillId, title: "Nested drill", lineage: { sideChat: true, parentThreadId: sideId } },
  ];
  using _hosted = { [Symbol.dispose]: hostRightPanel(guestRef, hostRef) };
  const surfaces = (ref: typeof hostRef) =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces;
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );

  await screen.getByRole("button", { name: /^Source/ }).click();
  expect(surfaces(hostRef)).toEqual([]);

  await screen.getByRole("button", { name: /Nested drill/ }).click();
  expect(surfaces(hostRef).map((surface) => surface.id)).toEqual([`side-chat:${drillId}`]);
  await screen.getByRole("button", { name: /Nested drill/ }).click();
  expect(surfaces(hostRef)).toHaveLength(1);
  expect(surfaces(guestRef)).toEqual([]);
});

it("reads archived threads only where the connection may read orchestration", async () => {
  setup();
  state.canReadOrchestration = false;
  state.titleReads = 0;
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />,
  );
  expect(state.titleReads).toBe(0);
  expect(state.archivedReadEnvironmentIds).toEqual([]);
});

it("marks a subagent row with its thread's glyph", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("glyph-child");
  state.projection = projection;
  state.relatedShells = [
    {
      id: childId,
      title: "Glyph child",
      glyphSeed: 7,
      forkedFrom: null,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
      activityRunStatus: "running",
      status: "running",
    },
  ];
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  const glyph = resolveThreadGlyph(childId, 7);
  await expect
    .element(
      screen
        .getByRole("button", { name: /Glyph child/ })
        .getByRole("img", { name: `${glyph.colorName} ${glyph.name}` }),
    )
    .toBeVisible();
});
