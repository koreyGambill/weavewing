import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canOperate: true,
  alert: vi.fn(),
  snooze: null as ((until: string) => void) | null,
  closeSheet: null as (() => void) | null,
}));

vi.mock("react-native", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    ScrollView: Box,
    Platform: { OS: "ios", select: (values: { ios?: unknown }) => values.ios },
    Pressable: (props: {
      children?: ReactNode;
      onPress: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
    }) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        onClick={props.onPress}
      />
    ),
  };
});
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => {
    const all = new Set(["home"]);
    return {
      settlementEnvironmentIds: all,
      snoozeEnvironmentIds: all,
      pinningEnvironmentIds: all,
      autoSettleOptOutEnvironmentIds: all,
      titleRegenerationEnvironmentIds: all,
      sidebarGroupEnvironmentIds: all,
      pinReorderEnvironmentIds: all,
      activeReorderEnvironmentIds: all,
      snoozePresetsByEnvironmentId: new Map(),
    };
  },
}));
vi.mock("../../state/presentation", () => ({ threadListEnvironmentsAtom: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => harness.canOperate }));
vi.mock("../../state/thread-standings", () => ({ useArcKeysByThread: () => new Map() }));
vi.mock("../../state/thread-label-colors", () => ({ useThreadLabelColors: () => ({}) }));
vi.mock("../../state/thread-order", () => ({ threadArrangementOpenAtom: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { set: () => undefined } }));
vi.mock("../../state/threads", () => ({ threadEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => undefined }));
vi.mock("../../state/use-thread-pr", () => ({ useThreadPr: () => null }));
vi.mock("../../lib/clock", () => ({ useNowAfter: () => Date.parse("2026-01-02T00:00:00.000Z") }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: () => undefined }));
vi.mock("../../lib/copyThreadReference", () => ({ copyThreadReference: async () => true }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert, prompt: vi.fn() }));
vi.mock("../../components/ui/IconButton", () => ({ IconButton: () => null }));
vi.mock("../../components/ui/useLargeText", () => ({ useLargeText: () => false }));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children: ReactNode; open?: boolean; onClose: () => void }) => {
    harness.closeSheet = props.onClose;
    return props.open === false ? null : props.children;
  },
}));
vi.mock("../home/useThreadListFilters", () => ({ THREAD_FILTER_KIND: {} }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));
vi.mock("./CustomSnoozeSheet", () => ({
  CustomSnoozeSheet: (props: { onSnooze: (until: string) => void }) => {
    harness.snooze = props.onSnooze;
    return null;
  },
}));
vi.mock("./settleFinishedDelegates", () => ({
  useCanSettleDelegates: () => false,
  useSettleFinishedDelegates: () => () => undefined,
}));
vi.mock("./thread-list-v2-row-appearance", () => ({
  getThreadListV2NewBranchMenuTitle: () => "New thread on branch",
}));
vi.mock("./ThreadRowContent", () => ({
  useThreadRowState: () => ({ status: "ready", statusLabel: undefined }),
}));
vi.mock("./useMarkThreadUnread", () => ({ useMarkThreadUnread: () => async () => undefined }));

import { type ThreadActionHost, useThreadActionSheet } from "./ThreadActionSheet";

const thread = (id: string, fields: Partial<EnvironmentThreadShell> = {}) =>
  ({
    id,
    environmentId: "home",
    projectId: "acme",
    title: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    pinnedAt: null,
    branch: null,
    latestRun: null,
    latestUserMessageAt: null,
    runtime: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    ...fields,
  }) as unknown as EnvironmentThreadShell;
const mine = thread("mine");
const other = thread("other");

function mount() {
  const onSnoozeThread = vi.fn();
  let actions: ReturnType<typeof useThreadActionSheet> | undefined;
  const other_ = vi.fn();
  const host = (threads: readonly EnvironmentThreadShell[]): ThreadActionHost => ({
    threads,
    items: [],
    now: "2026-01-02T00:00:00.000Z",
    queuedThreadKeys: new Set(),
    filters: { valuesOf: () => [], toggle: () => undefined },
    grouping: { order: "recency", groupNames: [], rememberGroup: () => undefined },
    projectTitleOf: () => "acme",
    environmentLabelOf: () => null,
    onMoveThread: other_,
    onDeleteThread: other_,
    onNewThreadOnBranch: other_,
    onRenameThread: other_,
    onRegenerateThreadTitle: other_,
    onSettleThread: other_,
    onSnoozeThread,
    onUnsnoozeThread: other_,
    onUnsettleThread: other_,
    onArchiveThread: other_,
    onPinThread: other_,
    onUnpinThread: other_,
    onSetThreadAutoSettle: other_,
    onOpenThreadPullRequests: other_,
  });
  function List(props: { readonly threads: readonly EnvironmentThreadShell[] }) {
    const own = useThreadActionSheet(host(props.threads));
    actions = own;
    return own.sheet;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (threads: readonly EnvironmentThreadShell[]) =>
    act(() => root.render(<List threads={threads} />));
  show([mine, other]);
  return {
    show,
    onSnoozeThread,
    open: (which: EnvironmentThreadShell) => act(() => actions!.open(which)),
    pickSnoozeTime: (which: EnvironmentThreadShell) => act(() => actions!.pickSnoozeTime(which)),
    offers: () => [...container.querySelectorAll("button")].map((button) => button.ariaLabel),
  };
}

beforeEach(() => {
  harness.canOperate = true;
  harness.alert.mockClear();
});

it("snoozes the thread the picker was opened for, whatever the list shows by then", () => {
  const list = mount();
  list.pickSnoozeTime(mine);
  const renamed = thread("mine", { title: "renamed" });
  list.show([other, renamed]);
  act(() => harness.snooze!("2026-02-01T00:00:00.000Z"));
  expect(list.onSnoozeThread.mock.calls).toEqual([[renamed, "2026-02-01T00:00:00.000Z"]]);

  list.show([other]);
  act(() => harness.snooze!("2026-03-01T00:00:00.000Z"));
  expect(list.onSnoozeThread).toHaveBeenCalledTimes(1);
  expect(harness.alert).toHaveBeenCalledTimes(1);
});

it("follows what another device does to the thread, and what this connection may do", () => {
  const list = mount();
  list.open(mine);
  expect(list.offers()).toContain("Settle");
  list.show([thread("mine", { settledOverride: "settled" }), other]);
  expect(list.offers()).toContain("Un-settle");
  expect(list.offers()).not.toContain("Settle");
  harness.canOperate = false;
  list.show([thread("mine"), other]);
  expect(list.offers()).toEqual(["Copy"]);
});

it("closes and says why once the thread is gone", () => {
  const list = mount();
  list.open(mine);
  list.show([other]);
  expect(list.offers()).toEqual([]);
  act(() => harness.closeSheet!());
  expect(harness.alert).toHaveBeenCalledTimes(1);
});
