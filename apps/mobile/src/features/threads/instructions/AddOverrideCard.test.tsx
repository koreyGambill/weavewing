import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  ThreadRecordError,
  type DecisionScopeOption,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canAdd: true,
  add: vi.fn(async (_request: unknown): Promise<unknown> => ({ _tag: "Success", value: {} })),
  confirm: vi.fn((request: { onConfirm: () => void }) => request.onConfirm()),
  titles: new Map<string, string>(),
}));

vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
  }) => <section aria-label={accessibilityLabel}>{children}</section>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.canAdd }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children: ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      disabled={props.editable === false}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    accessibilityLabel: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <input
      type="checkbox"
      aria-label={props.accessibilityLabel}
      checked={props.value}
      onChange={(event) => props.onValueChange(event.target.checked)}
    />
  ),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({
  confirm: (request: { onConfirm: () => void }) => harness.confirm(request),
}));
vi.mock("../../../lib/uuid", () => ({ uuidv4: () => "00000000-0000-4000-8000-000000000077" }));
vi.mock("../../../state/entities", () => ({
  useThreadShell: (ref: { threadId: string }) => {
    const title = harness.titles.get(ref.threadId);
    return title === undefined ? null : { title };
  },
}));
vi.mock("../../../state/thread-record", () => ({
  threadRecordAdd: { permissionAtom: () => null },
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => harness.add }));
vi.mock("../decisions/DecisionCard", () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldMenu: (props: {
    label: string;
    selected: string;
    choices: ReadonlyArray<{ id: string; title: string }>;
    onChoose: (id: string) => void;
  }) => (
    <select
      aria-label={props.label}
      value={props.selected}
      onChange={(event) => props.onChoose(event.target.value)}
    >
      {props.choices.map(({ id, title }) => (
        <option key={id} value={id}>
          {title}
        </option>
      ))}
    </select>
  ),
}));

import { AddOverrideCard } from "./AddOverrideCard";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
const project = { kind: "project", projectId: ProjectId.make("p1"), label: "Checkout" } as const;
const scopes: DecisionScopeOption[] = [
  { scope: { kind: "thread" }, threadCount: 1 },
  { scope: project, threadCount: 4 },
];

const savedEntry = (fields: Record<string, unknown> = {}) => ({
  kind: "decision",
  label: "Skip the slow suite.",
  text: "Skip the slow suite.",
  appliesTo: "Test runs",
  until: "2026-12-23T00:00:00.000Z",
  id: "00000000-0000-4000-8000-000000000077",
  threadId: threadRef.threadId,
  revision: 1,
  position: 1,
  author: "user",
  writtenAt: "2026-12-16T00:00:00.000Z",
  state: "active",
  ...fields,
});

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onAdded = vi.fn();
  const onClose = vi.fn();
  const onReachChanged = vi.fn();
  const draw = (scopes: DecisionScopeOption[]) =>
    act(async () =>
      root.render(
        <AddOverrideCard
          threadRef={threadRef}
          scopes={scopes}
          onAdded={onAdded}
          onReachChanged={onReachChanged}
          onClose={onClose}
        />,
      ),
    );
  await draw(scopes);
  return {
    draw,
    container,
    onAdded,
    onClose,
    onReachChanged,
    unmount: () => act(async () => root.unmount()),
  };
}

const field = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLInputElement & HTMLSelectElement>(`[aria-label="${name}"]`)!;
const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;

async function type(container: HTMLElement, name: string, value: string) {
  await act(async () => {
    const input = field(container, name);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function fill(container: HTMLElement) {
  await type(container, "Override", "Skip the slow suite.");
  await type(container, "Covers", "Test runs");
}

const press = (container: HTMLElement, text: string) =>
  act(async () => button(container, text).click());

afterEach(() => {
  document.body.replaceChildren();
  harness.canAdd = true;
  harness.add.mockReset();
  harness.confirm.mockClear();
  harness.titles.clear();
});

it("adds a dated override for this thread and closes when there is nothing more to say", async () => {
  harness.add.mockResolvedValue({ _tag: "Success", value: savedEntry() });
  const { container, onAdded, onClose, unmount } = await render();
  expect(button(container, "Add override").disabled).toBe(true);
  await fill(container);
  await press(container, "Add override");

  expect(harness.add).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      id: "00000000-0000-4000-8000-000000000077",
      entry: {
        kind: "decision",
        label: "Skip the slow suite.",
        text: "Skip the slow suite.",
        appliesTo: "Test runs",
        until: expect.stringMatching(/Z$/),
      },
    },
  });
  expect(onAdded).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  await unmount();
});

