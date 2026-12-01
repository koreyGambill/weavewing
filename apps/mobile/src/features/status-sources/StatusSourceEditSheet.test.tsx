import { EnvironmentId, StatusSourcesError, type StatusSource } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canEdit: true,
  hostReady: true,
  live: null as StatusSource | null,
  save: vi.fn(),
  permissionInputs: [] as Array<unknown>,
  closed: 0,
}));
vi.mock("react-native", () => ({ View: ({ children }: { children: ReactNode }) => children }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.canEdit }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      readOnly={!props.editable}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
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
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children: ReactNode; open?: boolean }) =>
    props.open === false ? <span>closed</span> : props.children,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <span role="alert">{message}</span>,
}));
vi.mock("../../state/status-sources", () => ({
  readRemovableStatusSource: () => (harness.hostReady ? harness.live : null),
  upsertStatusSource: {
    permissionAtom: (_environmentId: unknown, input: unknown) => {
      harness.permissionInputs.push(input);
      return {};
    },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (value: unknown) => {
    try {
      return { _tag: "Success", value: await harness.save(value) };
    } catch (cause) {
      return { _tag: "Failure", cause };
    }
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: ({ cause }: { cause: unknown }) => cause,
}));

import { StatusSourceEditSheet } from "./StatusSourceEditSheet";

const laptop = EnvironmentId.make("laptop");

function source(config: Partial<StatusSource["config"]> = {}): StatusSource {
  return {
    config: {
      id: "ci",
      name: "CI",
      kind: "http-health",
      icon: "activity",
      intervalSeconds: 60,
      timeoutSeconds: 10,
      snoozedUntil: null,
      target: "https://ci.example.com",
      hasCredentials: true,
      shared: true,
      ...config,
    },
    latest: { source: "CI", state: "ok", summary: "HTTP 200", items: [] },
    lastTransition: null,
  };
}

beforeEach(() => {
  harness.canEdit = true;
  harness.hostReady = true;
  harness.live = null;
  harness.save.mockReset();
  harness.permissionInputs = [];
  harness.closed = 0;
});

async function openSheet(initial: StatusSource) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (live: StatusSource | null) =>
    act(async () => {
      harness.live = live;
      root.render(
        <StatusSourceEditSheet
          environmentId={laptop}
          source={live}
          initialSource={initial}
          onClose={() => harness.closed++}
        />,
      );
    });
  await render(initial);
  const input = (label: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label)!;
  return {
    container,
    render,
    input,
    button,
    press: (label: string) => act(async () => button(label).click()),
    type: (label: string, value: string) =>
      act(async () => {
        const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("saves the edited name and timing while leaving live timeout, URL and header changes alone", async () => {
  await using sheet = await openSheet(source());
  harness.save.mockResolvedValue(source({ name: "Nightly" }));
  await sheet.type("Name", "Nightly");
  await sheet.type("Interval (seconds)", "300");
  await sheet.render(
    source({ timeoutSeconds: 20, target: "https://other.example.com/", hasCredentials: false }),
  );
  await sheet.press("Save");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: {
      id: "ci",
      name: "Nightly",
      kind: "http-health",
      icon: "activity",
      intervalSeconds: 300,
    },
  });
  expect(sheet.container.textContent).toBe("closed");
});

it("checks the command source's stricter permission and sends nothing without it", async () => {
  harness.canEdit = false;
  await using sheet = await openSheet(source({ kind: "command", target: "" }));
  expect(harness.permissionInputs).toContainEqual({ kind: "command" });
  await sheet.type("Name", "Renamed");
  expect(sheet.button("Save").disabled).toBe(true);
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("needs settings and terminal access");
});

it("stops saving once the source disappears from the page", async () => {
  await using sheet = await openSheet(source());
  await sheet.type("Name", "Renamed");
  await sheet.render(null);
  expect(sheet.button("Save").disabled).toBe(true);
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("no longer available");
});

it("rejects an out-of-range timeout without a request", async () => {
  await using sheet = await openSheet(source());
  await sheet.type("Timeout (seconds)", "90");
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("Use a timeout of 1 to 60 seconds.");
});

it("keeps the draft open with neutral copy when the server rejects the save", async () => {
  await using sheet = await openSheet(source());
  harness.save.mockRejectedValueOnce(new StatusSourcesError({ operation: "invalid-headers" }));
  await sheet.type("Name", "Renamed");
  await sheet.type("Request headers (JSON)", '{"X-Fixture-Token": "fake-token-a"}');
  await sheet.press("Save");
  expect(sheet.container.textContent).toContain("The server did not accept these headers.");
  harness.save.mockRejectedValueOnce(new Error("rejected fake-token-a for X-Fixture-Token"));
  await sheet.press("Save");
  expect(sheet.container.textContent).toContain("Could not save the check. Try again.");
  expect(sheet.container.querySelector('[role="alert"]')?.textContent).not.toContain("fake-token");
  expect(sheet.container.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe(
    "Renamed",
  );
  expect(harness.closed).toBe(0);
});

it("closes an untouched form without overwriting a live source update", async () => {
  await using sheet = await openSheet(source({ name: " CI " }));
  await sheet.render(source({ name: "Updated elsewhere", timeoutSeconds: 20 }));
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toBe("closed");
});

it("keeps a live rename when editing only the timing of a source with a padded name", async () => {
  await using sheet = await openSheet(source({ name: " CI " }));
  harness.save.mockResolvedValue(source({ name: "Updated elsewhere", intervalSeconds: 300 }));
  await sheet.type("Interval (seconds)", "300");
  await sheet.render(source({ name: "Updated elsewhere", timeoutSeconds: 20 }));
  await sheet.press("Save");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: {
      id: "ci",
      name: "Updated elsewhere",
      kind: "http-health",
      icon: "activity",
      intervalSeconds: 300,
    },
  });
});

it("offers no timing fields for a webhook source and no URL or headers for command or webhook", async () => {
  await using webhook = await openSheet(source({ kind: "webhook", target: "" }));
  expect(webhook.input("Interval (seconds)")).toBeNull();
  expect(webhook.input("Timeout (seconds)")).toBeNull();
  await using command = await openSheet(source({ kind: "command", target: "" }));
  for (const sheet of [webhook, command]) {
    expect(sheet.input("Replacement URL")).toBeNull();
    expect(sheet.input("Request headers (JSON)")).toBeNull();
  }
});

it("shows only the origin of a legacy URL and replaces URL and headers only when filled", async () => {
  await using sheet = await openSheet(
    source({
      target: "https://fixture-user:fixture-pass@status.example/fixture-path?token=sample#sample",
    }),
  );
  expect(sheet.input("Replacement URL")?.value).toBe("");
  expect(sheet.input("Request headers (JSON)")?.value).toBe("");
  expect(sheet.container.textContent).toContain("Current URL origin");
  expect(sheet.container.textContent).toContain("https://status.example/");
  expect(sheet.container.textContent).not.toMatch(
    /fixture-user|fixture-pass|fixture-path|token=|#sample/,
  );
  harness.save.mockResolvedValue(source());
  await sheet.type("Replacement URL", "http://127.0.0.1:8080/health-b");
  await sheet.type("Request headers (JSON)", '{"X-Fixture-Token": "fake-token-a"}');
  await sheet.press("Save");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: {
      id: "ci",
      name: "CI",
      kind: "http-health",
      icon: "activity",
      target: "http://127.0.0.1:8080/health-b",
      headers: { "X-Fixture-Token": "fake-token-a" },
    },
  });
});

