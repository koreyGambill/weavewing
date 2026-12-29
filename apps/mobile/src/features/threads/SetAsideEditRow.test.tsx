import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  composerDraftsAtom,
  getComposerDraftSnapshot,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { SetAsideEditRow } from "./ComposerQueuedEdit";

type Children = { children?: ReactNode };

const thread = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    status: Atom.make("cached").pipe(Atom.keepAlive),
    detail: Atom.make<unknown>(null).pipe(Atom.keepAlive),
  };
});

vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
  },
  File: class {
    exists = false;
    create() {}
    write() {}
    moveSync() {}
  },
  Paths: { document: { uri: "file:///documents" } },
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <p>{children}</p>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/Toast", () => ({
  Toast: (props: { message: string; action: { label: string; onPress: () => void } }) => (
    <button onClick={props.action.onPress}>{`${props.message}: ${props.action.label}`}</button>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    statusAtom: () => thread.status,
    quietThreadAtom: () => thread.detail,
  },
}));

const threadRef = {
  environmentId: EnvironmentId.make("environment-row"),
  threadId: ThreadId.make("thread-row"),
};
const threadKey = "environment-row:thread-row";
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
const show = (connected = true) =>
  act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SetAsideEditRow
          threadRef={threadRef}
          threadKey={threadKey}
          composerBusy={false}
          connected={connected}
        />
      </RegistryContext.Provider>,
    ),
  );
const message = (text: string) => ({
  projection: {
    runs: [{ id: "run-1", userMessageId: "message-1", status: "queued" }],
    messages: [{ id: "message-1", runId: "run-1", text, attachments: [] }],
    providerTurns: [],
  },
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  await waitForComposerDraftsLoaded();
  root = createRoot(host);
  appAtomRegistry.set(thread.status, "cached");
  appAtomRegistry.set(thread.detail, message("changed"));
  appAtomRegistry.set(composerDraftsAtom, {
    [`${threadKey}~set-aside-edit~2026-01-01T00:00:00.000Z~run-1`]: {
      text: "changed",
      attachments: [],
      messageEdit: { originalText: "original", interruptedBy: "restarted" },
    },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("offers to take an edit back only once the server's view is there", async () => {
  await show(false);
  expect(host.textContent).toContain("Waiting for the connection");
  expect(button("Take back")?.disabled).toBe(true);
  expect(button("Delete")?.disabled).toBeFalsy();

  await show();
  expect(host.textContent).toContain("Checking…");
  expect(button("Take back")?.disabled).toBe(true);

  await act(async () => {
    appAtomRegistry.set(thread.detail, message("something else"));
    appAtomRegistry.set(thread.status, "live");
  });
  expect(host.textContent).not.toContain("Checking…");
  await act(async () => button("Take back")!.click());
  expect(getComposerDraftSnapshot(threadKey).text).toBe("changed");
  expect(host.textContent).toBe("");
});

it("drops an edit that its message already says, but not on an old view", async () => {
  await show();
  expect(host.textContent).toContain("changed");
  await act(async () => appAtomRegistry.set(thread.status, "live"));
  expect(host.textContent).toBe("");
  expect(appAtomRegistry.get(composerDraftsAtom)).toEqual({});
});

it("brings a deleted edit back with Undo", async () => {
  await show();
  await act(async () => button("Delete")!.click());
  await act(async () => button("Edit deleted: Undo")!.click());
  expect(host.textContent).toContain("changed");
});
