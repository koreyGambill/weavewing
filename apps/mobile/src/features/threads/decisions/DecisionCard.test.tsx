import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type Decision,
  type DecisionList,
  type ScopedThreadRef,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => {
  const command = (name: string) => ({ name, permissionAtom: () => name });
  return {
    commands: {
      confirm: command("confirm"),
      correct: command("correct"),
      discard: command("discard"),
      withdraw: command("withdraw"),
    },
    allowed: new Set<string>(),
    waitingCards: true as boolean | null,
    queried: [] as unknown[],
    data: null as unknown,
    calls: [] as Array<{ name: string; input: unknown }>,
    failure: null as Error | null,
    confirmDialogs: [] as Array<{ message?: string; onConfirm: () => void }>,
    alerts: [] as string[],
  };
});

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: { children?: ReactNode; onPress: () => void }) => (
    <div onClick={props.onPress}>{props.children}</div>
  ),
}));
vi.mock("../chatFormField", () => ({ useChatFormField: () => ({}) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (permission: string) => harness.allowed.has(permission),
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode }) => <span>{props.children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({
  alert: (title: string, message: string) => harness.alerts.push(`${title}: ${message}`),
  confirm: (request: { message?: string; onConfirm: () => void }) =>
    harness.confirmDialogs.push(request),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    title: string;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {props.actions.map((action) => (
        <button
          key={action.id}
          type="button"
          aria-label={`${props.title} → ${action.title}`}
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        />
      ))}
    </div>
  ),
}));
vi.mock("../../../state/decisions", () => ({
  decisionsList: () => ({}),
  decisionsConfirm: harness.commands.confirm,
  decisionsCorrect: harness.commands.correct,
  decisionsDiscard: harness.commands.discard,
  decisionsWithdraw: harness.commands.withdraw,
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => {
    harness.queried.push(atom);
    return { data: atom === null ? null : harness.data, error: null, refresh: () => {} };
  },
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.waitingCards,
}));
vi.mock("../../../state/session", () => ({
  useEnvironmentScope: () => harness.allowed.has("read"),
}));
vi.mock("../../../state/use-atom-command", async () => {
  const { Cause } = await import("effect");
  return {
    useAtomCommand: (command: { name: string }) => async (value: { input: unknown }) => {
      harness.calls.push({ name: command.name, input: value.input });
      return harness.failure === null
        ? { _tag: "Success", value: {} }
        : { _tag: "Failure", cause: Cause.fail(harness.failure) };
    },
  };
});