it("clears saved headers with an empty object", async () => {
  await using sheet = await openSheet(source());
  harness.save.mockResolvedValue(source({ hasCredentials: false }));
  await sheet.type("Request headers (JSON)", "{}");
  await sheet.press("Save");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop,
    input: { id: "ci", name: "CI", kind: "http-health", icon: "activity", headers: {} },
  });
});

it("rejects malformed headers without a request or repeating them", async () => {
  await using sheet = await openSheet(source());
  await sheet.type("Request headers (JSON)", '{"X-Fixture-Token": "fake-token-a"');
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  const alert = sheet.container.querySelector('[role="alert"]')?.textContent;
  expect(alert).toBe("Headers must be a JSON object with string values.");
  expect(sheet.input("Request headers (JSON)")?.value).toBe('{"X-Fixture-Token": "fake-token-a"');
});

it("refuses to save once the server disconnects, keeping the draft", async () => {
  await using sheet = await openSheet(source());
  await sheet.type("Request headers (JSON)", "{}");
  harness.hostReady = false;
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("not connected or no longer allows status checks");
  expect(sheet.input("Request headers (JSON)")?.value).toBe("{}");
  expect(harness.closed).toBe(0);
});

it("refuses a replacement once the source changed kind while open", async () => {
  await using sheet = await openSheet(source());
  await sheet.type("Replacement URL", "http://127.0.0.1:8080/health-b");
  await sheet.render(source({ kind: "wing-status" }));
  await sheet.press("Save");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("This source changed type.");
});
