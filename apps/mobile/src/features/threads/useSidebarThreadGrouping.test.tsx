import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { AsyncResult, Atom } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: Atom.make(AsyncResult.initial()),
  updateMobilePreferencesAtom: Atom.make(null),
}));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: Atom.make(new Map()) }));
vi.mock("../../state/session", () => ({ useEnvironmentsWithScope: () => new Set() }));
vi.mock("../../state/threads", () => ({ threadEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomSet: () => vi.fn(),
}));

import { useSidebarThreadGrouping } from "./useSidebarThreadGrouping";

it("keeps one list of group names while a running thread updates", async () => {
  const seen: Array<readonly string[]> = [];
  function Probe(props: { threads: readonly EnvironmentThreadShell[] }) {
    seen.push(
      useSidebarThreadGrouping({
        threads: props.threads,
        scopes: [],
        environments: [],
        providers: new Map(),
        sidebarGroupEnvironmentIds: new Set(),
        showEmptyGroups: false,
      }).groupNames,
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (...groups: string[]) =>
    act(async () =>
      root.render(
        <Probe
          threads={groups.map((sidebarGroup) => ({ sidebarGroup }) as EnvironmentThreadShell)}
        />,
      ),
    );
  await render("Release", "Billing");
  await render("Billing", "Release");
  expect(seen.at(-1)).toEqual(["Billing", "Release"]);
  expect(seen.at(-1)).toBe(seen[0]);

  await render("Billing");
  expect(seen.at(-1)).toEqual(["Billing"]);
  await act(async () => root.unmount());
});