import { DecisionCard, SettledDecisionRow } from "./DecisionCard";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const projectScope = {
  kind: "project" as const,
  projectId: ProjectId.make("project-1"),
  label: "weavewing",
};
const awaiting: Decision = {
  id: "D-3",
  text: "Use pnpm for installs",
  condition: "only in this repo",
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId: threadRef.threadId, questionId: "Q2" },
  state: "awaiting",
  createdAt: "2026-12-09T12:00:00.000Z",
  updatedAt: "2026-12-09T12:00:00.000Z",
};
const list = (decision: Decision): DecisionList => ({
  decisions: [decision],
  scopes: [
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: projectScope, threadCount: 18 },
  ],
  replaced: [],
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () =>
  act(async () =>
    root.render(
      <DecisionCard
        threadRef={threadRef}
        decisionId="D-3"
        renderToolRow={() => <p>decision_record tool row</p>}
      />,
    ),
  );
const button = (label: string) => {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (found === null) throw new Error(`Missing button ${label}`);
  return found;
};
const press = (label: string) => act(async () => button(label).click());
const type = (label: string, value: string) =>
  act(async () => {
    const field = container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  harness.allowed = new Set(["read", "confirm", "correct", "discard", "withdraw"]);
  harness.data = list(awaiting);
  harness.waitingCards = true;
  harness.queried = [];
  harness.calls = [];
  harness.confirmDialogs = [];
  harness.alerts = [];
  harness.failure = null;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(async () => root.unmount()));

it("asks before a wider scope applies, and confirms with the scope the user accepted", async () => {
  await render();
  expect(container.textContent).toContain("only in this repo");

  await press("Applies to → Project weavewing · 18 threads");
  expect(harness.confirmDialogs.map((dialog) => dialog.message)).toEqual([
    "17 more threads, and threads created later, will receive this once you confirm it. Widen anyway?",
  ]);
  await press("Confirm D-3");
  expect(harness.calls).toEqual([
    { name: "confirm", input: { id: "D-3", scope: { kind: "thread" }, expiry: awaiting.expiry } },
  ]);

  await act(async () => harness.confirmDialogs[0]!.onConfirm());
  await press("Confirm D-3");
  expect(harness.calls.at(-1)).toEqual({
    name: "confirm",
    input: { id: "D-3", scope: projectScope, expiry: awaiting.expiry },
  });
});

it("saves the user's own wording and condition without invisible characters, leaving out a cleared condition", async () => {
  await render();
  await press("Edit D-3");
  expect(container.textContent).toContain("Condition");
  await type("Your wording for D-3", "\u200b ");
  expect(button("Save and confirm").disabled).toBe(true);
  await type("Your wording for D-3", "Use pnpm\u200b everywhere");
  await type("Your condition for D-3", " \u200b ");
  harness.allowed.delete("correct");
  await render();
  expect(button("Save and confirm").disabled).toBe(true);
  harness.allowed.add("correct");
  await render();
  await press("Save and confirm");
  expect(harness.calls).toEqual([
    {
      name: "correct",
      input: {
        id: "D-3",
        text: "Use pnpm everywhere",
        scope: { kind: "thread" },
        expiry: awaiting.expiry,
      },
    },
  ]);
});

it("offers each action only where the connection holds its permission", async () => {
  harness.allowed = new Set();
  await render();
  expect(container.textContent).toBe("");

  harness.allowed = new Set(["read", "discard"]);
  await render();
  expect(button("Confirm D-3").disabled).toBe(true);
  expect(button("Edit D-3").disabled).toBe(true);
  expect(button("Discard D-3").disabled).toBe(false);

  harness.data = list({ ...awaiting, state: "confirmed" });
  await render();
  expect(container.textContent).toContain("Your condition: “only in this repo”");
  expect(() => button("Withdraw D-3")).toThrow("Missing button");

  harness.allowed = new Set(["read", "withdraw"]);
  await render();
  expect(() => button("Edit D-3")).toThrow("Missing button");
  await press("Withdraw D-3");
  expect(harness.calls).toEqual([{ name: "withdraw", input: { id: "D-3" } }]);
});

it("offers End now instead of Withdraw on a confirmed decision with an end date", async () => {
  harness.allowed = new Set(["read", "withdraw"]);
  harness.data = list({
    ...awaiting,
    state: "confirmed",
    expiry: { kind: "date", at: "2030-01-01T00:00:00.000Z" },
  });
  await render();
  expect(() => button("Withdraw D-3")).toThrow("Missing button");
  await press("End now D-3");
  expect(harness.calls).toEqual([{ name: "withdraw", input: { id: "D-3" } }]);
});

it("shows the raw tool row and reads no decisions while waiting cards are off", async () => {
  harness.waitingCards = false;
  await render();
  expect(container.textContent).toBe("decision_record tool row");
  expect(harness.queried.every((atom) => atom === null)).toBe(true);
});

it("edits a confirmed decision beside Withdraw, sending what the user saw, and Cancel writes nothing", async () => {
  const confirmed: Decision = { ...awaiting, state: "confirmed" };
  harness.data = list(confirmed);
  await render();
  await press("Edit D-3");
  expect(button("Save edit").disabled).toBe(true);
  await type("Your wording for D-3", "Use pnpm everywhere");
  await press("Cancel");
  expect(() => button("Save edit")).toThrow("Missing button");
  expect(harness.calls).toEqual([]);

  await press("Edit D-3");
  await type("Your wording for D-3", "Use pnpm everywhere");
  await type("Your condition for D-3", "");
  // A newer read does not move the edit onto a decision the user never saw.
  harness.data = list({ ...confirmed, updatedAt: "2026-12-10T08:00:00.000Z" });
  await render();
  await press("Save edit");
  expect(harness.calls).toEqual([
    {
      name: "correct",
      input: {
        id: "D-3",
        text: "Use pnpm everywhere",
        confirmed: { threadId: threadRef.threadId, updatedAt: confirmed.updatedAt },
      },
    },
  ]);
  expect(() => button("Save edit")).toThrow("Missing button");
});

it("keeps the draft and says why when the server refuses an edit", async () => {
  harness.data = list({ ...awaiting, state: "confirmed" });
  await render();
  await press("Edit D-3");
  await type("Your wording for D-3", "Use pnpm everywhere");
  harness.failure = new Error("The decision changed.");
  await press("Save edit");
  expect(harness.alerts).toEqual(["Could not edit decision: The decision changed."]);
  expect(button("Save edit").disabled).toBe(false);
  expect(
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your wording for D-3"]')
      ?.value,
  ).toBe("Use pnpm everywhere");
});

it("follows edits to the current decision, which can be edited again and withdrawn", async () => {
  const later = "2026-12-10T09:00:00.000Z";
  harness.data = {
    ...list({ ...awaiting, state: "replaced", replacedBy: "D-4" }),
    decisions: [
      { ...awaiting, state: "replaced", replacedBy: "D-4" },
      {
        ...awaiting,
        id: "D-4",
        text: "Use pnpm here",
        state: "replaced",
        replaces: "D-3",
        replacedBy: "D-5",
      },
      {
        ...awaiting,
        id: "D-5",
        text: "Use pnpm everywhere",
        state: "confirmed",
        replaces: "D-4",
        updatedAt: later,
      },
    ],
  };
  await render();
  expect(container.textContent).toContain("Use pnpm everywhere");
  expect(container.textContent).toContain("Current version of D-3");
  expect(() => button("Edit D-3")).toThrow("Missing button");

  await press("Edit D-5");
  await type("Your wording for D-5", "Use pnpm in every repo");
  await press("Save edit");
  await press("Withdraw D-5");
  expect(harness.calls).toEqual([
    {
      name: "correct",
      input: {
        id: "D-5",
        text: "Use pnpm in every repo",
        condition: "only in this repo",
        confirmed: { threadId: threadRef.threadId, updatedAt: later },
      },
    },
    { name: "withdraw", input: { id: "D-5" } },
  ]);
});

it("stops at a replacement that loops back or is not listed", async () => {
  harness.data = {
    ...list(awaiting),
    decisions: [
      { ...awaiting, state: "replaced", replacedBy: "D-4" },
      { ...awaiting, id: "D-4", text: "Use pnpm here", state: "replaced", replacedBy: "D-3" },
    ],
  };
  await render();
  expect(container.textContent).toContain("Use pnpm here");
  expect(container.textContent).toContain("Replaced by D-3 · Current version of D-3");

  harness.data = list({ ...awaiting, state: "replaced", replacedBy: "D-9" });
  await render();
  expect(container.textContent).toContain("Replaced by D-9");
  expect(container.textContent).not.toContain("Current version");
});

it("names another thread's decision in force here and offers neither Edit nor Withdraw on it", async () => {
  const inherited: Decision = { ...awaiting, state: "confirmed" };
  await act(async () =>
    root.render(
      <SettledDecisionRow
        decision={inherited}
        recordedAs={undefined}
        inheritedFrom="Planning"
        threadRef={threadRef}
        onChanged={() => {}}
      />,
    ),
  );
  expect(container.textContent).toContain("From Planning");
  expect(() => button("Edit D-3")).toThrow("Missing button");
  expect(() => button("Withdraw D-3")).toThrow("Missing button");
});
