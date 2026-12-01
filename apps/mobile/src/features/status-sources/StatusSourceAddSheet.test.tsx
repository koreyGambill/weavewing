import { EnvironmentId, StatusSourcesError } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  save: vi.fn(),
  hostReady: true,
  closed: 0,
}));
vi.mock("react-native", () => ({ View: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
  ENVIRONMENT_MACHINE_SYMBOLS: {},
}));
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
      <footer>{footer}</footer>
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
vi.mock("../../components/ui/ListToggleRow", () => ({
  ListToggleRow: (props: {
    label: string;
    value: boolean;
    onValueChange: (v: boolean) => void;
  }) => (
    <button type="button" onClick={() => props.onValueChange(!props.value)}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) => (
    <>
      {props.options.map((option) => (
        <button key={option.value} type="button" onClick={() => props.onSelect(option.value)}>
          {option.label}
        </button>
      ))}
    </>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children, title }: { children: ReactNode; title?: string }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: {
    label: string;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../state/status-sources", () => ({
  upsertStatusSource: {},
  readStatusSourceHostReady: () => harness.hostReady,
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

import { StatusSourceAddSheet, type StatusSourceDestination } from "./StatusSourceAddSheet";

const laptop: StatusSourceDestination = {
  environmentId: EnvironmentId.make("laptop"),
  label: "Laptop",
  machineKind: "laptop",
  sharing: true,
};
const desktop: StatusSourceDestination = {
  environmentId: EnvironmentId.make("desktop"),
  label: "Desktop",
  machineKind: "desktop",
  sharing: false,
};

beforeEach(() => {
  harness.save.mockReset();
  harness.hostReady = true;
  harness.closed = 0;
});

async function openSheet(destinations: ReadonlyArray<StatusSourceDestination>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (live: ReadonlyArray<StatusSourceDestination>) =>
    act(async () =>
      root.render(<StatusSourceAddSheet destinations={live} onClose={() => harness.closed++} />),
    );
  await render(destinations);
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label)!;
  const input = (label: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  return {
    container,
    render,
    button,
    input,
    press: (label: string) => act(async () => button(label).click()),
    type: (label: string, value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input(label),
          value,
        );
        input(label).dispatchEvent(new Event("input", { bubbles: true }));
      }),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

async function fill(sheet: Awaited<ReturnType<typeof openSheet>>) {
  await sheet.type("Name", "Fixture status");
  await sheet.type("URL", "http://127.0.0.1:4791/api/status");
}

it("adds a first source to the only destination and closes for the live list to show it", async () => {
  await using sheet = await openSheet([laptop]);
  harness.save.mockResolvedValue({});
  expect(sheet.container.querySelector('[aria-label="Runs on"]')?.textContent).toContain("Laptop");
  expect(sheet.container.querySelector('[role="radio"]')).toBeNull();
  await fill(sheet);
  await sheet.press("HTTP health");
  await sheet.press("Add check");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith({
    environmentId: laptop.environmentId,
    input: {
      name: "Fixture status",
      kind: "http-health",
      icon: "activity",
      target: "http://127.0.0.1:4791/api/status",
      intervalSeconds: 60,
      timeoutSeconds: 10,
    },
  });
  expect(sheet.container.textContent).toBe("closed");
});

it("sends to the destination chosen among several and offers sharing only where served", async () => {
  await using sheet = await openSheet([laptop, desktop]);
  harness.save.mockResolvedValue({});
  expect(sheet.container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe(
    "Laptop",
  );
  expect(sheet.container.textContent).toContain("Share with linked machines");
  await sheet.press("Share with linked machines");
  await sheet.press("Desktop");
  expect(sheet.container.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe(
    "Desktop",
  );
  expect(sheet.container.textContent).not.toContain("Share with linked machines");
  await fill(sheet);
  await sheet.press("Add check");
  expect(harness.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ environmentId: desktop.environmentId }),
  );
  expect(harness.save.mock.calls[0]![0].input).not.toHaveProperty("shared");
});

it("refuses with the inputs kept when the destination drops out of the live list", async () => {
  await using sheet = await openSheet([laptop, desktop]);
  await fill(sheet);
  await sheet.render([desktop]);
  expect(sheet.container.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
  expect(sheet.container.querySelector('[aria-label="Runs on"]')?.textContent).toContain(
    "Laptop is unavailable",
  );
  expect(sheet.button("Add check").disabled).toBe(true);
  await sheet.press("Add check");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.input("Name").value).toBe("Fixture status");
});

it("re-reads the host at submit and refuses once it disconnected", async () => {
  await using sheet = await openSheet([laptop]);
  await fill(sheet);
  harness.hostReady = false;
  await sheet.press("Add check");
  expect(harness.save).not.toHaveBeenCalled();
  expect(sheet.container.textContent).toContain("Laptop is not connected");
  expect(sheet.input("URL").value).toBe("http://127.0.0.1:4791/api/status");
});

it("rejects a non-http URL and out-of-range timing without a request", async () => {
  await using sheet = await openSheet([laptop]);
  await fill(sheet);
  await sheet.type("URL", "ftp://127.0.0.1/status");
  await sheet.press("Add check");
  expect(sheet.container.textContent).toContain("Enter an http or https URL.");
  await sheet.type("URL", "http://127.0.0.1:4791/api/status");
  await sheet.type("Interval (seconds)", "29");
  await sheet.press("Add check");
  expect(sheet.container.querySelector("footer [role=alert]")?.textContent).toContain(
    "Use an interval of 30 to 86400 seconds.",
  );
  expect(harness.save).not.toHaveBeenCalled();
});

it("keeps the form open with neutral copy when the server refuses the URL", async () => {
  await using sheet = await openSheet([laptop]);
  harness.save.mockRejectedValue(new StatusSourcesError({ operation: "invalid-target" }));
  await fill(sheet);
  await sheet.press("Add check");
  expect(sheet.container.textContent).toContain("The server did not accept this URL.");
  expect(sheet.input("Name").value).toBe("Fixture status");
  expect(harness.closed).toBe(0);
});

it("sends one request for a double tap", async () => {
  await using sheet = await openSheet([laptop]);
  let finish: (value: unknown) => void = () => {};
  harness.save.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await fill(sheet);
  const add = sheet.button("Add check");
  await act(async () => {
    add.click();
    add.click();
  });
  await act(async () => finish({}));
  expect(harness.save).toHaveBeenCalledTimes(1);
});
