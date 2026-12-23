import { ThreadId, EnvironmentId } from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  opened: [] as Array<unknown>,
  navigation: { addListener: () => () => {}, isFocused: () => true },
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => harness.navigation,
}));
vi.mock("../../../lib/appState", () => ({
  isAppActive: () => true,
  subscribeAppState: () => () => {},
}));
vi.mock("../useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => (target: unknown) => harness.opened.push(target),
}));

import { appAtomRegistry } from "../../../state/atom-registry";
import { useDismissThenOpenThread } from "../useDismissThenOpenThread";
import {
  clearRequestedThreadQuestion,
  useRequestedThreadQuestion,
} from "./requestedThreadQuestion";
import { RegistryContext } from "@effect/atom-react";

const environmentId = EnvironmentId.make("env-1");
const target = { environmentId, threadId: ThreadId.make("asker") };

it("carries the chosen question past the sheet's dismissal to that thread's screen only", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const seen: Record<string, string | null> = {};
  let sheet: ReturnType<typeof useDismissThenOpenThread> | undefined;
  function Screens() {
    sheet = useDismissThenOpenThread(() => {});
    seen.asker = useRequestedThreadQuestion("env-1:asker");
    seen.other = useRequestedThreadQuestion("env-1:other");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <RegistryContext value={appAtomRegistry}>
        <Screens />
      </RegistryContext>,
    ),
  );
  try {
    act(() => sheet!.openThread(target, "q-2"));
    // Nothing opens under the sheet while it is still closing.
    expect(harness.opened).toEqual([]);
    expect(seen).toEqual({ asker: null, other: null });
    act(() => sheet!.onSheetClose());
    expect(harness.opened).toEqual([target]);
    expect(seen).toEqual({ asker: "q-2", other: null });
    act(() => clearRequestedThreadQuestion());
    expect(seen.asker).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
