import { EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerRow } from "./ComposerRow";
import { dropComposerLocalArea, useComposerQuickLookState } from "./composerLocalAreaState";
import { useThreadComposerRowItems } from "./threadComposerRowItems";

import "~/index.css";

const environmentId = EnvironmentId.make("environment-row-tools");
const threadRef = { environmentId, threadId: ThreadId.make("thread-row-tools") };

const state = vi.hoisted(() => ({
  providerInstanceId: "claudeAgent",
  capability: true,
  inventory: vi.fn(),
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => ({
    id: "thread-row-tools",
    providerInstanceId: state.providerInstanceId,
    runtime: { status: "completed" },
    pendingBackgroundTasks: [],
  })) as never,
  useServerConfigs: (() =>
    new Map([
      [
        "environment-row-tools",
        {
          environment: { capabilities: { threadToolOverrides: state.capability } },
          settings: { providerInstances: {} },
        },
      ],
    ])) as never,
}));
vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      setThreadToolOverrides: {
        ...actual.orchestrationEnvironment.setThreadToolOverrides,
        permissionAtom: () => Atom.make(true),
      },
      threadMcpServers: Object.assign((target: unknown) => Atom.make(state.inventory(target)), {
        permissionAtom: () => Atom.make(true),
      }) as never,
    },
  };
});

function setup(input: { providerInstanceId?: string; capability?: boolean } = {}) {
  state.providerInstanceId = input.providerInstanceId ?? "claudeAgent";
  state.capability = input.capability ?? true;
  state.inventory.mockReset().mockReturnValue(AsyncResult.success({ servers: [] }));
  dropComposerLocalArea(threadRef);
}

/** Which quick look the row opened, as the area above the draft reads it. */
function OpenQuickLook() {
  const open = useComposerQuickLookState(threadRef);
  return (
    <>
      <output aria-label="Open quick look">{open ? `${open.kind}:${open.tab}` : "none"}</output>
      <output aria-label="Quick look opener">
        {open?.opener?.getAttribute("aria-label") ?? ""}
      </output>
    </>
  );
}

/** The thread view's own row items, after a wide item that crowds a narrow row. */
function ToolsRow(props: { readonly narrow?: boolean }) {
  const threadItems = useThreadComposerRowItems({
    threadRef,
    chipsThreadRef: null,
    branch: null,
    gitStatus: null,
    agents: [{ status: "running" }] as never,
  });
  return (
    <div
      data-slot="composer-shell"
      className={
        props.narrow ? "@container/composer-surface w-60" : "@container/composer-surface w-[40rem]"
      }
    >
      <OpenQuickLook />
      <ComposerRow
        items={[
          ...(props.narrow
            ? [
                {
                  id: "wide",
                  priority: null,
                  renderRowItem: () => <span className="inline-block w-40">Wide item</span>,
                },
              ]
            : []),
          ...threadItems,
        ]}
      />
    </div>
  );
}

const rowItem = (id: string) => document.querySelector(`[data-composer-row-item="${id}"]`);

it("shows Tools after Agents and Collaboration and opens Context on its Tools tab", async () => {
  setup();
  await using screen = await render(<ToolsRow />);
  const trigger = screen.getByRole("button", { name: /^Tools \d+ off\./ });
  const open = screen.getByRole("status", { name: "Open quick look" });
  await expect.element(trigger).toBeVisible();
  expect(rowItem("tools")?.hasAttribute("data-in-menu")).toBe(false);
  expect(rowItem("agents")?.nextElementSibling).toBe(rowItem("collaboration"));
  expect(rowItem("collaboration")?.nextElementSibling).toBe(rowItem("tools"));
  expect(rowItem("details")).toBeNull();

  await userEvent.click(trigger);
  await expect.element(open).toHaveTextContent("context:Tools");
  await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(trigger);
  await expect.element(open).toHaveTextContent("none");
  // The wrench changes tools only through the quick look, so it lists nothing itself.
  expect(state.inventory).not.toHaveBeenCalled();
});

it("leaves whole into the thread menu, which shows its value and opens the same quick look", async () => {
  setup();
  await using screen = await render(<ToolsRow narrow />);
  await vi.waitFor(() => expect(rowItem("tools")?.hasAttribute("data-in-menu")).toBe(true));
  await userEvent.click(page.getByRole("button", { name: "Thread menu" }));
  const menuRow = page.getByRole("menuitem", { name: /Tools/ });
  await vi.waitFor(() => expect(menuRow.element().textContent).toMatch(/^Tools\d+ off$/));
  await userEvent.click(menuRow);
  await expect
    .element(screen.getByRole("status", { name: "Open quick look" }))
    .toHaveTextContent("context:Tools");
  await expect
    .element(screen.getByRole("status", { name: "Quick look opener" }))
    .toHaveTextContent("Thread menu");
  // ⋯ hands the keyboard to the quick look rather than taking it back as it closes.
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(document.activeElement).not.toBe(
    page.getByRole("button", { name: "Thread menu" }).element(),
  );
});

it.each([
  ["a thread off Claude", { providerInstanceId: "codex" }],
  ["a server without per-thread tools", { capability: false }],
] as const)("shows no Tools item for %s", async (_name, input) => {
  setup(input);
  await using _screen = await render(<ToolsRow narrow />);
  await expect.element(page.getByRole("button", { name: /Agents: 1 working/ })).toBeVisible();
  expect(rowItem("tools")).toBeNull();
  // With nothing in it, the thread menu stays hidden.
  expect(document.querySelector("[data-composer-row-menu]")?.hasAttribute("inert")).toBe(true);
});
