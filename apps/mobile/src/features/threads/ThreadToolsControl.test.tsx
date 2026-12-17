import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ThreadMcpServer,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentQueryView } from "../../state/query";
import type { ThreadToolsThread } from "./ThreadToolsControl";

type SendResult =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly cause: unknown };

const harness = vi.hoisted(() => ({
  canChange: true,
  canList: true,
  inventory: null as EnvironmentQueryView<{ servers: ReadonlyArray<ThreadMcpServer> }> | null,
  inventoryReads: [] as Array<unknown>,
  send: vi.fn(),
}));
vi.mock("react-native", () => ({ View: ({ children }: { children: ReactNode }) => children }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "change" ? harness.canChange : harness.canList),
}));
vi.mock("../../components/ComposerToolbar", () => ({
  ComposerInlineControl: (props: {
    accessibilityLabel: string;
    emphasized: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      data-emphasized={props.emphasized}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void; disabled?: boolean }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) => (
    <>
      {children}
      {footer}
    </>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/ListToggleRow", () => ({
  ListToggleRow: (props: {
    label: string;
    description?: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (on: boolean) => void;
  }) => (
    <label>
      <input
        type="checkbox"
        aria-label={props.label}
        checked={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onValueChange(event.target.checked)}
      />
      {props.description}
    </label>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="status">{message}</p>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => (
    <div role="dialog">
      <button type="button" onClick={onClose}>
        Close sheet
      </button>
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: ReadonlyArray<{ value: string; label: string }>;
    selected: string;
    onSelect: (value: string) => void;
  }) => (
    <div role="tablist">
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === props.selected}
          onClick={() => props.onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    setThreadToolOverrides: { permissionAtom: () => "change" },
    threadMcpServers: Object.assign(
      (target: unknown) => {
        harness.inventoryReads.push(target);
        return "inventory";
      },
      { permissionAtom: () => "list" },
    ),
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null
      ? { data: null, error: null, refresh: () => {} }
      : (harness.inventory ?? { data: null, error: null, refresh: () => {} }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => (target: unknown) => harness.send(target),
}));
vi.mock("@weave/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: ({ cause }: { cause: unknown }) => cause,
}));

import { useState } from "react";
import {
  ThreadToolsControl,
  useContextQuickLookTab,
  type ContextQuickLookTab,
} from "./ThreadToolsControl";

const environmentId = EnvironmentId.make("sample-environment");
const claude = ProviderInstanceId.make("claudeAgent");
const provider = {
  omittedBuiltinTools: ["Task", "ScheduleWakeup"],
  claudeAiConnectors: "off",
  onRequestMcpServers: "",
} as const;

function thread(id: string, overrides: Partial<ThreadToolsThread> = {}): ThreadToolsThread {
  return {
    id: ThreadId.make(id),
    providerInstanceId: claude,
    runtime: { status: "completed" },
    pendingBackgroundTasks: [],
    ...overrides,
  };
}

function inventory(servers: ReadonlyArray<ThreadMcpServer>) {
  const refresh = vi.fn();
  harness.inventory = {
    data: { servers },
    dataUpdatedAt: 0,
    successResult: null,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh,
  };
  return refresh;
}

async function mount(initial: ThreadToolsThread) {
  harness.canChange = true;
  harness.canList = true;
  harness.inventory = null;
  harness.inventoryReads = [];
  harness.send.mockReset();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (value: ThreadToolsThread, canOperate = true) =>
    act(async () =>
      root.render(
        <ThreadToolsControl
          size="regular"
          environmentId={environmentId}
          thread={value}
          provider={provider}
          canOperate={canOperate}
        />,
      ),
    );
  await render(initial);
  const query = (selector: string) => container.querySelector<HTMLElement>(selector);
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label);
  const trigger = () => query("button[aria-label^='Tools']")!;
  return {
    container,
    render,
    trigger,
    button,
    toggle: (label: string) => act(async () => query(`input[aria-label='${label}']`)!.click()),
    switchOn: (label: string) => query(`input[aria-label='${label}']`) as HTMLInputElement | null,
    open: () => act(async () => trigger().click()),
    press: (label: string) => act(async () => button(label)!.click()),
    unmount: () => act(async () => root.unmount()),
  };
}

