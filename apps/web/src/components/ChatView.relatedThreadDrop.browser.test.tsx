import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type ScopedThreadRef, WS_METHODS } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { startPaletteThreadDrag } from "~/components/CommandPalette.drag";
import { readTimelinePosition } from "~/components/chat/timelineScrollAnchoring";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import appCss from "~/index.css?inline";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "~/rightPanelStore";
import { getRouter } from "~/router";
import { showThreadAttention } from "~/threadAttention";
import { getTileGroups } from "~/threadTileLayout";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });

/** Drags `thread` with the command palette's document-owned pointer sensor to `to()`. */
function startDrag(thread: ScopedThreadRef, title: string, to: () => { x: number; y: number }) {
  const source = document.createElement("button");
  source.addEventListener("pointerdown", (event) => startPaletteThreadDrag(event, thread, title));
  document.body.append(source);
  source.dispatchEvent(pointer("pointerdown", 2, 2));
  document.dispatchEvent(pointer("pointermove", 22, 2));
  const point = to();
  document.dispatchEvent(pointer("pointermove", point.x, point.y));
  return {
    release: () => {
      document.dispatchEvent(pointer("pointerup", point.x, point.y));
      source.remove();
    },
  };
}

async function renderThread(threadId: string, withStyles = false) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const app = await render(
    withStyles ? (
      <div style={{ height: 800 }}>
        <style>{appCss}</style>
        <AppRoot router={router} />
      </div>
    ) : (
      <AppRoot router={router} />
    ),
    { router: false },
  );
  return { router, app };
}

