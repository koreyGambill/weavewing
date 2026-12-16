import { EnvironmentId, ThreadId } from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: (props: { children: ReactNode; onPress: () => void; accessibilityLabel?: string }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  // iOS draws no header Back; Android's header draws `onBack`, so this stands in for iOS.
  Sheet: (props: { title: string; children: ReactNode }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("./instructions/ThreadInstructions", () => ({
  ThreadInstructions: (props: { threadRef: { threadId: string } }) => (
    <p>Instructions for {props.threadRef.threadId}</p>
  ),
}));
vi.mock("./threadListV2", () => ({ resolveThreadListV2Status: () => "ready" }));
vi.mock("./thread-row-status", () => ({ threadRowStatusPresentation: () => null }));

import { ThreadDetailsSheet } from "./ThreadDetailsSheet";

const thread = {
  id: ThreadId.make("chat"),
  environmentId: EnvironmentId.make("env"),
  title: "Fix login",
  archivedAt: null,
  snoozedUntil: null,
  settledOverride: null,
  modelSelection: { model: "gpt-5" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  recordDraftCount: 1,
  pendingDecisionCount: 2,
} as unknown as EnvironmentThreadShell;

it("opens the thread's Instructions from its details and goes back to them on iOS", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<ThreadDetailsSheet thread={thread} savedThread onClose={() => {}} />);
  });
  try {
    const sheet = () => container.querySelector("section")?.getAttribute("aria-label");
    expect(sheet()).toBe("Thread details");
    const entry = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Instructions, 3 proposed"]',
    );
    expect(entry?.textContent).toContain("3 proposed");
    await act(async () => entry?.click());
    expect(sheet()).toBe("Instructions");
    expect(container.textContent).toContain("Instructions for chat");
    const back = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Back to thread details"]',
    );
    expect(back).not.toBeNull();
    await act(async () => back?.click());
    expect(sheet()).toBe("Thread details");
  } finally {
    await act(async () => root.unmount());
  }
});

it("offers no Instructions on an unsaved draft, which has none to read yet", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<ThreadDetailsSheet thread={thread} savedThread={false} onClose={() => {}} />);
  });
  try {
    expect(container.textContent).toContain("Fix login");
    expect(container.querySelector('button[aria-label^="Instructions"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
