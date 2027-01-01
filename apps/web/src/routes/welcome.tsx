import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentId } from "@weave/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { WelcomePage } from "../components/onboarding/WelcomePage";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { getClientSettings } from "../hooks/useSettings";
import { firstStartThread } from "../onboarding/firstRun.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerWelcomeAtom } from "../state/server";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);

export const Route = createFileRoute("/welcome")({
  // `message` names the draft or thread whose message waits for an agent.
  validateSearch: (raw: Record<string, unknown>): { message?: string } =>
    typeof raw.message === "string" && raw.message !== "" ? { message: raw.message } : {},
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const navigate = useNavigate();
  const { message } = Route.useSearch();
  const hash = useLocation({ select: (location) => location.hash });
  // A ChatGPT sign-in returns here with the computer it set up.
  const resumeEnvironmentId = hash.startsWith("agents:")
    ? Option.getOrUndefined(decodeEnvironmentId(hash.slice("agents:".length)))
    : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  // Trust the id only once the catalog has it; an unknown computer falls back to this one.
  const waitingForCatalog =
    !isReady && (resumeEnvironmentId !== undefined || primaryEnvironmentId === null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  const environmentId = (resumeKnown ? resumeEnvironmentId : undefined) ?? primaryEnvironmentId;
  // The root can remount this pending outlet after navigation; do not reopen setup.
  const isWelcomeRoute = useLocation({ select: (location) => location.pathname === "/welcome" });
  const [dismissed, setDismissed] = useState(false);
  const openNewThread = useNewThreadHandler();
  // Setup reopened from Settings must not return to a thread that has been in use since.
  const [isFirstSetup] = useState(() => getClientSettings().onboardingCompletedAt === null);
  const startedThread = firstStartThread(useAtomValue(primaryServerWelcomeAtom));
  if (waitingForCatalog) return null;
  if (environmentId === null || !isWelcomeRoute || dismissed) return <NoProjectsHero />;
  return (
    <WelcomePage
      key={environmentId}
      environmentId={environmentId}
      onDone={async (projectRef) => {
        setDismissed(true);
        if (message !== undefined) {
          const params = parseScopedThreadKey(message);
          const draftId = DraftId.make(message);
          const draft = useComposerDraftStore.getState().getComposerDraft(params ?? draftId);
          if (composerDraftHasUserContent(draft)) {
            await (params === null
              ? navigate({ to: "/draft/$draftId", params: { draftId }, replace: true })
              : navigate({ to: "/$environmentId/$threadId", params, replace: true }));
            return;
          }
        }
        if (projectRef !== undefined) {
          await openNewThread(projectRef, { replace: true }).catch(() =>
            navigate({ to: "/", replace: true }),
          );
          return;
        }
        if (isFirstSetup && startedThread !== null) {
          await navigate({
            to: "/$environmentId/$threadId",
            params: startedThread,
            replace: true,
          });
          return;
        }
        await navigate({ to: "/", replace: true });
      }}
    />
  );
}
