import { scopedProjectKey } from "@weave/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import { useImperativeHandle } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { startDropdownFocus } from "../lib/dropdownFocus";
import { makeThreadFixture } from "../test-fixtures";
import type { Project, Thread } from "../types";
import * as scratchProject from "../hooks/useScratchProject";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { CommandPalette } from "./CommandPalette";
import * as paletteLogic from "./CommandPalette.logic";
import { useThreadContextSidebarStore } from "../threadContextSidebarStore";

function testEnvironments(threads: ReadonlyArray<Thread>, projects: ReadonlyArray<Project>) {
  return [
    ...new Set([
      "local",
      ...threads.map((thread) => thread.environmentId),
      ...projects.map((project) => project.environmentId),
    ]),
  ].map((environmentId) => ({
    environmentId,
    label: environmentId,
    connection: { phase: "connected" },
    serverConfig: null,
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
  }));
}

const entities = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
  delegatedUnderParent: new Set<string>() as ReadonlySet<string>,
  primary: undefined as EnvironmentId | null | undefined,
  environments: [] as ReturnType<typeof testEnvironments>,
  providers: new Map(),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => entities.projects,
  useVisibleThreadShells: () => entities.threads,
  useThreadShells: () => entities.threads,
  useDelegatedUnderParent: () => entities.delegatedUnderParent,
}));

vi.mock("../hooks/useScratchProject", { spy: true });
vi.mock("./CommandPalette.logic", { spy: true });
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  usePrimaryEnvironmentId: () =>
    entities.primary === undefined
      ? (entities.threads[0]?.environmentId ?? entities.projects[0]?.environmentId ?? "local")
      : entities.primary,
  useEnvironments: () => ({ environments: entities.environments }),
  useEnvironmentProviders: () => entities.providers,
}));

function setup(state: Partial<typeof entities> = {}) {
  // Earlier browser test files share this origin's localStorage; a remembered project
  // that is not listed here hides the default "New thread in <project>" row.
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  entities.projects = state.projects ?? [];
  entities.threads = state.threads ?? [];
  entities.primary = state.primary;
  entities.delegatedUnderParent = state.delegatedUnderParent ?? new Set();
  entities.environments = testEnvironments(entities.threads, entities.projects);
}

