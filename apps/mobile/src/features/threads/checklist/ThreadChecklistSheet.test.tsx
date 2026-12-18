import {
  EnvironmentId,
  ThreadId,
  ThreadWorkspaceError,
  type ListItem,
  type ThreadListUpdateInput,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { discardChecklistDraft, editChecklistDraft } from "./checklistDraft";

type Read = {
  data: ReadonlyArray<unknown> | null;
  failure: unknown;
  error: string | null;
  denied: boolean;
  isPending: boolean;
  refresh: () => void;
};

const harness = vi.hoisted(() => ({
  canWrite: true,
  read: null as Read | null,
  checklist: null as { revision: number; items: ReadonlyArray<ListItem> } | null,
  verifying: false,
  write: vi.fn(),
}));

vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Row,>(props: {
    data: ReadonlyArray<Row>;
    keyExtractor: (row: Row) => string;
    renderItem: (input: { item: Row }) => ReactNode;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
  }) => (
    <>
      {props.ListHeaderComponent}
      {props.data.length === 0 && props.ListEmptyComponent}
      {props.data.slice(0, 6).map((item) => (
        <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
      ))}
    </>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => harness.canWrite }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({ value, accessibilityLabel }: { value: string; accessibilityLabel: string }) => (
    <textarea aria-label={accessibilityLabel} value={value} readOnly />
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
vi.mock("../../../components/ui/FitSheet", () => ({
  FitSheet: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) => (
    <>
      {children}
      {footer}
    </>
  ),
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/Dialog", () => ({ confirm: vi.fn() }));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../../lib/copyTextWithHaptic", () => ({
  copyTextWithHaptic: vi.fn(),
  tryCopyTextWithHaptic: vi.fn(),
}));
vi.mock("../../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../../state/thread-checklist", () => ({
  updateThreadChecklist: { permissionAtom: () => ({}) },
  useThreadChecklist: () => ({
    read: harness.read,
    checklist: harness.checklist,
    verifying: harness.verifying,
  }),
  writeThreadChecklist: (_ref: unknown, input: Omit<ThreadListUpdateInput, "threadId">) =>
    harness.write(input),
}));

import { ThreadChecklistSheet } from "./ThreadChecklistSheet";

const environmentId = EnvironmentId.make("sample-environment");
const threadId = ThreadId.make("sample-thread");
const draftKey = scopedThreadKey(environmentId, threadId);

const item = (id: string, overrides: Partial<ListItem> = {}): ListItem => ({
  id,
  text: `Item ${id}`,
  state: "open",
  owner: "you",
  createdAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  details: "",
  parentId: null,
  links: [],
  ...overrides,
});

function ready(items: ReadonlyArray<ListItem>, revision = 4) {
  harness.checklist = { revision, items };
  harness.read = {
    data: [
      { threadId, threadTitle: "Sample", revision, items, summaryNotes: "", childPreamble: "" },
    ],
    failure: null,
    error: null,
    denied: false,
    isPending: false,
    refresh: vi.fn(),
  };
}

async function openSheet() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <ThreadChecklistSheet threadRef={{ environmentId, threadId }} onClose={() => {}} />,
      ),
    );
  await render();
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (node) => node.textContent === label || node.getAttribute("aria-label") === label,
    );
  return {
    container,
    button,
    render,
    press: (label: string) => act(async () => button(label)!.click()),
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
    },
  };
}

afterEach(() => {
  discardChecklistDraft(draftKey);
  harness.canWrite = true;
  harness.verifying = false;
  harness.write.mockReset();
});

it("shows a read-only checklist without its write controls", async () => {
  ready([item("root"), item("child", { parentId: "root", owner: "you" })]);
  harness.canWrite = false;
  await using sheet = await openSheet();

  expect(sheet.container.textContent).toContain("Item child");
  expect(sheet.container.textContent).toContain("read-only");
  expect(sheet.button("Add item")).toBeUndefined();
  expect(sheet.button("Mark done: Item root")?.disabled).toBe(true);
});

