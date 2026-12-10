import {
  EnvironmentId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTaskSummary,
  type ScopedThreadRef,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

const harness = vi.hoisted(() => ({
  allowed: new Set<string>(),
  tasks: null as ReadonlyArray<unknown> | null,
  removed: [] as unknown[],
  threads: new Map<string, { title: string }>(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    atom === "threads" ? harness.threads : harness.allowed.has(atom),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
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
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: Children & { title: string }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../lib/clock", () => ({
  useNowMinuteMs: () => Date.parse("2026-12-09T12:00:00.000Z"),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data: atom === null || harness.tasks === null ? null : { tasks: harness.tasks },
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scheduledTaskSummariesLive: Object.assign(() => ({}), {
      permissionAtom: () => "summaries",
    }),
    deleteScheduledTask: { permissionAtom: () => "delete" },
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { environmentThreadIndexAtom: () => "threads" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (value: { input: unknown }) => {
    harness.removed.push(value.input);
    return { _tag: "Success", value: {} };
  },
}));

import { ThreadWakesRow } from "./ThreadWakesRow";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const inTwoHours = "2026-12-09T14:00:00.000Z";
const wake = (id: string, fields: Partial<ScheduledTaskSummary> = {}): ScheduledTaskSummary => ({
  id: ScheduledTaskId.make(id),
  title: id,
  threadId: threadRef.threadId,
  enabled: true,
  wake: true,
  schedule: { type: "once", runAt: inTwoHours },
  nextRunAt: inTwoHours,
  ...fields,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () => act(async () => root.render(<ThreadWakesRow threadRef={threadRef} />));
const button = (label: string) => {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (found === null) throw new Error(`Missing button ${label}`);
  return found;
};

beforeEach(() => {
  harness.allowed = new Set(["summaries", "delete"]);
  harness.tasks = null;
  harness.removed = [];
  harness.threads = new Map();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(async () => root.unmount()));

it("shows this thread's wakes as a count and the soonest one, and nothing without any", async () => {
  harness.tasks = [wake("Rule", { wake: undefined }), wake("Elsewhere", { threadId: null })];
  await render();
  expect(container.textContent).toBe("");

  harness.tasks = [...harness.tasks, wake("Check the deploy")];
  await render();
  expect(container.textContent).toBe("Wakein 2h");
  expect(button("Wake: Check the deploy (In 2h)")).toBeTruthy();

  harness.allowed = new Set(["delete"]);
  await render();
  expect(container.textContent).toBe("");
});

it("cancels a pending wake and dismisses a failed one from the sheet", async () => {
  harness.tasks = [
    wake("Check the deploy"),
    wake("Merge", { nextRunAt: null, wakeError: "Provider unavailable" }),
  ];
  await render();
  await act(async () => button("2 wakes: Check the deploy (In 2h), Merge (Failed)").click());
  expect(container.querySelector('section[aria-label="Wakes on this thread"]')).not.toBeNull();
  expect(container.textContent).toContain("Provider unavailable");

  await act(async () => button("Cancel wake: Check the deploy").click());
  await act(async () => button("Dismiss: Merge").click());
  expect(harness.removed).toEqual([{ id: "Check the deploy" }, { id: "Merge" }]);
});

it("leaves the actions off without permission to delete scheduled tasks", async () => {
  harness.allowed = new Set(["summaries"]);
  harness.tasks = [wake("Check the deploy")];
  await render();
  await act(async () => button("Wake: Check the deploy (In 2h)").click());
  expect(button("Cancel wake: Check the deploy").disabled).toBe(true);
});

it("closes the sheet when the last wake goes, so a later wake does not reopen it", async () => {
  harness.tasks = [wake("Check the deploy")];
  await render();
  await act(async () => button("Wake: Check the deploy (In 2h)").click());
  harness.tasks = [];
  await render();
  harness.tasks = [wake("Merge")];
  await render();
  expect(container.querySelector('section[aria-label="Wakes on this thread"]')).toBeNull();
});

it("names the thread a wake waits on, and falls back to its id when the thread is unknown", async () => {
  const waiting = wake("Follow up", {
    schedule: {
      type: "interval",
      everyMs: 60_000,
      wakeWhen: { type: "thread_finished", threadId: ThreadId.make("thread-2") },
    },
  });
  harness.tasks = [waiting];
  await render();
  const withoutTitle = container.innerHTML;
  expect(withoutTitle).not.toContain("Payments review");

  harness.threads = new Map([["thread-2", { title: "Payments review" }]]);
  await render();
  expect(container.innerHTML).toContain("Payments review");
});
