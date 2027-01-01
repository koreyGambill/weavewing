import { useAtomValue } from "@effect/atom-react";
import { Link, useRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "~/env";
import { readDesktopSecondaryBootstraps } from "~/connection/desktopLocal";
import { knownEarlyMachine, slowSignInAtom } from "~/environments/primary/earlyStart";
import { useListStillComing } from "~/hooks/useListStillComing";
import { useScratchProject } from "~/hooks/useScratchProject";
import { defaultPlaceEnvironmentId, startPageAction } from "~/lib/defaultPlace.logic";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironments } from "~/state/environments";
import { canCreateThreadAtom } from "~/state/threadCreation";
import { NoProjectsHero } from "./NoProjectsHero";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { RefreshIcon } from "./ui/refresh-icon";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const NO_ENVIRONMENT_ATOM = Atom.make<boolean | "pending">("pending");

/** The start page: opens a draft in the default place, or says why it cannot. */
export function StartPage() {
  const { isComing, isNoneAnswering } = useListStillComing();
  const slowSignIn = useAtomValue(slowSignInAtom);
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
  const startDraft = useEffectEvent(() => scratch.startDefaultPlace({ unasked: true }));

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts a draft thread in the default place and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (!hasStartTarget || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    startedAttemptRef.current = attempt;
    void startDraft().then((opened) => {
      // No draft opens for a user who left, and that is no failure.
      if (!opened && isStillOnIndex()) setStartState((state) => ({ ...state, failed: true }));
    });
  }, [attempt, hasStartTarget]);

  const waiting =
    slowSignIn !== null ? (
      <SlowSignInLanding label={slowSignIn} />
    ) : isNoneAnswering ? (
      <NoneAnsweringLanding />
    ) : null;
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
    ) : (
      waiting
    );
  }
  if (action === "read-only" && placeEnvironmentId !== null)
    return <ReadOnlyLanding environmentId={placeEnvironmentId} />;
  if (action === "pending") return waiting;
  // A pending environment cannot prove the workspace is empty, and neither can a saved list.
  return isComing ? waiting : <NoProjectsHero />;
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

/** For somebody whose computers are connected already, but off or out of reach. */
function NoneAnsweringLanding() {
  const known = useEnvironments().environments.filter(({ entry }) => entry.enabled);
  return (
    <LandingNotice>
      <EmptyTitle>
        {known.length === 1
          ? `${known[0]!.label} isn't answering`
          : "None of your computers is answering"}
      </EmptyTitle>
      <EmptyDescription>
        Still trying. Your threads show in the sidebar once there is an answer.
      </EmptyDescription>
      <div className="mt-5 flex justify-center">
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
          Open connections
        </Button>
      </div>
    </LandingNotice>
  );
}

/** This computer's sign-in takes long, and there may be no saved list beside the page. */
function SlowSignInLanding({ label }: { readonly label: string }) {
  const { environments } = useEnvironments();
  const own = knownEarlyMachine()?.environmentId;
  const knowsOthers =
    environments.some(({ environmentId, entry }) => entry.enabled && environmentId !== own) ||
    // The desktop app names WSL before it has ever answered.
    readDesktopSecondaryBootstraps().length > 0;
  return (
    <LandingNotice>
      <EmptyTitle>{label} isn't answering yet</EmptyTitle>
      <EmptyDescription>
        Still trying.
        {knowsOthers
          ? " Threads on your other computers show in the sidebar once those answer."
          : null}
      </EmptyDescription>
    </LandingNotice>
  );
}

function ReadOnlyLanding({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const label = environments.find(
    (environment) => environment.environmentId === environmentId,
  )?.label;
  // With another environment connected, it may allow what this one does not.
  const scope =
    connected.length > 1 && label !== undefined
      ? `This connection can view threads on ${label} but not start them there.`
      : "This connection can view threads but not start them.";
  return (
    <LandingNotice>
      <EmptyTitle>Choose a thread to read</EmptyTitle>
      <EmptyDescription>{scope} Pick one from the sidebar.</EmptyDescription>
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
