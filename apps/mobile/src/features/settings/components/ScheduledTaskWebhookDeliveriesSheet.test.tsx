import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ScheduledTaskId,
  ScheduledTaskWebhookDeliveryId,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskWebhookDelivery,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type ListResult = AsyncResult.AsyncResult<ScheduledTaskListWebhookDeliveriesResult, Error>;
type DetailResult = AsyncResult.AsyncResult<ScheduledTaskGetWebhookDeliveryResult, Error>;

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    canOperate: true,
    list: null as unknown as ListResult,
    details: new Map<string, DetailResult>(),
    listInputs: [] as unknown[],
    detailInputs: [] as unknown[],
    listAtom: null as unknown,
    detailAtoms: new Map<string, unknown>(),
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityHint,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    onPress: () => void;
  }) => (
    <button aria-label={accessibilityLabel} aria-description={accessibilityHint} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/FitSheet", () => ({ FitSheet: Children }));
vi.mock("../../../components/ui/Sheet", () => ({ Sheet: Children }));
vi.mock("../../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../../state/session", () => ({
  useEnvironmentScope: () => mocks.canOperate,
  readEnvironmentScope: () => mocks.canOperate,
}));
vi.mock("../../../state/server", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    serverEnvironment: {
      scheduledTaskWebhookDeliveries: (target: unknown) => {
        mocks.listInputs.push(target);
        return mocks.listAtom;
      },
      scheduledTaskWebhookDelivery: (target: { input: { deliveryId: string } }) => {
        mocks.detailInputs.push(target);
        const id = target.input.deliveryId;
        let atom = mocks.detailAtoms.get(id);
        if (!atom) {
          atom = Atom.make(() => mocks.details.get(id) ?? AsyncResult.initial(true)).pipe(
            Atom.keepAlive,
          );
          mocks.detailAtoms.set(id, atom);
        }
        return atom;
      },
    },
  };
});

import { appAtomRegistry } from "../../../state/atom-registry";
import { ScheduledTaskWebhookDeliveriesSheet } from "./ScheduledTaskWebhookDeliveriesSheet";

const environmentId = EnvironmentId.make("environment");
const taskId = ScheduledTaskId.make("task");

