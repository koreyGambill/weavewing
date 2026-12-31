import { useLayoutEffect } from "react";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { useSettingsTile } from "../components/settings/settingsTile";
import { useSettingsFloating } from "../components/settings/settingsFloating";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useMachineThemes } from "../hooks/useMachineThemes";
import { setMainViewThemeOverride } from "../hooks/useTheme";
import { useHoldTypedAhead } from "../components/chat/useTypedAhead";
import { OpeningThreadCover } from "../components/chat/OpeningThreadCover";
import { useOpenedThreadTarget } from "../hooks/useOpenedThreadTarget";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const { openedTarget, openingRef } = useOpenedThreadTarget(shownTarget);
  useHoldTypedAhead(!modalOpen);
  const settingsFloating = useSettingsFloating();
  const settingsTiled = useSettingsTile((state) => state.ownerKey !== null);
  const [machineThemes] = useMachineThemes();
  const machineTheme =
    shownTarget?.kind === "server" ? machineThemes[shownTarget.threadRef.environmentId] : undefined;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the selected thread changes the window palette before paint
  useLayoutEffect(() => {
    setMainViewThemeOverride(machineTheme);
  }, [machineTheme]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- outside the chat shell the window uses the app theme
  useLayoutEffect(() => () => setMainViewThemeOverride(undefined), []);
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {openedTarget ? (
        <ThreadRouteView
          target={openedTarget}
          openingRef={openingRef}
          background={modalOpen}
          inert={modalOpen && !settingsFloating && !settingsTiled}
        />
      ) : openingRef ? (
        <SidebarInset className="h-dvh">
          <OpeningThreadCover threadRef={openingRef} />
        </SidebarInset>
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static" &&
      context.authGateState.status !== "confirming"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