it("previews a sidebar thread over a tile edge, opens a dropped one there, and cites one dropped on the composer", async () => {
  await page.viewport(1400, 900);
  const host = threadWithHistory("drag-host", 1);
  const other = threadWithHistory("drag-other", 1);
  using _environment = installFakeEnvironment([host, other]);
  const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);
  const otherRef = scopeThreadRef(ENVIRONMENT_ID, other.id);
  const tabId = `related-thread:${scopedThreadKey(otherRef)}`;
  using _panels = { [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(hostRef) };
  useComposerDraftStore.getState().setPrompt(hostRef, "host draft");
  const { router, app } = await renderThread(host.id);
  await using _app = app;
  await expect.element(page.getByText("Answer 0 for drag-host.", { exact: false })).toBeVisible();
  const layout = () => selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef);
  const preview = () => document.querySelector<HTMLElement>("[data-tile-drop-preview]");
  const tileEdge = () => {
    const root = document.querySelector("[data-thread-tile-drop]")!;
    root.scrollIntoView({ block: "center" });
    const bounds = root.getBoundingClientRect();
    return { x: bounds.right - 16, y: bounds.top + bounds.height / 2 };
  };
  const composer = () => {
    const target = document.querySelector(
      `[data-chat-composer-thread="${CSS.escape(scopedThreadKey(hostRef))}"]`,
    )!;
    target.scrollIntoView({ block: "center" });
    const bounds = target.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  };
  const before = layout();

  // This harness stacks the sidebar over the full width, so a release never leaves its list.
  await userEvent.fill(page.getByRole("combobox", { name: "Search threads" }), "drag-other");
  const result = page.getByRole("option", { name: /Thread drag-other/ });
  await expect.element(result).toBeVisible();
  const row = result.element().getBoundingClientRect();
  await act(() => {
    result.element().dispatchEvent(pointer("pointerdown", row.x + 10, row.y + 10));
    document.dispatchEvent(pointer("pointermove", row.x + 30, row.y + 10));
  });
  const edge = tileEdge();
  await act(() => document.dispatchEvent(pointer("pointermove", edge.x, edge.y)));
  await vi.waitFor(() => expect(preview()?.dataset.tileDropPreview).toBe("right"));
  await act(() =>
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true })),
  );
  await vi.waitFor(() => expect(preview()).toBeNull());
  expect(layout()).toEqual(before);

  const split = startDrag(otherRef, other.title, tileEdge);
  await vi.waitFor(() => expect(preview()?.dataset.tileDropPreview).toBe("right"));
  await act(() => split.release());
  await vi.waitFor(() => expect(getTileGroups(layout()).at(-1)?.tabs).toEqual([tabId]));
  expect(getTileGroups(layout())).toHaveLength(getTileGroups(before).length + 1);
  expect(preview()).toBeNull();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${host.id}`);
  expect(useComposerDraftStore.getState().getComposerDraft(hostRef)?.prompt).toBe("host draft");
  const pane = page.elementLocator(document.querySelector("[data-related-thread-pane]")!);
  await expect.element(pane.getByText("Answer 0 for drag-other.", { exact: false })).toBeVisible();
  expect(document.querySelector("[data-related-thread-banner]")?.textContent).toContain(
    other.title,
  );
  await expect
    .element(pane.getByRole("button", { name: `Switch workspace to ${other.title}` }))
    .toBeVisible();
  await act(() =>
    showThreadAttention({
      ...otherRef,
      title: other.title,
      seed: undefined,
      presentation: "pane",
    }),
  );
  expect(
    document
      .querySelector(`[data-tile-content="${CSS.escape(tabId)}"] [data-thread-pane-attention]`)
      ?.getAttribute("data-thread-pane-attention"),
  ).toBe(other.id);
  const tabsByTile = () => getTileGroups(layout()).map((group) => group.tabs);
  const opened = tabsByTile();

  const cite = startDrag(otherRef, other.title, composer);
  expect(preview()).toBeNull();
  await act(() => cite.release());
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(hostRef)?.threadContexts).toEqual([
      expect.objectContaining({ threadId: other.id }),
    ]),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(hostRef)?.prompt).toMatch(
    /^host draft \[Thread drag-other\]/,
  );
  expect(tabsByTile()).toEqual(opened);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, hostRef).surfaces.filter(
      (surface) => surface.id === tabId,
    ),
  ).toHaveLength(1);
});

it("switches to an embedded main chat's own workspace and returns to the host's tiles and drafts", async () => {
  await page.viewport(1400, 900);
  const host = threadWithHistory("switch-host", 1);
  const other = threadWithHistory("switch-other", 1);
  const child = { ...threadWithHistory("switch-child", 1), subagentOf: host.id };
  using _environment = installFakeEnvironment([host, other, child]);
  const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);
  const otherRef = scopeThreadRef(ENVIRONMENT_ID, other.id);
  const childRef = scopeThreadRef(ENVIRONMENT_ID, child.id);
  using _panels = {
    [Symbol.dispose]: () => {
      useRightPanelStore.getState().removeThread(hostRef);
      useRightPanelStore.getState().removeThread(otherRef);
    },
  };
  useComposerDraftStore.getState().setPrompt(hostRef, "host draft");
  useComposerDraftStore.getState().setPrompt(otherRef, "other draft");
  const { router, app } = await renderThread(host.id);
  await using _app = app;
  // A restored or Workmap-opened tile reaches the same surface as a drop.
  await act(() => {
    const store = useRightPanelStore.getState();
    store.openRelatedThread(hostRef, childRef, "subagent", child.title, "tile-2");
    store.openRelatedThread(hostRef, otherRef, "thread", "Stale title", "tile-2");
  });
  const paneOf = (ref: typeof hostRef) =>
    document.querySelector(`[data-related-thread-pane="${CSS.escape(scopedThreadKey(ref))}"]`);
  await vi.waitFor(() => expect(paneOf(otherRef)).not.toBeNull());
  const pane = page.elementLocator(paneOf(otherRef)!);
  const banner = () => paneOf(otherRef)!.querySelector("[data-related-thread-banner]");
  await vi.waitFor(() => expect(banner()?.textContent).toContain(other.title));
  expect(banner()?.textContent).not.toContain("Stale title");
  const store = useRightPanelStore.getState();
  store.activateSurface(hostRef, `related-thread:${scopedThreadKey(childRef)}`);
  await vi.waitFor(() => expect(paneOf(childRef)).not.toBeNull());
  expect(paneOf(childRef)!.querySelector("[data-related-thread-banner]")).toBeNull();
  await act(() =>
    useRightPanelStore
      .getState()
      .activateSurface(hostRef, `related-thread:${scopedThreadKey(otherRef)}`),
  );
  const hostLayout = selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef);

  await userEvent.click(pane.getByRole("button", { name: `Switch workspace to ${other.title}` }));

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  await vi.waitFor(() => expect(paneOf(otherRef)).toBeNull());
  expect(document.querySelector("[data-related-thread-banner]")).toBeNull();
  await expect
    .element(page.getByText("Answer 0 for switch-other.", { exact: false }))
    .toBeVisible();
  expect(useComposerDraftStore.getState().getComposerDraft(otherRef)?.prompt).toBe("other draft");
  expect(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef)).toEqual(
    hostLayout,
  );

  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: host.id },
  });
  await vi.waitFor(() => expect(paneOf(otherRef)).not.toBeNull());
  expect(paneOf(otherRef)!.querySelector("[data-related-thread-banner]")).not.toBeNull();
  expect(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef)).toEqual(
    hostLayout,
  );
  expect(useComposerDraftStore.getState().getComposerDraft(hostRef)?.prompt).toBe("host draft");
  expect(useComposerDraftStore.getState().getComposerDraft(otherRef)?.prompt).toBe("other draft");
});

it("opens a beside chat's file and restores both conversations on Back", async () => {
  await page.viewport(1400, 900);
  const host = threadWithHistory("file-host", 12);
  const other = threadWithHistory("file-beside", 12);
  const source = {
    ...other,
    items: other.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: `${item.text}\n\n[Beside note](./beside-note.txt)` }
        : item,
    ),
  };
  // PageUp then jumps in one scroll, which the app has to remember by itself, and nothing glides on
  // after the click.
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  onTestFinished(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });
  using _environment = installFakeEnvironment([host, source]);
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [{ kind: "file" as const }] }),
  );
  const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);
  const sourceRef = scopeThreadRef(ENVIRONMENT_ID, source.id);
  const sourceTab = `related-thread:${scopedThreadKey(sourceRef)}`;
  using _panels = {
    [Symbol.dispose]: () => {
      useRightPanelStore.getState().removeThread(hostRef);
      useRightPanelStore.getState().removeThread(sourceRef);
    },
  };
  useComposerDraftStore.getState().setPrompt(hostRef, "draft in Main chat");
  useComposerDraftStore.getState().setPrompt(sourceRef, "draft in beside chat");
  const { router, app } = await renderThread(host.id, true);
  await using _app = app;
  const main = () =>
    document.querySelector<HTMLElement>('[data-chat-column="route"] .messages-timeline-scroll')!;
  await expect.element(page.getByText("Answer 11 for file-host.", { exact: false })).toBeVisible();
  await act(() =>
    useRightPanelStore
      .getState()
      .openRelatedThread(hostRef, sourceRef, "thread", source.title, "tile-2"),
  );
  const beside = () =>
    document.querySelector<HTMLElement>(
      `[data-tile-content="${CSS.escape(sourceTab)}"] .messages-timeline-scroll`,
    )!;
  await expect
    .element(page.getByText("Answer 11 for file-beside.", { exact: false }))
    .toBeVisible();
  await vi.waitFor(() => {
    expect(main()?.clientHeight ?? 0, "Main chat viewport height").toBeGreaterThan(0);
    expect(beside()?.clientHeight ?? 0, "Beside chat viewport height").toBeGreaterThan(0);
    expect(main().scrollTop, "Main chat starts at the end").toBeGreaterThan(500);
    expect(beside().scrollTop, "Beside chat starts at the end").toBeGreaterThan(500);
  });
  const moveUp = async (viewport: HTMLElement, key: string) => {
    await act(() => viewport.focus({ preventScroll: true }));
    await userEvent.keyboard("{PageUp}");
    await vi.waitFor(
      () => {
        expect(readTimelinePosition(key)).toMatchObject({ atEnd: false });
        expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
          100,
        );
      },
      { timeout: 5_000 },
    );
  };
  const besidePositionKey = JSON.stringify([scopedThreadKey(hostRef), scopedThreadKey(sourceRef)]);
  await moveUp(main(), scopedThreadKey(hostRef));
  await moveUp(beside(), besidePositionKey);
  const visibleLink = () => {
    const bounds = beside().getBoundingClientRect();
    return [...beside().querySelectorAll('a[href$="beside-note.txt"]')].find((link) => {
      const rect = link.getBoundingClientRect();
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
    });
  };
  await vi.waitFor(() => expect(visibleLink()).toBeDefined());
  const visiblePosition = (viewport: HTMLElement) => {
    const top = viewport.getBoundingClientRect().top;
    const rows = [...viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
      .map((row) => ({ id: row.dataset.timelineRowId!, rect: row.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom > top + 24 && rect.height > 0)
      .sort((left, right) => left.rect.top - right.rect.top);
    const row = rows[0]!;
    return { id: row.id, offset: row.rect.top - top };
  };
  let saved: ReadonlyArray<ReturnType<typeof visiblePosition>> = [];
  const layout = selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef);
  const link = visibleLink()!;
  // The click can scroll the link into view first, so it tells where the reader left both chats.
  link.addEventListener(
    "click",
    () => {
      saved = [visiblePosition(main()), visiblePosition(beside())];
    },
    { capture: true, once: true },
  );
  await userEvent.click(page.elementLocator(link));
  await expect
    .element(page.getByRole("tab", { name: "beside-note.txt", exact: true }))
    .toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${source.id}`);

  await act(() => router.history.back());
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${host.id}`);
    for (const [index, viewport] of [main(), beside()].entries()) {
      const previous = saved[index]!;
      const row = viewport.querySelector(`[data-timeline-row-id="${CSS.escape(previous.id)}"]`);
      expect(row, previous.id).not.toBeNull();
      const offset = row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(Math.abs(offset - previous.offset), previous.id).toBeLessThan(8);
    }
  });
  expect(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, hostRef)).toEqual(
    layout,
  );
  expect(useComposerDraftStore.getState().getComposerDraft(hostRef)?.prompt).toBe(
    "draft in Main chat",
  );
  expect(useComposerDraftStore.getState().getComposerDraft(sourceRef)?.prompt).toBe(
    "draft in beside chat",
  );
});

it("switches to the parent's workspace for another thread's tab-based side chat", async () => {
  await page.viewport(1400, 900);
  const host = threadWithHistory("side-switch-host", 1);
  const parent = threadWithHistory("side-switch-parent", 1);
  const side = { ...threadWithHistory("side-switch-side", 1), sideChatOf: parent.id };
  using _environment = installFakeEnvironment([host, parent, side]);
  const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideRef = scopeThreadRef(ENVIRONMENT_ID, side.id);
  using _panels = {
    [Symbol.dispose]: () => {
      useRightPanelStore.getState().removeThread(hostRef);
      useRightPanelStore.getState().removeThread(parentRef);
    },
  };
  const { router, app } = await renderThread(host.id);
  await using _app = app;
  await act(() =>
    useRightPanelStore
      .getState()
      .openRelatedThread(hostRef, sideRef, "thread", side.title, "tile-2"),
  );
  const pane = () =>
    document.querySelector(`[data-related-thread-pane="${CSS.escape(scopedThreadKey(sideRef))}"]`);
  await vi.waitFor(() => expect(pane()).not.toBeNull());

  await userEvent.click(
    page.elementLocator(pane()!).getByRole("button", { name: `Switch workspace to ${side.title}` }),
  );

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${parent.id}`),
  );
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parentRef).surfaces,
  ).toContainEqual(expect.objectContaining({ id: `side-chat:${side.id}` }));
});
