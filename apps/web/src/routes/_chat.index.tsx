import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useAtomValue } from "@effect/atom-react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useScratchProject } from "../hooks/useScratchProject";
import { useAllEnvironmentShellsBootstrapped } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { orchestrationEnvironment } from "../state/orchestration";
import { environmentSession } from "../state/session";
import { defaultPlaceEnvironmentId, startPageAction } from "../lib/defaultPlace.logic";

const NO_ENVIRONMENT_ATOM = Atom.make<boolean | "pending">("pending");

/** Whether this connection may create a thread on a machine, once its session has settled. */
const canCreateThreadAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean | "pending" => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (session._tag === "Initial") return "pending";
    // A session that failed to load proves nothing, so the start is tried and reports its own error.
    if (session._tag === "Failure") return true;
    return get(
      orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
        type: "thread.create",
      }),
    );
  }),
);

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexDraftLanding />;
}

function IndexDraftLanding() {
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });
  const scratch = useScratchProject();
  // The same resolver and notice as New thread, so the start page never falls back silently.
  const place = scratch.defaultPlace();
  const placeEnvironmentId = defaultPlaceEnvironmentId(place);
  const canCreateThread = useAtomValue(
    placeEnvironmentId === null ? NO_ENVIRONMENT_ATOM : canCreateThreadAtom(placeEnvironmentId),
  );
  const action = startPageAction(place, canCreateThread);
  const hasStartTarget = action === "start";
  const attempt = startState.retryRequest;
  const startDraft = useEffectEvent(() => scratch.startDefaultPlace({ replace: true }));

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a draft thread in the default place and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (!hasStartTarget || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    startedAttemptRef.current = attempt;
    void startDraft().then((opened) => {
      if (!opened) setStartState((state) => ({ ...state, failed: true }));
    });
  }, [attempt, hasStartTarget]);

  if (hasStartTarget) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  if (action === "read-only") return <ReadOnlyLanding />;
  if (action === "pending") return null;
  // A pending environment cannot prove the workspace is empty.
  return bootstrapped ? <NoProjectsHero /> : null;
}

function LandingNotice({ children }: { readonly children: ReactNode }) {
  const contentArea = workspaceAreaProps("home", 1, "Home");
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">{children}</EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

function ReadOnlyLanding() {
  return (
    <LandingNotice>
      <EmptyTitle>Choose a thread to read</EmptyTitle>
      <EmptyDescription>
        This connection can view threads but not start them. Pick one from the sidebar.
      </EmptyDescription>
    </LandingNotice>
  );
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <LandingNotice>
      <EmptyTitle>Couldn’t start a new thread</EmptyTitle>
      <EmptyDescription>
        The project is still available. Try opening the draft again.
      </EmptyDescription>
      <div className="mt-5 flex justify-center">
        <Button size="sm" onClick={onRetry}>
          <RefreshIcon size="md" />
          Try again
        </Button>
      </div>
    </LandingNotice>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
