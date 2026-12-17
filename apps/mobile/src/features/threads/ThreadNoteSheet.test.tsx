import {
  EnvironmentId,
  ThreadId,
  ThreadNotesError,
  type ThreadNote,
  type ThreadNotesSaveInput,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { EnvironmentQueryView } from "../../state/query";
import { discardNoteDraft, editNoteDraft, startNoteDraft } from "./threadNoteDraft";

const harness = vi.hoisted(() => ({
  canRead: true,
  query: null as EnvironmentQueryView<ThreadNote> | null,
  readers: new Set<() => void>(),
  queryAtom: {},
  onConfirm: undefined as (() => void) | undefined,
  persist: vi.fn(),
}));
vi.mock("react-native", () => ({ View: ({ children }: { children: ReactNode }) => children }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({ value }: { value: string }) => <textarea value={value} readOnly />,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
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
  Sheet: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <span>{message}</span>,
}));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: ({ onConfirm }: { onConfirm: () => void }) => {
    harness.onConfirm = onConfirm;
  },
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: vi.fn() }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => useSyncExternalStore(subscribeToQuery, () => harness.query),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => harness.canRead }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    getNodes: () => new Set(harness.readers.size > 0 ? [harness.queryAtom] : []),
    refresh: () => harness.query?.refresh(),
  },
}));
vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentRpcQueryAtomFamily: () => () => harness.queryAtom,
  createEnvironmentRpcCommand: () => ({ permissionAtom: vi.fn() }),
  runAtomCommand: async (
    _registry: unknown,
    _command: unknown,
    target: { environmentId: EnvironmentId; input: ThreadNotesSaveInput },
  ) => {
    try {
      const value = await harness.persist(target.environmentId, target.input);
      return { _tag: "Success", value };
    } catch (cause) {
      return { _tag: "Failure", cause };
    }
  },
  squashAtomCommandFailure: ({ cause }: { cause: unknown }) => cause,
}));

import { ThreadNoteSheet } from "./ThreadNoteSheet";

function subscribeToQuery(notify: () => void) {
  harness.readers.add(notify);
  return () => harness.readers.delete(notify);
}

function publishQuery(query: EnvironmentQueryView<ThreadNote>) {
  harness.query = query;
  for (const notify of harness.readers) notify();
}

async function openNote(id: string) {
  const environmentId = EnvironmentId.make("sample-environment");
  const threadId = ThreadId.make(id);
  const key = scopedThreadKey(environmentId, threadId);
  const note: ThreadNote = {
    threadId,
    text: "Old note",
    path: "/notes/sample.md",
    revision: "old",
    includeThreadId: false,
    resumeCommand: null,
    resumeExplanation: "",
  };
  const query = {
    data: note,
    dataUpdatedAt: 0,
    successResult: AsyncResult.success(note),
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: () => {
      publishQuery({ ...query, successResult: null, isPending: true });
    },
  };
  harness.query = query;
  harness.canRead = true;
  harness.onConfirm = undefined;
  harness.persist.mockReset();
  startNoteDraft(key, note);
  editNoteDraft(key, "Edited note");
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (open = true) =>
    act(async () =>
      root.render(
        open ? (
          <ThreadNoteSheet environmentId={environmentId} threadId={threadId} onClose={() => {}} />
        ) : null,
      ),
    );
  await render();
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label);
  return {
    query,
    note,
    key,
    render,
    button,
    container,
    press: (label: string) => act(async () => button(label)!.click()),
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      discardNoteDraft(key);
    },
  };
}

it("edits a saved note again using the revision returned by save", async () => {
  await using sheet = await openNote("save-result");
  harness.persist.mockResolvedValue({ ...sheet.note, text: "Edited note", revision: "new" });
  await sheet.press("Save");
  expect(sheet.container.textContent).toContain("Edited note");
  await sheet.press("Edit");
  expect(sheet.container.querySelector("textarea")?.value).toBe("Edited note");
  await act(async () => editNoteDraft(sheet.key, "Another edit"));
  await sheet.press("Save");
  expect(harness.persist).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ expectedRevision: "new" }),
  );
});

it("hides an unsaved edit while read access is revoked", async () => {
  await using sheet = await openNote("read-access");
  harness.canRead = false;
  await sheet.render();
  expect(sheet.button("Save")).toBeUndefined();
  expect(sheet.container.querySelector("textarea")).toBeNull();
  harness.canRead = true;
  await sheet.render();
  expect(sheet.container.querySelector("textarea")?.value).toBe("Edited note");
});

it("waits for the saved revision when the sheet reopens during a save", async () => {
  await using sheet = await openNote("reopened-save");
  const pending = Promise.withResolvers<ThreadNote>();
  harness.persist.mockReturnValueOnce(pending.promise);
  await sheet.press("Save");
  await sheet.render(false);
  await sheet.render();
  expect(sheet.container.textContent).toContain("Saving…");

  const saved = { ...sheet.note, text: "Edited note", revision: "new" };
  await act(async () => pending.resolve(saved));
  expect(sheet.button("Edit")).toBeUndefined();
  await act(async () =>
    publishQuery({ ...sheet.query, data: saved, successResult: AsyncResult.success(saved) }),
  );
  await sheet.press("Edit");
  expect(sheet.container.querySelector("textarea")?.value).toBe("Edited note");
});

it("waits for a fresh read after discarding a conflicted draft", async () => {
  await using sheet = await openNote("discard-conflict");
  harness.persist.mockRejectedValue(
    new ThreadNotesError({ code: "conflict", message: "Changed." }),
  );
  await sheet.press("Save");
  await sheet.press("Discard my draft");
  await act(async () => harness.onConfirm!());
  expect(sheet.button("Edit")).toBeUndefined();
  const latest = { ...sheet.note, text: "Latest note", revision: "latest" };
  await act(async () =>
    publishQuery({ ...sheet.query, data: latest, successResult: AsyncResult.success(latest) }),
  );
  expect(sheet.container.textContent).toContain("Latest note");
  expect(sheet.button("Edit")).toBeDefined();
});
