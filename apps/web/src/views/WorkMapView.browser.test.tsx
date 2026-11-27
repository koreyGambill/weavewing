import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { getRouter } from "~/router";

import {
  answerRpc,
  ENVIRONMENT_ID,
  emitThreadShell,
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

it("opens Work map with only an evidence list RPC and cancels it on a thread switch", async () => {
  const first = threadWithHistory("first-thread", 1);
  const second = threadWithHistory("second-thread", 1);
  const methods: string[] = [];
  const interrupted = vi.fn();
  using _environment = installFakeEnvironment([first, second], {
    evidence: true,
    observeRpc: (method) => methods.push(method),
  });
  using _evidence = answerRpc(WS_METHODS.evidenceList, () =>
    Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(interrupted))),
  );
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  const container = document.createElement("div");
  container.style.cssText = "width: 1280px; height: 900px;";
  await using _screen = await render(<AppRoot router={router} />, { container, router: false });
  await expect.element(page.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();
  await vi.waitFor(() => {
    expect(methods).toContain(WS_METHODS.filesystemBrowse);
    expect(methods).toContain(WS_METHODS.messageFollowUpsList);
  });
  expect(methods).not.toContain(WS_METHODS.evidenceList);

  const before = methods.length;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" }));
  await expect.element(page.getByRole("region", { name: "Work map", exact: true })).toBeVisible();
  await vi.waitFor(() => expect(methods.slice(before)).toEqual([WS_METHODS.evidenceList]));

  await act(() => useToolSidebarStore.getState().dispatch({ type: "pin" }));
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: second.id },
    }),
  );
  await expect.element(page.getByText(`Answer 0 for ${second.id}.`)).toBeVisible();
  await vi.waitFor(() => {
    expect(interrupted).toHaveBeenCalledOnce();
    expect(methods.filter((method) => method === WS_METHODS.evidenceList)).toHaveLength(2);
  });
  await expect.element(page.getByRole("region", { name: "Work map", exact: true })).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  await vi.waitFor(() => expect(interrupted).toHaveBeenCalledTimes(2));

  const readPage = vi.fn(() =>
    Effect.succeed({
      items: [],
      next: { id: "older-page", landedAt: "2026-01-01T00:00:00.000Z" },
    }),
  );
  using _capped = answerRpc(WS_METHODS.evidenceList, readPage);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" }));
  const qa = page.getByRole("heading", { name: /^Your QA/ });
  await expect.element(qa).toBeVisible();
  expect(qa.element().textContent).toContain("At least 0");
  await expect
    .element(page.getByRole("heading", { name: "Ready to land" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByText("Finished delegates may be missing from the shared thread list."))
    .toBeVisible();

  const reads = readPage.mock.calls.length;
  await act(() => emitThreadShell(threadWithHistory("new-thread", 1)));
  await vi.waitFor(() => expect(readPage).toHaveBeenCalledTimes(reads + 1));
});