function delivery(
  id: string,
  overrides: Partial<ScheduledTaskWebhookDelivery> = {},
): ScheduledTaskWebhookDelivery {
  return {
    id: ScheduledTaskWebhookDeliveryId.make(id),
    taskId,
    receivedAt: "2026-11-02T10:00:00.000Z",
    method: "POST",
    contentType: "application/json",
    bodyBytes: 15,
    outcome: "accepted",
    signatureVerified: false,
    missingFields: [],
    error: null,
    query: "",
    headers: {},
    body: "",
    bodyTruncated: false,
    renderedPrompt: null,
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;

function render() {
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ScheduledTaskWebhookDeliveriesSheet
          environmentId={environmentId}
          task={{ id: taskId, title: "Webhook task" }}
          onClose={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
}

function button(label: string) {
  const element = Array.from(container.querySelectorAll("button")).find(
    (candidate) =>
      candidate.textContent === label || candidate.getAttribute("aria-label")?.startsWith(label),
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function expectEveryRead(inputs: readonly unknown[], expected: unknown) {
  expect(inputs).not.toHaveLength(0);
  for (const input of inputs) expect(input).toEqual(expected);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.canOperate = true;
  mocks.listInputs = [];
  mocks.detailInputs = [];
  mocks.details.clear();
  mocks.list = AsyncResult.success({
    deliveries: [
      delivery("ran", { missingFields: ["body.title"] }),
      delivery("window", { pendingWindow: true }),
      delivery("filtered", { outcome: "filtered", error: "headers.x-event did not match" }),
      delivery("future", { outcome: "queue_full" }),
      delivery("other-task", { taskId: ScheduledTaskId.make("other"), outcome: "duplicate" }),
    ],
  });
  mocks.listAtom = Atom.make(() => mocks.list);
  mocks.detailAtoms.clear();
});

afterEach(() => {
  act(() => root.unmount());
});

it("lists every outcome for this task and asks the server for outcomes it may not know", () => {
  render();
  expectEveryRead(mocks.listInputs, {
    environmentId,
    input: { id: taskId, acceptAnyOutcome: true },
  });
  const text = container.textContent;
  expect(text).toContain("Ran");
  expect(text).toContain("1 empty placeholder");
  expect(text).toContain("Opened window");
  expect(text).toContain("headers.x-event did not match");
  expect(text).toContain("queue full");
  expect(text).not.toContain("Duplicate");
  expect(button("Filtered,").getAttribute("aria-label")).toContain("headers.x-event did not match");
  expect(button("Ran,").getAttribute("aria-label")).toContain("1 empty placeholder");
  expect(button("Ran,").getAttribute("aria-description")).toBe("Show details");
});

it("opens a delivery's details in place and returns to the list", () => {
  mocks.details.set(
    "ran",
    AsyncResult.success({
      delivery: delivery("ran", {
        signatureVerified: true,
        missingFields: ["body.title"],
        renderedPrompt: "Review the opened change.",
        headers: { "content-type": "application/json", "x-signature": "[redacted]" },
        query: "source=example",
        body: '{"action":"opened"}',
        bodyTruncated: true,
      }),
    }),
  );
  render();
  act(() => button("Ran,").click());

  expectEveryRead(mocks.detailInputs, {
    environmentId,
    input: { id: taskId, deliveryId: "ran", acceptAnyOutcome: true },
  });
  const text = container.textContent;
  expect(text).toContain("Signature verified");
  expect(text).toContain("Prompt sent to the agentReview the opened change.");
  expect(text).toContain("Empty placeholders: body.title");
  expect(text).toContain("content-type: application/json\nx-signature: [redacted]");
  expect(text).toContain("Querysource=example");
  expect(text).toContain('Body (truncated){"action":"opened"}');
  expect(text).not.toContain("Opened window");

  act(() => button("Back").click());
  expect(container.textContent).toContain("Opened window");
  expect(container.textContent).not.toContain("Review the opened change.");
});

it("explains a pending coalesce window that has not started a run", () => {
  mocks.details.set(
    "window",
    AsyncResult.success({ delivery: delivery("window", { pendingWindow: true }) }),
  );
  render();
  act(() => button("Opened window,").click());
  expect(container.textContent).toContain(
    "Scheduled runRun scheduled when the window closes; no run started yet.",
  );
});

it("refreshes a cached detail when the list shows that the window dispatched", () => {
  const pending = delivery("window", { pendingWindow: true });
  mocks.details.set("window", AsyncResult.success({ delivery: pending }));
  render();
  act(() => button("Opened window,").click());
  expect(container.textContent).toContain("Scheduled run");
  act(() => button("Back").click());

  const ran = delivery("window", { renderedPrompt: "Review the example." });
  mocks.list = AsyncResult.success({ deliveries: [ran] });
  mocks.details.set("window", AsyncResult.success({ delivery: ran }));
  act(() => button("Refresh").click());
  act(() => button("Ran,").click());
  expect(container.textContent).toContain("Prompt sent to the agentReview the example.");
  expect(container.textContent).not.toContain("Opened window");

  mocks.details.set(
    "window",
    AsyncResult.success({ delivery: { ...ran, outcome: "dispatch_failed" } }),
  );
  act(() => button("Refresh").click());
  expect(container.textContent).toContain("Rendered promptReview the example.");
  expect(container.textContent).not.toContain("Prompt sent to the agent");
});

it("explains a delivery that produced no prompt or run without saying it was sent", () => {
  const paused = delivery("paused", { outcome: "disabled" });
  mocks.list = AsyncResult.success({ deliveries: [paused] });
  mocks.details.set("paused", AsyncResult.success({ delivery: paused }));
  render();
  act(() => button("Automation paused,").click());
  expect(container.textContent).toContain("No run was started for this request.");
  expect(container.textContent).not.toContain("Prompt sent to the agent");
});

it("does not show a detail response for a different delivery or task", () => {
  mocks.details.set(
    "ran",
    AsyncResult.success({
      delivery: delivery("ran", { taskId: ScheduledTaskId.make("other"), body: "other body" }),
    }),
  );
  render();
  act(() => button("Ran,").click());
  expect(container.textContent).toContain("This delivery is no longer available.");
  expect(container.textContent).not.toContain("other body");
});

it("retries a list that failed to load", () => {
  mocks.list = AsyncResult.failure(Cause.fail(new Error("Unknown method")));
  render();
  expect(container.textContent).toContain("Could not load deliveries: Unknown method");

  mocks.list = AsyncResult.success({ deliveries: [delivery("ran")] });
  act(() => button("Try again").click());
  expect(container.textContent).toContain("Ran");
  expect(container.textContent).not.toContain("Could not load deliveries");
});

it("offers a retry and a way back when a delivery cannot be loaded", () => {
  mocks.details.set(
    "ran",
    AsyncResult.failure(Cause.fail(new Error("Webhook delivery not found."))),
  );
  render();
  act(() => button("Ran,").click());
  expect(container.textContent).toContain(
    "Could not load this delivery: Webhook delivery not found.",
  );
  button("Try again");
  act(() => button("Back").click());
  expect(container.textContent).toContain("Opened window");
});

it("reads nothing without operate access", () => {
  mocks.canOperate = false;
  render();
  expect(mocks.listInputs).toEqual([]);
  expect(container.textContent).toContain(
    "Viewing deliveries needs permission to operate this environment.",
  );
});

it("does not read a detail when operate access changes before the row rerenders", () => {
  render();
  mocks.canOperate = false;
  act(() => button("Ran,").click());
  expect(mocks.detailInputs).toEqual([]);
});

it("hides loaded details as soon as operate access is lost", () => {
  mocks.details.set(
    "ran",
    AsyncResult.success({ delivery: delivery("ran", { body: "payload text" }) }),
  );
  render();
  act(() => button("Ran,").click());
  expect(container.textContent).toContain("payload text");

  mocks.canOperate = false;
  render();
  expect(container.textContent).not.toContain("payload text");
  expect(container.textContent).not.toContain("Opened window");
  expect(container.textContent).toContain("needs permission to operate");
});
