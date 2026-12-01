import { EnvironmentId, StatusSourcesError, type StatusSource } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canEdit: true,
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
  harness.save.mockReset();
  harness.permissionInputs = [];
  harness.closed = 0;
});

async function openSheet(initial: StatusSource) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (live: StatusSource | null) =>
    act(async () =>
      root.render(
        <StatusSourceEditSheet
          environmentId={laptop}
          source={live}
          initialSource={initial}
          onClose={() => harness.closed++}
        />,
      ),
    );
  await render(initial);
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label)!;
  return {
    container,
    render,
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

it("saves the edited name and timing while leaving a live change to the timeout alone", async () => {
  await using sheet = await openSheet(source());
  harness.save.mockResolvedValue(source({ name: "Nightly" }));
  await sheet.type("Name", "Nightly");
  await sheet.type("Interval (seconds)", "300");
  await sheet.render(source({ timeoutSeconds: 20 }));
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

it("keeps the draft open with the reason when the server rejects the save", async () => {
  await using sheet = await openSheet(source());
  harness.save.mockRejectedValue(new StatusSourcesError({ operation: "source-not-found" }));
  await sheet.type("Name", "Renamed");
  await sheet.press("Save");
  expect(sheet.container.textContent).toContain("This source was removed on the server.");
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

it("offers no timing fields for a webhook source", async () => {
  await using sheet = await openSheet(source({ kind: "webhook", target: "" }));
  expect(sheet.container.querySelector('input[aria-label="Interval (seconds)"]')).toBeNull();
  expect(sheet.container.querySelector('input[aria-label="Timeout (seconds)"]')).toBeNull();
});