it("stages switches and sends them only through Reload session", async () => {
  const view = await mount(thread("stage"));
  await view.open();
  await view.toggle("Task (Agent)");
  expect(harness.send).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain("1 switched on, about +3,300 tokens");
  expect(view.trigger().getAttribute("aria-label")).toContain("changes not applied");

  harness.send.mockResolvedValue({ _tag: "Success", value: {} } satisfies SendResult);
  await view.press("Reload session");
  expect(harness.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: ThreadId.make("stage"),
      toolOverrides: {
        enabledBuiltinTools: ["Task"],
        claudeAiConnectors: "default",
        omittedMcpServers: [],
      },
    },
  });
  expect(view.container.textContent).toContain("Tools changed: Task (Agent) on.");
  await view.unmount();
});

it("keeps staged switches across a reopen and resets them on another thread or provider", async () => {
  const view = await mount(thread("first"));
  await view.open();
  await view.toggle("ScheduleWakeup");
  await view.press("Close sheet");
  expect(view.switchOn("ScheduleWakeup")).toBeNull();
  expect(view.trigger().dataset.emphasized).toBe("true");
  await view.open();
  expect(view.switchOn("ScheduleWakeup")?.checked).toBe(true);

  await view.render(thread("second"));
  expect(view.switchOn("ScheduleWakeup")?.checked).toBe(false);
  expect(view.trigger().getAttribute("aria-label")).not.toContain("changes not applied");
  await view.render(thread("first"));
  expect(view.switchOn("ScheduleWakeup")?.checked).toBe(false);

  await view.toggle("ScheduleWakeup");
  await view.render(
    thread("first", { providerInstanceId: ProviderInstanceId.make("claude-work") }),
  );
  expect(view.switchOn("ScheduleWakeup")?.checked).toBe(false);
  await view.unmount();
});

it("sends a double tap once and keeps the switches after a failure for a retry", async () => {
  const view = await mount(thread("retry"));
  await view.open();
  await view.toggle("Task (Agent)");
  const pending = Promise.withResolvers<SendResult>();
  harness.send.mockReturnValueOnce(pending.promise);
  await act(async () => {
    view.button("Reload session")!.click();
    view.button("Reload session")!.click();
  });
  expect(harness.send).toHaveBeenCalledTimes(1);
  expect(view.switchOn("Task (Agent)")?.disabled).toBe(true);

  await act(async () =>
    pending.resolve({ _tag: "Failure", cause: new Error("The session could not reload.") }),
  );
  expect(view.container.textContent).toContain("The session could not reload.");
  expect(view.switchOn("Task (Agent)")?.checked).toBe(true);

  harness.send.mockResolvedValueOnce({ _tag: "Success", value: {} } satisfies SendResult);
  await view.press("Try reload again");
  expect(harness.send).toHaveBeenCalledTimes(2);
  expect(view.container.textContent).toContain("Tools changed: Task (Agent) on.");
  await view.unmount();
});

it("ignores a late answer for the thread the user left", async () => {
  const view = await mount(thread("left"));
  await view.open();
  await view.toggle("Task (Agent)");
  const pending = Promise.withResolvers<SendResult>();
  harness.send.mockReturnValueOnce(pending.promise);
  await view.press("Reload session");

  await view.render(thread("current"));
  await view.toggle("ScheduleWakeup");
  await act(async () => pending.resolve({ _tag: "Success", value: {} }));
  expect(view.switchOn("ScheduleWakeup")?.checked).toBe(true);
  expect(view.container.textContent).not.toContain("Tools changed");
  expect(view.button("Reload session")?.disabled).toBe(false);
  await view.unmount();
});