it("asks before widening and sends the reach accepted with the immediate send", async () => {
  harness.titles.set("chat", "Checkout fixes");
  harness.titles.set("other", "Refund flow");
  harness.add.mockResolvedValue({
    _tag: "Success",
    value: savedEntry({
      scope: project,
      immediateDelivery: {
        threads: [
          { threadId: "chat", outcome: "steered" },
          { threadId: "other", outcome: "turn_ended" },
        ],
      },
    }),
  });
  const { container, onClose, unmount } = await render();
  await fill(container);
  await act(async () => {
    const select = field(container, "Applies to");
    select.value = "project:p1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(harness.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ confirmText: "Widen to Project Checkout" }),
  );
  await act(async () => field(container, "Send to affected threads immediately").click());
  expect(container.textContent).toContain("They keep working and are not interrupted.");
  await press(container, "Add override");

  expect(harness.add).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        scope: project,
        widening: { threadCount: 4 },
        sendImmediately: true,
      }),
    }),
  );
  const report = container.querySelector('[aria-label="Override added"]')!;
  expect(report.textContent).toContain(
    "Sent to 1 of 2 running agents without stopping them. Every thread it reaches also gets it on its next turn.",
  );
  expect(report.textContent).toContain("Checkout fixes");
  expect(report.textContent).toContain("Refund flow");
  expect(report.textContent).toContain("Its turn ended first, so it gets this on its next turn.");
  expect(onClose).not.toHaveBeenCalled();
  await press(container, "Done");
  expect(onClose).toHaveBeenCalledOnce();
  await unmount();
});

it("reports a server that saved a wider override for this thread only", async () => {
  harness.add.mockResolvedValue({ _tag: "Success", value: savedEntry() });
  const { container, unmount } = await render();
  await fill(container);
  await act(async () => {
    const select = field(container, "Applies to");
    select.value = "project:p1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await press(container, "Add override");

  expect(container.textContent).toContain("This server saved it for this thread only");
  await unmount();
});

it("lets the user cancel when the selected project reaches more threads", async () => {
  const { container, draw, unmount } = await render();
  await fill(container);
  await act(async () => {
    const select = field(container, "Applies to");
    select.value = "project:p1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await draw([
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: project, threadCount: 5 },
  ]);
  harness.confirm.mockImplementationOnce(() => {});
  await press(container, "Add override");
  expect(harness.confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ cancelText: "Cancel" }),
  );
  expect(harness.add).not.toHaveBeenCalled();
  await unmount();
});

it("retries a lost reply with the same entry id, and asks for the reach again when it changed", async () => {
  harness.add
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(new Error("closed")) })
    .mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new ThreadRecordError({ code: "widen" })),
    });
  const { container, onReachChanged, unmount } = await render();
  await fill(container);
  await press(container, "Add override");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The connection failed before the server answered, so the override may already be added. Trying again won’t add it twice.",
  );
  await press(container, "Add override");

  const ids = harness.add.mock.calls.map(
    ([request]) => (request as { input: { id: string } }).input.id,
  );
  expect(ids).toEqual([ids[0], ids[0]]);
  expect(onReachChanged).toHaveBeenCalledOnce();
  expect(field(container, "Applies to").value).toBe("thread");
  await unmount();
});

it("keeps every field read-only without permission to add", async () => {
  harness.canAdd = false;
  const { container, unmount } = await render();
  expect(field(container, "Override").disabled).toBe(true);
  expect(button(container, "Add override").disabled).toBe(true);
  await unmount();
});
