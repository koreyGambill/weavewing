import { EnvironmentId, ProjectId, RunId, ThreadId } from "@weave/contracts";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { threadActivities } from "@weave/client-runtime/thread-activity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({
  title: "",
  activeThread: null as EnvironmentThreadShell | null,
  helper: null as EnvironmentThreadShell | null,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadShell: () => persisted.activeThread,
}));
vi.mock(import("../../state/threadStandings"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadActivity: (thread) => {
    if (!thread) return undefined;
    const threads = [persisted.activeThread, persisted.helper].filter((shell) => shell !== null);
    return threadActivities(threads, new Set([thread.environmentId])).get(
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
  },
}));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {} }),
}));

import { render, stubGlobal } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";
import { makeThreadFixture } from "../../test-fixtures";
import "~/index.css";

function header(title: string, props?: Partial<ComponentProps<typeof ChatHeader>>) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        relationship={null}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
        {...props}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it("keeps the project action and full thread title reachable in a narrow plain header", async () => {
  persisted.activeThread = null;
  const title = "Investigate a long thread title in a narrow workspace tile";
  const newThread = vi.fn();
  const timestamp = "2026-01-01T00:00:00Z";
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(
    header(title, {
      activeProject: {
        environmentId: EnvironmentId.make("environment"),
        id: ProjectId.make("project"),
        title: "Test project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        scripts: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      onNewThreadInProject: newThread,
    }),
    { container },
  );
  await expect.element(screen.getByText("Test project", { exact: true })).not.toBeVisible();
  await screen.getByRole("button", { name: "New thread in Test project" }).click();
  expect(newThread).toHaveBeenCalledOnce();

  const titleButton = screen.getByRole("button", { name: `Thread actions for ${title}` });
  const titleText = screen.getByText(title, { exact: true }).element();
  expect(titleText.clientWidth).toBeGreaterThan(0);
  expect(titleText.scrollWidth).toBeGreaterThan(titleText.clientWidth);
  await titleButton.hover();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(title),
  );
});

