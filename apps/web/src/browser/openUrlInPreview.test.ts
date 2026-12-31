import { EnvironmentId, ThreadId, type PreviewSessionSnapshot } from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { resetPreviewStateForTests, updatePreviewServerSnapshot } from "~/previewStateStore";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "~/rightPanelStore";
import { getTileGroups } from "~/threadTileLayout";
import { openFileInPreview, openUrlInPreview, type OpenPreviewMutation } from "./openFileInPreview";

vi.mock("./browserDefaults", async (load) => ({
  ...(await load<typeof import("./browserDefaults")>()),
  resolveBrowserDefaults: async () => ({
    viewport: { _tag: "fill" },
    profileId: "work",
    zoomFactor: 1,
    appearance: "system",
  }),
}));

vi.mock("./previewRuntime", async (load) => ({
  ...(await load<typeof import("./previewRuntime")>()),
  isPreviewAvailableFor: () => true,
}));

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread-links"));

function snapshot(tabId: string, url: string, fields: Partial<PreviewSessionSnapshot> = {}) {
  return {
    threadId: threadRef.threadId,
    tabId,
    navStatus: { _tag: "Success", url, title: "Page" },
    canGoBack: false,
    canGoForward: false,
    profileId: "work",
    updatedAt: "2026-12-26T12:00:00.000Z",
    ...fields,
  } as PreviewSessionSnapshot;
}

/** Follows links as clicks do; each tab the server opens gets the next number. */
function links() {
  let opened = 0;
  const openPreview = vi.fn<OpenPreviewMutation>(async ({ input }) =>
    AsyncResult.success(snapshot(`tab-${++opened}`, new URL(input.url!).href)),
  );
  return {
    openPreview,
    click: (url: string, options: { background?: boolean; newTab?: boolean } = {}) =>
      openUrlInPreview({ threadRef, url, openPreview, ...options }),
  };
}

const panel = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
const tabs = () => panel().surfaces.map(({ id }) => id);

beforeEach(() => {
  resetPreviewStateForTests();
  useRightPanelStore.getState().removeThread(threadRef);
});

it("goes to the tab that already shows a clicked link, in the tile where it stands", async () => {
  const { click, openPreview } = links();
  await click("https://acme.test/guide");
  await click("https://acme.test/other");
  useRightPanelStore.getState().applyTileAction(threadRef, {
    type: "split",
    tabId: "browser:tab-1",
    targetGroupId: getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef),
    ).at(-1)!.id,
    groupId: "own-tile",
    splitId: "own-split",
    axis: "vertical",
    side: "after",
  });
  useRightPanelStore.getState().activateSurface(threadRef, "browser:tab-2");

  await click("https://acme.test/guide");
  expect(openPreview).toHaveBeenCalledTimes(2);
  expect(tabs()).toEqual(["browser:tab-1", "browser:tab-2"]);
  expect(panel().activeSurfaceId).toBe("browser:tab-1");
  const groups = getTileGroups(
    selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef),
  );
  expect(groups.find(({ id }) => id === "own-tile")?.tabs).toEqual(["browser:tab-1"]);
});

it.each([
  ["another address", "https://acme.test/guide#prices", {}, {}],
  ["a tab that moved on", "https://acme.test/guide", { navigated: "https://acme.test/next" }, {}],
  ["a tab an agent drives", "https://acme.test/guide", { automationOwner: "agent" }, {}],
  ["a tab of another profile", "https://acme.test/guide", { profileId: "home" }, {}],
  ["a page's own new tab", "https://acme.test/guide", {}, { newTab: true }],
  ["a link opened in the background", "https://acme.test/guide", {}, { background: true }],
] as const)("opens a new tab for %s", async (_case, url, change, options) => {
  const { click, openPreview } = links();
  await click("https://acme.test/guide");
  const { navigated, ...fields } = { navigated: undefined, ...change };
  updatePreviewServerSnapshot(
    threadRef,
    snapshot("tab-1", navigated ?? "https://acme.test/guide", fields),
  );
  await click(url, options);
  expect(openPreview).toHaveBeenCalledTimes(2);
});

it.each([
  {
    where: "a thread's folder",
    filePath: "/work/out/report.html",
    resource: {
      _tag: "workspace-file",
      threadId: threadRef.threadId,
      path: "/work/out/report.html",
    },
  },
  {
    where: "a folder without a thread",
    draft: true,
    filePath: "/work/out/report.html",
    resource: { _tag: "draft-workspace-file", cwd: "/work", path: "out/report.html" },
  },
  {
    where: "outside a folder without a thread",
    draft: true,
    filePath: "/tmp/report.html",
    resource: { _tag: "draft-workspace-file", cwd: "/work", path: "/tmp/report.html" },
  },
])("asks for a file of $where in a way the server can find it", async (file) => {
  const createAssetUrl = vi.fn(async (_input: unknown) =>
    AsyncResult.success({ relativeUrl: "/api/assets/a.b/report.html", expiresAt: 1 }),
  );
  const openPreview = vi.fn<OpenPreviewMutation>(async ({ input }) =>
    AsyncResult.success(snapshot("tab_file", input.url!)),
  );
  const result = await openFileInPreview({
    threadRef,
    filePath: file.filePath,
    workspaceRoot: "/work",
    ...(file.draft ? { draft: true } : {}),
    httpBaseUrl: "http://localhost:3773",
    createAssetUrl,
    openPreview,
  });
  expect(result._tag).toBe("Success");
  expect(createAssetUrl).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { resource: file.resource },
  });
  expect(openPreview.mock.calls[0]![0].input.url).toBe(
    "http://localhost:3773/api/assets/a.b/report.html",
  );
});