it("says the saved checklist is being checked and keeps it locked meanwhile", async () => {
  ready([item("root")]);
  harness.read = { ...harness.read!, isPending: true };
  harness.verifying = true;
  await using sheet = await openSheet();

  expect(sheet.container.textContent).toContain("Checking for the latest checklist…");
  expect(sheet.button("Add item")?.disabled).toBe(true);
  expect(sheet.button("Mark done: Item root")?.disabled).toBe(true);
});

it("marks an item done against the checklist's revision", async () => {
  ready([item("root")], 9);
  harness.write.mockResolvedValue({ revision: 10, items: [] });
  await using sheet = await openSheet();

  await sheet.press("Mark done: Item root");

  expect(harness.write).toHaveBeenCalledWith({
    expectedRevision: 9,
    changes: [{ id: "root", state: "done" }],
  });
});

it("hands off a linked item while its ticket is still open", async () => {
  ready(
    [
      item("root", {
        links: [{ type: "ticket", target: "SAMPLE-1" }],
        linkStates: [{ type: "ticket", target: "SAMPLE-1", state: "open", label: "Sample" }],
      }),
    ],
    9,
  );
  harness.write.mockResolvedValue({ revision: 10, items: [] });
  await using sheet = await openSheet();

  const label = sheet.button("Hand off: Item root")
    ? "Hand off: Item root"
    : "Mark done: Item root";
  await sheet.press(label);

  expect(harness.write).toHaveBeenCalledWith({
    expectedRevision: 9,
    changes: [{ id: "root", state: "handed_off" }],
  });
});

it("keeps a new item's text when the save is refused", async () => {
  ready([]);
  harness.write.mockRejectedValue(
    new ThreadWorkspaceError({ code: "conflict", message: "Stale.", currentRevision: 5 }),
  );
  await using sheet = await openSheet();

  await sheet.press("Add item");
  await act(async () => editChecklistDraft(draftKey, { text: "Call the vendor" }));
  await sheet.press("Save");

  expect(harness.write).toHaveBeenCalledWith({
    expectedRevision: 4,
    changes: [{ text: "Call the vendor", owner: "you", parentId: null }],
  });
  expect(sheet.container.querySelector("textarea")?.value).toBe("Call the vendor");
  expect(sheet.container.textContent).toContain("The checklist changed while saving.");
  expect(sheet.button("Save")?.disabled).toBe(true);

  ready([], 5);
  await sheet.render();
  expect(sheet.button("Save")?.disabled).toBe(false);
});

it("only renders rows in the virtual list's window", async () => {
  ready([
    item("root"),
    ...Array.from({ length: 249 }, (_, index) => item(`row-${index}`, { parentId: "root" })),
  ]);
  await using sheet = await openSheet();

  expect(sheet.container.querySelectorAll('button[aria-label^="Mark done:"]')).toHaveLength(6);
});

it("explains when the server is too old to read checklists", async () => {
  harness.checklist = null;
  harness.read = {
    data: null,
    failure: new Error("Unknown request tag: threadWorkspace.listRead"),
    error: "Unknown request tag: threadWorkspace.listRead",
    denied: false,
    isPending: false,
    refresh: vi.fn(),
  };
  await using sheet = await openSheet();

  expect(sheet.container.textContent).toContain("server is too old");
});

it("shows and counts only personal items, including a personal child of an agent item", async () => {
  ready([
    item("agent", { owner: "agent" }),
    item("finished agent", { owner: "agent", state: "done" }),
    item("personal", { owner: "you", parentId: "agent" }),
  ]);
  await using sheet = await openSheet();

  expect(sheet.container.textContent).toContain("Item personal");
  expect(sheet.container.textContent).not.toContain("Item agent");
  expect(sheet.container.textContent).toContain("0 of 1 done");
  expect(sheet.button("Show closed (1)")).toBeUndefined();
});
