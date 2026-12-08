import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  ThreadId,
  WS_METHODS,
  XwingEnvironmentId,
  type WorkMapEnvironmentSnapshot,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { getRouter } from "~/router";

import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const NOW = Date.parse("2026-12-03T20:00:00.000Z");
const isoAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

it("renders deterministic Work map pieces with signals, PR links, and manual refresh", async () => {
  const lead = threadWithHistory("lead-thread", 1);
  const snapshot: WorkMapEnvironmentSnapshot = {
    generatedAt: NOW,
    xwingAvailable: true,
    lanes: [
      {
        leadThreadId: lead.id,
        title: lead.title,
        projectId: ProjectId.make("project-1"),
        state: "working",
        sinceMs: NOW - 10 * 60_000,
        updatedAt: isoAgo(0),
        activeChildCount: 0,
        finishedChildCount: 2,
      },
    ],
    pieces: [
      {
        key: "xwing:aaaa111122223333:/code/weavewing:weave/ready-work",
        laneLead: { threadId: lead.id, title: lead.title },
        kind: "xwing",
        xwingEnvironmentId: XwingEnvironmentId.make("aaaa111122223333"),
        xwingNumber: 2250,
        xwingName: "ready-work",
        pinned: true,
        projectId: ProjectId.make("project-1"),
        repositoryName: "weavewing",
        repositorySource: "/code/weavewing",
        branch: "weave/ready-work",
        title: "Deterministic piece card",
        stage: "ready_to_land",
        state: "waiting",
        waitsOn: "landing",
        blocked: false,
        sinceMs: NOW - 20 * 60_000,
        reason: "waited 20 m to land",
        participants: [
          {
            threadId: ThreadId.make("impl-thread"),
            title: "Impl",
            role: "implementation",
            status: "completed",
            startedAt: isoAgo(40),
            completedAt: isoAgo(25),
            updatedAt: isoAgo(20),
            waitingOnUserCount: 0,
            waitingOnUserSince: null,
          },
        ],
        git: {
          branch: "weave/ready-work",
          ahead: 2,
          behind: 0,
          dirty: false,
          pinned: true,
        },
        gate: {
          status: "passed",
          command: "xwing app test",
          source: "xwing_event",
          at: isoAgo(20),
          fresh: true,
          exitCode: 0,
        },
        review: {
          status: "completed",
          at: isoAgo(22),
          fresh: true,
          threadId: ThreadId.make("rev-thread"),
        },
        pullRequests: [
          {
            url: "https://github.com/org/weavewing/pull/42",
            repository: "org/weavewing",
            number: 42,
            source: "xwing_manifest",
          },
        ],
        tickets: [{ value: "BW-101", source: "xwing_manifest" }],
        updatedAt: isoAgo(20),
      },
    ],
    degraded: [],
  };

  const calls = vi.fn(() => Effect.succeed(snapshot));
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, calls);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" }));

  await expect.element(page.getByRole("region", { name: "Work map", exact: true })).toBeVisible();
  await expect.element(page.getByText("Deterministic piece card")).toBeVisible();
  await expect.element(page.getByText("xwing app test passed")).toBeVisible();
  await expect.element(page.getByText("reviewed")).toBeVisible();
  await expect.element(page.getByText("org/weavewing#42")).toBeVisible();
  await expect.element(page.getByText("BW-101")).toBeVisible();

  const before = calls.mock.calls.length;
  await userEvent.click(page.getByRole("button", { name: "Refresh work map" }));
  await vi.waitFor(() => expect(calls.mock.calls.length).toBeGreaterThan(before));
});