it.each([
  { kind: "subagent", relation: "Subagent of", action: "Back to parent" },
  { kind: "fork", relation: "Fork of", action: "Bring back" },
] as const)(
  "keeps the $kind relationship and its action on one line",
  async ({ kind, relation, action }) => {
    persisted.activeThread = null;
    const open = vi.fn();
    const bringBack = vi.fn();
    const activeProject = {
      environmentId: EnvironmentId.make("environment"),
      id: ProjectId.make("project"),
      title: "Test project",
      workspaceRoot: "/workspace/project",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const relationship = {
      title: "Coordinate the implementation and review",
      kind,
      open,
      onBringBack: kind === "fork" ? bringBack : undefined,
    };
    const container = document.createElement("div");
    container.style.width = "840px";
    const title = "Implement the header across a narrow workspace tile";
    await using screen = await render(
      header(title, {
        compact: true,
        activeProject,
        relationship,
        activeThreadDelegateRole: kind === "subagent" ? "implementation" : undefined,
      }),
      { container },
    );
    const chip = screen.getByRole("button", { name: `${relation} ${relationship.title}` });
    const actionButton = screen.getByRole("button", { name: action, exact: true });
    const parentTitle = screen.getByText(relationship.title, { exact: false });
    await expect.element(parentTitle).toBeVisible();
    expect(actionButton.elements()).toHaveLength(1);
    const roles = screen.getByText("implementation", { exact: true }).elements();
    expect(roles).toHaveLength(kind === "subagent" ? 1 : 0);
    for (const role of roles) {
      expect(role.scrollWidth).toBe(role.clientWidth);
    }

    container.style.width = "480px";
    await expect.element(parentTitle).not.toBeVisible();
    await expect.element(actionButton.getByText(action, { exact: true })).toBeVisible();

    container.style.width = "320px";
    await expect.element(actionButton.getByText(action, { exact: true })).not.toBeVisible();
    expect(chip.elements()).toHaveLength(0);
    const actionRect = actionButton.element().getBoundingClientRect();
    const projectButton = screen.getByRole("button", { name: "New thread in Test project" });
    await expect.element(projectButton).toBeVisible();
    expect(projectButton.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(14);
    const titleRect = screen.getByText(title, { exact: true }).element().getBoundingClientRect();
    expect(titleRect.width).toBeGreaterThanOrEqual(60);
    expect(titleRect.top).toBeLessThan(actionRect.bottom);
    expect(actionRect.top).toBeLessThan(titleRect.bottom);
    expect(actionRect.right).toBeLessThanOrEqual(container.getBoundingClientRect().right);
    await actionButton.click();
    expect(kind === "fork" ? bringBack : open).toHaveBeenCalledOnce();
    container.style.width = "840px";
    await chip.click();
    expect(open).toHaveBeenCalledTimes(kind === "fork" ? 1 : 2);
  },
);

it("keeps a usable fork title inside the 320px window controls", async () => {
  persisted.activeThread = null;
  const title = "Fork of a long implementation thread";
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restore = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(320, 800);
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.paddingInline = "112px 12px";
  await using screen = await render(
    header(title, {
      compact: false,
      activeProject: {
        environmentId: EnvironmentId.make("environment"),
        id: ProjectId.make("project"),
        title: "Test project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      relationship: { kind: "fork", title: "Parent thread", open: vi.fn(), onBringBack: vi.fn() },
    }),
    { container },
  );
  await expect.element(screen.getByRole("button", { name: "Bring back" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "New thread in Test project" }))
    .toBeVisible();
  expect(screen.getByText(title, { exact: true }).element().clientWidth).toBeGreaterThanOrEqual(60);
});

it("leaves room for the title in a narrow subagent header with an origin badge", async () => {
  persisted.activeThread = null;
  const title = "Investigate the workflow";
  const timestamp = "2026-01-01T00:00:00Z";
  const container = document.createElement("div");
  container.style.width = "408px";
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restore = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(408, 800);
  await using screen = await render(
    header(title, {
      compact: false,
      activeProject: {
        environmentId: EnvironmentId.make("environment"),
        id: ProjectId.make("project"),
        title: "Test project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        scripts: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      activeThreadDelegateRole: "implementation",
      activeThreadLinkOrigin: "Remote environment",
      relationship: { kind: "subagent", title: "Parent thread", open: vi.fn() },
    }),
    { container },
  );

  const action = screen.getByRole("button", { name: "Back to parent" });
  await expect.element(action).toBeVisible();
  expect(getComputedStyle(action.getByText("Back to parent").element()).display).toBe("none");
  expect(screen.getByText(title, { exact: true }).element().clientWidth).toBeGreaterThan(0);
});

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    persisted.activeThread = null;
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await screen.getByText("Outside rename").click();

    await expect.element(input).not.toBeInTheDocument();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    expect(persisted.title).toBe("My edited title");
  },
);

it("keeps the parent glyph working during a delegated thread wait", async () => {
  persisted.title = "Coordinating agents";
  const thread = makeThreadFixture();
  const waitingThread: EnvironmentThreadShell = {
    ...thread,
    blockedOnThreadWait: true,
    runtime: {
      status: "running",
      activeRunId: RunId.make("parent-run"),
      providerName: "Codex",
      providerInstanceId: thread.providerInstanceId,
      lastError: null,
      updatedAt: thread.updatedAt,
    },
  };
  persisted.activeThread = waitingThread;
  const helper: EnvironmentThreadShell = {
    ...waitingThread,
    id: ThreadId.make("helper"),
    blockedOnThreadWait: false,
    lineage: {
      ...thread.lineage,
      parentThreadId: thread.id,
      relationshipToParent: "subagent",
    },
  };
  persisted.helper = helper;
  await using screen = await render(header(persisted.title));
  await expect.element(screen.getByRole("img", { name: /, working$/ })).toBeInTheDocument();

  persisted.helper = { ...helper, runtime: { ...helper.runtime!, status: "queued" } };
  await screen.rerender(header(persisted.title));
  await expect.element(screen.getByRole("img", { name: /, working$/ })).not.toBeInTheDocument();
  persisted.helper = null;

  const backgroundWait = {
    ...waitingThread,
    runtime: { ...waitingThread.runtime!, status: "idle" as const, activeRunId: null },
    pendingBackgroundTasks: [{ taskId: "child", kind: "subagent" as const }],
  };
  persisted.activeThread = backgroundWait;
  await screen.rerender(header(persisted.title));
  await expect.element(screen.getByRole("img", { name: /, working$/ })).toBeInTheDocument();

  for (const hasPending of ["hasPendingApprovals", "hasPendingUserInput"] as const) {
    persisted.activeThread = { ...backgroundWait, [hasPending]: true };
    await screen.rerender(header(persisted.title));
    await expect.element(screen.getByRole("img", { name: /, working$/ })).not.toBeInTheDocument();
  }

  for (const kind of ["command", "monitor"] as const) {
    persisted.activeThread = {
      ...backgroundWait,
      pendingBackgroundTasks: [{ taskId: "server", kind }],
    };
    await screen.rerender(header(persisted.title));
    await expect.element(screen.getByRole("img", { name: /, working$/ })).not.toBeInTheDocument();
  }
  persisted.activeThread = { ...backgroundWait, pendingBackgroundTasks: [] };
  await screen.rerender(header(persisted.title));
  await expect.element(screen.getByRole("img", { name: /, working$/ })).not.toBeInTheDocument();
});

it("opens the thread menu on a desktop title click without waiting", async () => {
  persisted.activeThread = null;
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).toEqual([true]);
});
