import { EnvironmentId, StatusSourcesError, type StatusSource } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  remove: vi.fn(),
  live: null as unknown,
  confirms: [] as Array<{
    title: string;
    message?: string;
    onConfirm: () => void;
    onCancel?: () => void;
  }>,
  alerts: [] as Array<[string, string | undefined]>,
}));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: (request: (typeof harness.confirms)[number]) => harness.confirms.push(request),
  alert: (title: string, message?: string) => harness.alerts.push([title, message]),
}));
vi.mock("../../state/status-sources", () => ({
  deleteStatusSource: {},
  readRemovableStatusSource: () => harness.live,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (value: unknown) => {
    try {
      return { _tag: "Success", value: await harness.remove(value) };
    } catch (cause) {
      return { _tag: "Failure", cause };
    }
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: ({ cause }: { cause: unknown }) => cause,
}));

import { useStatusSourceRemoval } from "./useStatusSourceRemoval";

const laptop = EnvironmentId.make("laptop");
const fixture: StatusSource = {
  config: {
    id: "fixture",
    name: "Fixture status",
    kind: "wing-status",
    icon: "activity",
    intervalSeconds: 60,
    timeoutSeconds: 10,
    snoozedUntil: null,
    target: "http://127.0.0.1:4791/",
    hasCredentials: false,
    shared: true,
  },
  latest: { source: "Fixture status", state: "ok", summary: "Fixture ok", items: [] },
  lastTransition: null,
};

beforeEach(() => {
  harness.remove.mockReset();
  harness.live = fixture;
  harness.confirms = [];
  harness.alerts = [];
});

async function mountRow() {
  const container = document.createElement("div");
  const root = createRoot(container);
  function Row() {
    const { removing, confirmRemove } = useStatusSourceRemoval(laptop, "Laptop", fixture);
    return (
      <button type="button" onClick={confirmRemove}>
        {removing ? "Removing…" : "Remove"}
      </button>
    );
  }
  await act(async () => root.render(<Row />));
  const button = container.querySelector("button")!;
  return {
    button,
    tap: () => act(async () => button.click()),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("names the check and environment and sends nothing when cancelled", async () => {
  await using row = await mountRow();
  await row.tap();
  expect(harness.confirms).toHaveLength(1);
  expect(harness.confirms[0]!.title).toBe("Remove Fixture status?");
  expect(harness.confirms[0]!.message).toContain("on Laptop");
  await act(async () => harness.confirms[0]!.onCancel?.());
  expect(harness.remove).not.toHaveBeenCalled();
  await row.tap();
  expect(harness.confirms).toHaveLength(2);
});

it("opens one dialog, consumes its confirmation once and waits for the live list", async () => {
  await using row = await mountRow();
  harness.remove.mockResolvedValue(undefined);
  await row.tap();
  await row.tap();
  expect(harness.confirms).toHaveLength(1);
  await act(async () => {
    harness.confirms[0]!.onConfirm();
    harness.confirms[0]!.onConfirm();
  });
  expect(harness.remove).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: { id: "fixture" },
  });
  expect(row.button.textContent).toBe("Removing…");
});

it("refuses without a request once the row is gone, mirrored or its host unavailable", async () => {
  await using row = await mountRow();
  await row.tap();
  harness.live = null;
  await act(async () => harness.confirms[0]!.onConfirm());
  expect(harness.remove).not.toHaveBeenCalled();
  expect(harness.alerts[0]![1]).toContain("no longer available to remove on Laptop");
  expect(row.button.textContent).toBe("Remove");
});

it("restores the row with neutral copy when the server refuses", async () => {
  await using row = await mountRow();
  harness.remove.mockRejectedValue(new StatusSourcesError({ operation: "persist" }));
  await row.tap();
  await act(async () => harness.confirms[0]!.onConfirm());
  expect(row.button.textContent).toBe("Remove");
  expect(harness.alerts).toEqual([["Check not removed", "Could not remove the check. Try again."]]);
  await row.tap();
  expect(harness.confirms).toHaveLength(2);
});
