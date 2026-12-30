import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  error: null as string | null,
  threads: [] as unknown[],
  refresh: vi.fn(),
}));

vi.mock(import("../../lib/archivedThreadsState"), async (original) => ({
  ...(await original()),
  useArchivedThreadSnapshots: (() => ({
    snapshots: [
      {
        environmentId: "laptop",
        snapshot: { projects: [{ id: "shop", title: "Shop" }], threads: state.threads },
      },
    ],
    error: state.error,
    isLoading: false,
    refresh: state.refresh,
  })) as never,
}));
vi.mock(import("@weave/client-runtime/state/shell"), async (original) => ({
  ...(await original()),
  presentThreadShell: ((environmentId: string, thread: object) => ({
    ...thread,
    environmentId,
  })) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "all", environmentIds: ["laptop", "server"] },
    groups: [],
    environments: [],
  })) as never,
}));
vi.mock(import("../../hooks/useThreadActions"), async (original) => ({
  ...(await original()),
  useThreadActions: (() => ({})) as never,
}));
vi.mock(import("../ProjectFavicon"), async (original) => ({
  ...(await original()),
  ProjectFavicon: (() => null) as never,
}));

import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";

const archived = {
  id: "refunds",
  title: "Refund page",
  projectId: "shop",
  createdAt: "2026-12-01T10:00:00.000Z",
  archivedAt: "2026-12-02T10:00:00.000Z",
};

it("says above the threads it has that others could not be loaded, and tries again", async () => {
  state.threads = [archived];
  state.error = "Failed to load archived threads.";
  state.refresh.mockReset();
  await using screen = await render(<ArchivedThreadsPanel />);
  await expect.element(screen.getByText("Refund page")).toBeVisible();
  const notice = screen.getByRole("alert");
  await expect.element(notice).toMatchTextContent(/Some archived threads could not be loaded\./);
  await notice.getByRole("button", { name: "Try again" }).click();
  expect(state.refresh).toHaveBeenCalledOnce();

  state.error = null;
  await screen.rerender(<ArchivedThreadsPanel key="again" />);
  await expect.element(screen.getByText("Refund page")).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
});
