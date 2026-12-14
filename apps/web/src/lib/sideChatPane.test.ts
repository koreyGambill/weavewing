import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { revealWorkspaceThread, resolveThreadOpenRoute } from "./sideChatPane";

const environmentId = EnvironmentId.make("environment:test");
const mainRef = scopeThreadRef(environmentId, ThreadId.make("main"));
const sideChatRef = scopeThreadRef(environmentId, ThreadId.make("side-chat"));

it("routes a side chat to its parent with the side chat tab active", () => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  const route = resolveThreadOpenRoute(sideChatRef, {
    lineage: { sideChat: true, parentThreadId: mainRef.threadId } as never,
  });

  expect(route).toEqual(mainRef);
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, mainRef)?.id,
  ).toBe("side-chat:side-chat");
  expect(
    resolveThreadOpenRoute(mainRef, {
      lineage: { sideChat: false, parentThreadId: null } as never,
    }),
  ).toBe(mainRef);
});

it("reveals a thread already open as a side chat tab of the host's environment only", () => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  const panels = useRightPanelStore.getState();
  panels.openSideChat(mainRef, sideChatRef.threadId);
  panels.openView(mainRef, "links", null);

  expect(
    revealWorkspaceThread(
      mainRef,
      scopeThreadRef(EnvironmentId.make("environment:other"), sideChatRef.threadId),
    ),
  ).toBe(false);
  expect(revealWorkspaceThread(mainRef, sideChatRef)).toBe(true);
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, mainRef)?.id,
  ).toBe("side-chat:side-chat");
});
