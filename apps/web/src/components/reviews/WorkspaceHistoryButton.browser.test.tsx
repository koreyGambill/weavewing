import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const shells = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock("../../state/entities", async (original) => ({
  ...(await original<typeof import("../../state/entities")>()),
  useQuietThreadShells: () => shells.list,
  useDelegatedUnderParent: () => new Set(),
  useQuietThreadShell: (ref: { threadId: string }) =>
    shells.list.find((shell) => shell.id === ref.threadId) ?? null,
  useProject: () => null,
}));

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { WorkspaceHistoryButton } from "./WorkspaceHistoryButton";
import { useWorkspaceNavigation } from "./workspaceNavigation";

const environmentId = EnvironmentId.make("env");
const listed = {
  rootThreadId: ThreadId.make("root"),
  parentThreadId: null,
  relationshipToParent: null,
};

function setup() {
  shells.list = [
    ["alpha", "2026-01-02T00:00:00Z"],
    ["bravo", "2026-01-01T00:00:00Z"],
    ["charlie", "2026-01-03T00:00:00Z"],
  ].map(([id, updatedAt]) => ({
    id: ThreadId.make(id!),
    environmentId,
    title: id,
    projectId: "project",
    archivedAt: null,
    lineage: listed,
    latestUserMessageAt: null,
    latestRun: null,
    updatedAt,
    createdAt: updatedAt,
    branch: null,
    runtime: null,
    pendingBackgroundTasks: [],
    modelSelection: { instanceId: "codex", model: "gpt" },
  }));
  localStorage.removeItem("weave-workspace-navigation");
  useWorkspaceNavigation.setState({
    recent: ["bravo", "charlie", "alpha"].map((id) => ({
      ref: { environmentId, threadId: ThreadId.make(id) },
      title: id,
    })),
    stack: [],
    cursor: -1,
    pendingKey: null,
    view: "visited",
  });
}

async function openHistory() {
  const screen = await render(
    <AppAtomRegistryProvider>
      <WorkspaceHistoryButton overflowAnchor={null} onCloseOverflow={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: "Recent Threads" }));
  return screen;
}

const listedTitles = () =>
  [...document.querySelectorAll('[role="dialog"] button[aria-label]')].map((row) =>
    row.getAttribute("aria-label"),
  );

it("switches between visit order and activity order and remembers the choice", async () => {
  setup();
  let saved: string | null = null;
  {
    await using _screen = await openHistory();
    await vi.waitFor(() => expect(listedTitles()).toEqual(["bravo", "charlie", "alpha"]));
    await userEvent.click(page.getByRole("button", { name: "Recent activity" }));
    await vi.waitFor(() => expect(listedTitles()).toEqual(["charlie", "alpha", "bravo"]));
    saved = localStorage.getItem("weave-workspace-navigation");
  }

  // A reload starts from the default view and restores the saved one.
  useWorkspaceNavigation.setState({ view: "visited" });
  localStorage.setItem("weave-workspace-navigation", saved!);
  await useWorkspaceNavigation.persist.rehydrate();
  await using _screen = await openHistory();
  await expect
    .element(page.getByRole("button", { name: "Recent activity" }))
    .toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(listedTitles()).toEqual(["charlie", "alpha", "bravo"]));
});