describe("CommandPalette open intents", () => {
  it("filters a large thread list without rebuilding its items as the query changes", async () => {
    const environmentId = EnvironmentId.make("local");
    const threads = Array.from({ length: 4_000 }, (_, index) =>
      makeThreadFixture({
        environmentId,
        id: ThreadId.make(`thread-${index}`),
        title: index === 0 ? "Kangaroo" : `Elephant ${index}`,
      }),
    );
    setup({ threads });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    using buildItems = vi.spyOn(paletteLogic, "buildThreadActionItems");
    openCommandPalette({ query: "elephant" });
    await expect.element(page.getByRole("option", { name: /^Elephant/ }).first()).toBeVisible();
    expect(buildItems).toHaveBeenCalled();
    buildItems.mockClear();

    await userEvent.fill(page.getByPlaceholder("Search thread messages and titles…"), "kangaroo");
    await expect.element(page.getByRole("option", { name: /^Kangaroo/ })).toBeVisible();
    expect(buildItems.mock.calls.length).toBe(0);
  });

  it("shows each found thread's glyph and whether it is settled or active", async () => {
    const environmentId = EnvironmentId.make("local");
    const settled = makeThreadFixture({
      environmentId,
      id: ThreadId.make("settled-thread"),
      title: "Walrus settled",
      settledOverride: "settled",
    });
    const active = makeThreadFixture({
      environmentId,
      id: ThreadId.make("active-thread"),
      title: "Walrus active",
    });
    setup({ threads: [settled, active] });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    openCommandPalette({ query: "walrus" });

    for (const [thread, status] of [
      [settled, "Settled"],
      [active, "Active"],
    ] as const) {
      const row = page.getByRole("option", { name: new RegExp(thread.title) });
      await expect.element(row).toBeVisible();
      const glyph = resolveThreadGlyph(thread.id, thread.glyphSeed);
      expect(row.element().querySelector("svg[role=img]")?.getAttribute("aria-label")).toBe(
        `${glyph.colorName} ${glyph.name}`,
      );
      await expect.element(row.getByText(status, { exact: true })).toBeVisible();
    }
  });

  it("drags a searched thread into the current composer without navigating", async () => {
    const environmentId = EnvironmentId.make("remote");
    const threadId = ThreadId.make("dragged-thread");
    setup({
      threads: [makeThreadFixture({ environmentId, id: threadId, title: "Drag this thread" })],
    });
    const onDrop = vi.fn();
    await using screen = await render(
      <CommandPalette>
        <div
          data-thread-context-drop="true"
          ref={(node) => {
            node?.addEventListener("weave-thread-context-drop", onDrop);
          }}
          style={{ position: "fixed", bottom: 0, width: 300, height: 100 }}
        >
          Composer
        </div>
      </CommandPalette>,
    );
    const pathname = screen.router?.state.location.pathname;
    openCommandPalette({ query: "Drag this thread" });
    const row = page.getByRole("option", { name: /Drag this thread/ });
    await expect.element(row).toBeVisible();
    const bounds = row.element().getBoundingClientRect();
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
    await act(() => {
      row.element().dispatchEvent(pointer("pointerdown", bounds.x + 20, bounds.y + 10));
      document.dispatchEvent(pointer("pointermove", bounds.x + 30, bounds.y + 20));
    });
    expect(useCommandPaletteStore.getState().open).toBe(false);
    await act(() => {
      document.dispatchEvent(pointer("pointermove", 50, window.innerHeight - 30));
      document.dispatchEvent(pointer("pointerup", 50, window.innerHeight - 30));
    });
    expect(onDrop).toHaveBeenCalledOnce();
    expect((onDrop.mock.calls[0]![0] as CustomEvent).detail).toEqual([
      { environmentId, threadId, title: "Drag this thread" },
    ]);
    expect(screen.router?.state.location.pathname).toBe(pathname);
  });

  it("opens the Automations tool, not Calendar, from Open automations", async () => {
    setup();
    const show = vi.fn();
    const previous = useThreadContextSidebarStore.getState().show;
    useThreadContextSidebarStore.setState({ show });
    using _restore = {
      [Symbol.dispose]: () => useThreadContextSidebarStore.setState({ show: previous }),
    };
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect.element(page.getByPlaceholder("Search commands...")).toHaveFocus();
    await userEvent.keyboard("Open automations");
    await page.getByRole("option", { name: /^Open automations/ }).click();

    await vi.waitFor(() => expect(show).toHaveBeenCalledWith("automations", {}));
  });

  it("opens New thread in... with focus in the search input, not the Back button", async () => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ open: "new-thread-in" });

    await expect
      .element(page.getByRole("combobox", { name: "Project name or path" }))
      .toHaveFocus();
  });

  it("opens the shared project picker from the root list", async () => {
    const environmentId = EnvironmentId.make("local");
    const project = (id: string, title: string): Project => ({
      id: ProjectId.make(id),
      environmentId,
      title,
      workspaceRoot: `/work/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    });
    const acme = project("acme", "Acme");
    using storage = new DisposableStack();
    const previousProject = localStorage.getItem(LAST_USED_PROJECT_STORAGE_KEY);
    storage.defer(() => {
      if (previousProject === null) localStorage.removeItem(LAST_USED_PROJECT_STORAGE_KEY);
      else localStorage.setItem(LAST_USED_PROJECT_STORAGE_KEY, previousProject);
    });
    localStorage.setItem(
      LAST_USED_PROJECT_STORAGE_KEY,
      JSON.stringify(scopedProjectKey({ environmentId, projectId: acme.id })),
    );
    const worked = (id: string, updatedAt: string) =>
      makeThreadFixture({
        environmentId,
        id: ThreadId.make(`thread-${id}`),
        projectId: ProjectId.make(id),
        updatedAt,
      });
    setup({
      projects: [
        acme,
        project("beta", "Beta"),
        project("gamma", "Gamma"),
        project("delta", "Delta"),
      ],
      threads: [
        worked("acme", "2026-03-04T00:00:00.000Z"),
        worked("beta", "2026-03-02T00:00:00.000Z"),
        worked("gamma", "2026-03-03T00:00:00.000Z"),
      ],
    });
    // New thread's place comes from the default-place resolver; here it resolves to Acme.
    const actualScratch = await vi.importActual<typeof scratchProject>(
      "../hooks/useScratchProject",
    );
    storage.defer(() =>
      vi
        .mocked(scratchProject.useScratchProject)
        .mockImplementation(actualScratch.useScratchProject),
    );
    vi.mocked(scratchProject.useScratchProject).mockReturnValue({
      scratchWorkspaceLabelFor: () => null,
      startScratchThread: vi.fn(),
      defaultPlace: () => ({
        kind: "project",
        projectRef: { environmentId, projectId: acme.id },
        unavailable: null,
      }),
      defaultPlaceLabel: () => "Acme",
      startDefaultPlace: vi.fn(),
    } as never);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({});
    await expect.element(page.getByPlaceholder("Search commands...")).toHaveFocus();
    // With no current project, New thread's entry names the resolved place once.
    expect(page.getByRole("option", { name: /^New thread in Acme/ }).elements()).toHaveLength(1);
    await expect
      .element(page.getByRole("option", { name: /^New thread in\.\.\./ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(page.getByRole("combobox", { name: "Project name or path" }))
      .toHaveFocus();
    await expect
      .element(page.getByRole("button", { name: "All machines", exact: true }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open folder" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Clone repo" })).toBeVisible();
    // Before typing, only places with past work are listed, most recent first.
    expect(
      page
        .getByRole("option")
        .elements()
        .map((option) => option.textContent?.match(/Acme|Beta|Gamma|Delta/)?.[0]),
    ).toEqual(["Acme", "Gamma", "Beta"]);
    // The first row is highlighted as the picker opens, so Enter alone accepts it.
    await expect.element(page.getByRole("option").first()).toHaveAttribute("data-highlighted");
    await expect.element(page.getByRole("option").nth(1)).not.toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("option").nth(1)).toHaveAttribute("data-highlighted");
    // A project with no threads yet is still found by typing.
    await userEvent.type(page.getByRole("combobox", { name: "Project name or path" }), "delt");
    await expect.element(page.getByRole("option", { name: /Delta/ })).toBeVisible();
  });

  it("finds threads and projects without a primary environment", async () => {
    const environmentId = EnvironmentId.make("remote");
    setup({
      primary: null,
      projects: [
        {
          id: ProjectId.make("acme"),
          environmentId,
          title: "Acme",
          workspaceRoot: "/work/acme",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
        },
      ],
      threads: [makeThreadFixture({ environmentId, title: "Acme context" })],
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    openCommandPalette({ query: "acme" });

    const input = page.getByPlaceholder("Search thread messages and titles…");
    await expect.element(input, { timeout: 2500 }).toHaveFocus();
    await expect.element(input, { timeout: 2500 }).toHaveValue("acme");
    await expect
      .element(page.getByRole("option", { name: /Acme context/ }), { timeout: 2500 })
      .toBeVisible();
    await userEvent.keyboard("{Control>}2{/Control}");
    await expect
      .element(page.getByRole("option", { name: /Acme/ }), { timeout: 2500 })
      .toBeVisible();
  });
});

/** Stands in for the chat's composer, which the palette returns to by itself. */
function MessageBoxOf({ focus }: { focus: () => void }) {
  const handle = useComposerHandleContext();
  useImperativeHandle(handle, () => ({ focusAtEnd: focus }) as unknown as ChatComposerHandle);
  return null;
}

it("gives the keyboard back to the drop-down, not to the message box behind it", async () => {
  setup();
  const message = document.createElement("textarea");
  await using _screen = await render(
    <CommandPalette>
      <MessageBoxOf focus={() => message.focus()} />
      <section
        data-dropdown-terminal
        tabIndex={-1}
        ref={(panel) => (panel ? startDropdownFocus(panel, () => undefined) : undefined)}
      >
        <input aria-label="Address" />
      </section>
    </CommandPalette>,
  );
  document.body.append(message);
  using _message = { [Symbol.dispose]: () => message.remove() };
  message.focus();
  const address = page.getByRole("textbox", { name: "Address" });
  await address.click();
  await act(() => openCommandPalette());
  await expect.element(page.getByTestId("command-palette")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByTestId("command-palette")).not.toBeInTheDocument();
  await expect.element(address).toHaveFocus();
  await userEvent.keyboard("xyz");
  await expect.element(address).toHaveValue("xyz");
  expect(message.value).toBe("");
});
