import { RegistryContext } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { makeRawThreadShell } from "../test-fixtures";
import { appAtomRegistry } from "./atom-registry";
import { useThreadLineage } from "./thread-lineage";
import { environmentThreadShells } from "./threads";

const harness = vi.hoisted(() => ({
  canRead: true,
  denied: false,
  release: vi.fn(),
  mount: vi.fn(),
  refresh: vi.fn(),
  familyAtom: vi.fn(),
}));

vi.mock("./atom-registry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});
vi.mock("./session", () => ({
  useEnvironmentScope: () => harness.canRead,
  useEnvironmentScopeDenied: () => harness.denied,
}));
vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const rows = Atom.family((_environmentId: string) =>
    Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]).pipe(Atom.keepAlive),
  );
  const hidden = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);
  return {
    environmentThreadShells: { environmentThreadsAtom: rows, hiddenThreadKeysAtom: hidden },
    threadFamilies: {
      mount: harness.mount,
      refresh: harness.refresh,
      familyAtom: harness.familyAtom,
    },
  };
});

const HOME = EnvironmentId.make("home-environment");
const OTHER = EnvironmentId.make("other-environment");
const CURRENT = ThreadId.make("current");
const ref = { environmentId: HOME, threadId: CURRENT };

const familyResult = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
  AsyncResult.initial(true),
).pipe(Atom.keepAlive);

function fork(id: string, parent: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) {
  return makeRawThreadShell({
    id: ThreadId.make(id),
    title: id,
    lineage: {
      rootThreadId: ThreadId.make("root"),
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "fork",
    },
    ...overrides,
  });
}

function setRows(environmentId: EnvironmentId, rows: ReadonlyArray<OrchestrationV2ThreadShell>) {
  appAtomRegistry.set(
    environmentThreadShells.environmentThreadsAtom(environmentId) as Atom.Writable<
      ReadonlyArray<OrchestrationV2ThreadShell>
    >,
    rows,
  );
}

beforeEach(() => {
  harness.canRead = true;
  harness.denied = false;
  harness.release.mockReset();
  harness.mount.mockReset().mockReturnValue(harness.release);
  harness.refresh.mockReset();
  harness.familyAtom.mockReset().mockReturnValue(familyResult);
  appAtomRegistry.set(familyResult, AsyncResult.initial(true));
  setRows(HOME, []);
  setRows(OTHER, []);
  appAtomRegistry.set(
    environmentThreadShells.hiddenThreadKeysAtom as Atom.Writable<ReadonlySet<string>>,
    new Set(),
  );
});

async function render(selectedThread?: OrchestrationV2ThreadShell) {
  let latest: ReturnType<typeof useThreadLineage> | null = null;
  function Probe() {
    latest = useThreadLineage(ref, selectedThread);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <RegistryContext value={appAtomRegistry}>
        <Probe />
      </RegistryContext>,
    ),
  );
  return {
    get value() {
      return latest!;
    },
    unmount: () => act(async () => root.unmount()),
  };
}

it("lists branches only from the opened thread's environment", async () => {
  setRows(HOME, [fork("current", "root"), fork("home-child", "current")]);
  // The same thread ID on another environment is a different thread.
  setRows(OTHER, [fork("current", "root"), fork("other-child", "current")]);
  const view = await render();
  expect(view.value.lineage.groups.map((group) => group.threads.map((row) => row.id))).toEqual([
    [ThreadId.make("home-child")],
  ]);
  await view.unmount();
});

it("mounts the thread's family read while shown and releases it after", async () => {
  const view = await render();
  expect(harness.mount).toHaveBeenCalledExactlyOnceWith(appAtomRegistry, HOME, CURRENT);
  expect(harness.familyAtom).toHaveBeenCalledWith(HOME, CURRENT);
  await view.unmount();
  expect(harness.release).toHaveBeenCalledOnce();
});

it("shows an older host's shell children once its empty family read settles", async () => {
  setRows(HOME, [fork("current", "root"), fork("shell-child", "current")]);
  appAtomRegistry.set(familyResult, AsyncResult.success({ snapshotSequence: 0, threads: [] }));
  const view = await render();
  expect(view.value.family.data).toEqual({ snapshotSequence: 0, threads: [] });
  expect(view.value.family.isPending).toBe(false);
  expect(view.value.lineage.groups[0]?.threads.map((row) => row.id)).toEqual([
    ThreadId.make("shell-child"),
  ]);
  await view.unmount();
});

it("uses an archived fork's lineage to find its active parent and siblings", async () => {
  setRows(HOME, [
    makeRawThreadShell({ id: ThreadId.make("root"), title: "Parent" }),
    fork("sibling", "root"),
  ]);
  const view = await render(fork("current", "root", { archivedAt: DateTime.makeUnsafe(0) }));
  expect(view.value.lineage.parent?.title).toBe("Parent");
  expect(view.value.lineage.parentRelation).toBe("fork");
  expect(view.value.lineage.groups.map((group) => group.threads.map((row) => row.id))).toEqual([
    [ThreadId.make("sibling")],
  ]);
  await view.unmount();
});

it("neither mounts nor reads the family without read access, and reports a denial", async () => {
  harness.canRead = false;
  harness.denied = true;
  const view = await render();
  expect(harness.mount).not.toHaveBeenCalled();
  expect(harness.familyAtom).not.toHaveBeenCalled();
  expect(view.value.family.denied).toBe(true);
  await view.unmount();
});

it("passes a refused family read through as its failure", async () => {
  const refused = new EnvironmentAuthorizationError({
    message: "Missing scope",
    requiredScope: AuthOrchestrationReadScope,
  });
  appAtomRegistry.set(familyResult, AsyncResult.fail(refused));
  const view = await render();
  expect(view.value.family.failure).toBe(refused);
  await view.unmount();
});

it("refreshes the current family read on retry", async () => {
  const view = await render();
  view.value.refresh();
  expect(harness.refresh).toHaveBeenCalledExactlyOnceWith(appAtomRegistry, HOME, CURRENT);
  await view.unmount();
});

it("drops a branch once its environment hides it", async () => {
  setRows(HOME, [fork("current", "root"), fork("child", "current")]);
  const view = await render();
  expect(view.value.lineage.groups).toHaveLength(1);
  await act(async () =>
    appAtomRegistry.set(
      environmentThreadShells.hiddenThreadKeysAtom as Atom.Writable<ReadonlySet<string>>,
      new Set([threadKey({ environmentId: HOME, threadId: ThreadId.make("child") })]),
    ),
  );
  expect(view.value.lineage.groups).toEqual([]);
  await view.unmount();
});