it("blocks the reload during a running turn or background work, and without access", async () => {
  const view = await mount(thread("blocked", { runtime: { status: "running" } }));
  await view.open();
  expect(view.container.textContent).toContain("A turn is running.");
  expect(view.button("Reload session")?.disabled).toBe(true);

  await view.render(thread("blocked", { pendingBackgroundTasks: [{}] }));
  expect(view.container.textContent).toContain("running background agents or commands");
  expect(view.button("Reload session")?.disabled).toBe(true);

  harness.canChange = false;
  await view.render(thread("blocked"));
  expect(view.container.textContent).toContain("Your access can't change this thread's tools.");
  expect(view.button("Reload session")?.disabled).toBe(true);

  harness.canChange = true;
  await view.render(thread("blocked"), false);
  expect(view.button("Reload session")?.disabled).toBe(true);
  await view.unmount();
});

it("lists MCP servers and connectors for the open thread, with each inventory state", async () => {
  const view = await mount(thread("inventory"));
  harness.canList = false;
  await view.open();
  expect(view.container.textContent).toContain("Your access can't list this thread's MCP servers.");
  expect(harness.inventoryReads).toHaveLength(0);

  harness.canList = true;
  await view.render(thread("inventory"));
  expect(view.container.textContent).toContain("Loading MCP servers…");
  expect(harness.inventoryReads.at(-1)).toEqual({
    environmentId,
    input: { threadId: ThreadId.make("inventory") },
  });

  const refresh = vi.fn();
  harness.inventory = {
    data: null,
    dataUpdatedAt: 0,
    successResult: null,
    error: "Unreachable.",
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh,
  };
  await view.render(thread("inventory"));
  expect(view.container.textContent).toContain("Could not list this thread's MCP servers.");
  await view.press("Retry");
  expect(refresh).toHaveBeenCalled();

  inventory([
    { name: "sample-docs", connector: false, status: "connected", active: true },
    { name: "sample-search", connector: false, status: "pending", active: false },
    { name: "Sample Calendar", connector: true, status: "connected", active: true },
  ]);
  await view.render(thread("inventory"));
  expect(view.container.textContent).toContain("Not loaded in this session");
  expect(view.switchOn("Sample Calendar")?.checked).toBe(false);

  await view.toggle("Sample Calendar");
  expect(view.switchOn("claude.ai connectors")?.checked).toBe(true);
  await view.toggle("sample-docs");
  expect(view.container.textContent).toContain("1 switched on, 1 MCP server off");
  await view.unmount();
});

it("waits for MCP inventory before clearing only the individual connector exclusions", async () => {
  const current = thread("connector-reset", {
    toolOverrides: {
      enabledBuiltinTools: [],
      claudeAiConnectors: "on",
      omittedMcpServers: ["sample-docs", "Sample Calendar"],
    },
  });
  const view = await mount(current);
  await view.open();
  await view.toggle("claude.ai connectors");
  expect(view.switchOn("claude.ai connectors")?.checked).toBe(true);
  await view.toggle("Task (Agent)");
  expect(view.switchOn("Task (Agent)")?.checked).toBe(true);

  inventory([
    { name: "sample-docs", connector: false, status: "connected", active: true },
    { name: "Sample Calendar", connector: true, status: "connected", active: true },
  ]);
  await view.render(current);
  await view.toggle("claude.ai connectors");
  expect(view.switchOn("claude.ai connectors")?.checked).toBe(false);

  harness.send.mockResolvedValue({ _tag: "Success", value: {} } satisfies SendResult);
  await view.press("Reload session");
  expect(harness.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: current.id,
      toolOverrides: {
        enabledBuiltinTools: ["Task"],
        claudeAiConnectors: "default",
        omittedMcpServers: ["sample-docs"],
      },
    },
  });
  await view.unmount();
});

