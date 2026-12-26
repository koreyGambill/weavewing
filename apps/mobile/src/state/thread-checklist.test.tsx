import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Read = { data: ReadonlyArray<unknown> | null; error: string | null; isPending: boolean };

const harness = vi.hoisted(() => ({
  live: null as unknown as Read,
  saved: null as unknown as Read,
  polled: false,
}));

vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentRpcQueryAtomFamily: () => (key: unknown) => ({ key }),
  createEnvironmentRpcCommand: () => ({}),
  runAtomCommand: vi.fn(),
  squashAtomCommandFailure: vi.fn(),
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("./thread-questions", () => ({
  refreshThreadQuestions: vi.fn(),
  rememberThreadWorkspace: vi.fn(),
}));
vi.mock("./poll-settled-query", () => ({
  pollSettledQuery: (query: object) => ({ ...query, polled: true }),
}));
vi.mock("./read-scoped-query", () => ({
  useReadScopedQuery: (
    _environmentId: unknown,
    query: () => { key: { input: { savedOnly?: boolean } }; polled?: true } | null,
  ) => {
    const read = query();
    harness.polled = read?.polled === true;
    return {
      ...(read?.key.input.savedOnly ? harness.saved : harness.live),
      failure: null,
      denied: false,
      refresh: () => {},
    };
  },
}));

import { useLinkStates, useThreadChecklist } from "./thread-checklist";

const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const entry = (revision: number, linkStates?: ReadonlyArray<unknown>) => [
  {
    threadId: ref.threadId,
    threadTitle: "Sample",
    revision,
    summaryNotes: "",
    childPreamble: "",
    items: [
      {
        id: "ticket",
        text: "Implement sample",
        links: [{ type: "ticket", target: "BW-1" }],
        ...(linkStates ? { linkStates } : {}),
      },
    ],
  },
];

async function readChecklist() {
  let result: ReturnType<typeof useThreadChecklist> | undefined;
  function Probe() {
    result = useThreadChecklist(ref);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => root.unmount());
  return result!;
}

it("shows the saved checklist as still refreshing until the live read first answers", async () => {
  harness.live = { data: null, error: null, isPending: true };
  harness.saved = { data: entry(3), error: null, isPending: false };
  const pending = await readChecklist();
  expect(pending.checklist?.revision).toBe(3);
  expect(pending.read.isPending).toBe(true);

  harness.live = { data: entry(3, [{ state: "closed" }]), error: null, isPending: false };
  const live = await readChecklist();
  expect(live.checklist?.items[0]?.linkStates).toEqual([{ state: "closed" }]);
  expect(live.read.isPending).toBe(false);
});

it("keeps the live read's failure instead of the saved checklist", async () => {
  harness.live = { data: null, error: "Tracker offline.", isPending: false };
  harness.saved = { data: entry(3), error: null, isPending: false };
  const failed = await readChecklist();
  expect(failed.read.error).toBe("Tracker offline.");
  expect(failed.checklist).toBeNull();
});

it("keeps a newer saved checklist and its write lock while an older live read is verified", async () => {
  harness.live = { data: entry(2, [{ state: "open" }]), error: null, isPending: false };
  harness.saved = { data: entry(3), error: null, isPending: false };
  const verifying = await readChecklist();
  expect(verifying.checklist?.revision).toBe(3);
  expect(verifying.read.isPending).toBe(true);
  expect(verifying.verifying).toBe(true);
});

it("shows no saved checklist once the live read finds no thread", async () => {
  harness.live = { data: [], error: null, isPending: false };
  harness.saved = { data: entry(3), error: null, isPending: false };
  const missing = await readChecklist();
  expect(missing.checklist).toBeNull();
  expect(missing.verifying).toBe(false);
});

it("keeps a card's ticket label current, and shows the remembered one until the live answer", async () => {
  const label = async () => {
    let states: ReturnType<typeof useLinkStates> = [];
    function Probe() {
      states = useLinkStates(ref, {
        links: [{ type: "ticket", target: "BW-1" }],
        linkStates: [{ type: "ticket", target: "BW-1", state: "open", label: "Remembered" }],
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe />));
    await act(async () => root.unmount());
    return states[0]?.label;
  };
  harness.live = { data: null, error: null, isPending: true };
  expect(await label()).toBe("Remembered");
  harness.live = { data: entry(3, [{ label: "Live" }]), error: null, isPending: false };
  expect(await label()).toBe("Live");
  expect(harness.polled).toBe(true);
});