it("opens the Context quick look on Tools and keeps staged switches across its Usage tab", async () => {
  harness.canChange = true;
  harness.canList = true;
  harness.inventory = null;
  harness.send.mockReset();
  const container = document.createElement("div");
  const root = createRoot(container);
  function Composer() {
    const [tab, setTab] = useState<ContextQuickLookTab | null>(null);
    return (
      <>
        <button type="button" onClick={() => setTab("usage")}>
          Context meter
        </button>
        <ThreadToolsControl
          size="regular"
          environmentId={environmentId}
          thread={thread("look")}
          provider={provider}
          canOperate
          look={{ tab, onTab: setTab, usage: <p>Usage body</p> }}
        />
      </>
    );
  }
  await act(async () => root.render(<Composer />));
  const press = (selector: string, text?: string) =>
    act(async () =>
      Array.from(container.querySelectorAll<HTMLElement>(selector))
        .find((node) => text === undefined || node.textContent === text)!
        .click(),
    );
  const selectedTab = () =>
    container.querySelector("[role='tab'][aria-selected='true']")?.textContent;

  await press("button[aria-label^='Tools']");
  expect(selectedTab()).toBe("Tools");
  await press("input[aria-label='ScheduleWakeup']");
  await press("[role='tab']", "Usage");
  expect(container.textContent).toContain("Usage body");
  expect(container.querySelector("input[aria-label='ScheduleWakeup']")).toBeNull();
  await press("[role='tab']", "Tools");
  expect(
    container.querySelector<HTMLInputElement>("input[aria-label='ScheduleWakeup']")?.checked,
  ).toBe(true);
  await press("button", "Close sheet");
  expect(container.querySelector("[role='dialog']")).toBeNull();
  await press("button", "Context meter");
  expect(selectedTab()).toBe("Usage");
  expect(harness.send).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

it("keeps the Context tabs and a dropped connectors warning across Usage and Tools", async () => {
  harness.canChange = true;
  harness.canList = true;
  harness.send.mockReset();
  inventory([{ name: "Sample Calendar", connector: true, status: "connected", active: true }]);
  const container = document.createElement("div");
  const root = createRoot(container);
  let current = thread("look", {
    toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors: "on", omittedMcpServers: [] },
  });
  function Composer() {
    const [tab, setTab] = useState<ContextQuickLookTab | null>("tools");
    return (
      <ThreadToolsControl
        size="regular"
        environmentId={environmentId}
        thread={current}
        provider={provider}
        canOperate
        look={{ tab, onTab: setTab, usage: <p>Usage body</p> }}
      />
    );
  }
  await act(async () => root.render(<Composer />));
  const press = (selector: string, text?: string) =>
    act(async () =>
      Array.from(container.querySelectorAll<HTMLElement>(selector))
        .find((node) => text === undefined || node.textContent === text)!
        .click(),
    );
  const tabs = container.querySelector("[role='tablist']");
  await press("input[aria-label='Sample Calendar']");
  await press("input[aria-label='claude.ai connectors']");
  expect(container.textContent).toContain("Connectors off, individual choices reset");
  await press("[role='tab']", "Usage");
  expect(container.textContent).toContain("Usage body");
  expect(container.querySelector("[role='tablist']")).toBe(tabs);
  await press("[role='tab']", "Tools");
  expect(container.querySelector("[role='tablist']")).toBe(tabs);
  expect(container.textContent).toContain("Connectors off, individual choices reset");
  harness.send.mockResolvedValueOnce({ _tag: "Success", value: {} } satisfies SendResult);
  await press("button", "Reload session");
  expect(harness.send).toHaveBeenCalledOnce();
  current = thread("look", {
    toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors: "off", omittedMcpServers: [] },
  });
  await act(async () => root.render(<Composer />));
  expect(container.textContent).not.toContain("Connectors off, individual choices reset");
  await act(async () => root.unmount());
});

it("closes the Context quick look for another thread or once tools go away, without reopening", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  function Composer(props: { readonly owner: string | null }) {
    const [tab, setTab] = useContextQuickLookTab(props.owner);
    return (
      <>
        <button type="button" onClick={() => setTab("usage")}>
          Context meter
        </button>
        {tab === null ? null : <p role="dialog">{tab}</p>}
      </>
    );
  }
  const render = (owner: string | null) => act(async () => root.render(<Composer owner={owner} />));
  const open = () =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((node) => node.textContent === "Context meter")!
        .click(),
    );
  const shown = () => container.querySelector("[role='dialog']") !== null;
  await render("thread-a");
  await open();
  expect(shown()).toBe(true);
  await render("thread-b");
  expect(shown()).toBe(false);
  await render("thread-a");
  expect(shown()).toBe(false);
  await open();
  await render(null);
  expect(shown()).toBe(false);
  await render("thread-a");
  expect(shown()).toBe(false);
  await act(async () => root.unmount());
});
