import { routeForNewWindow } from "../profiles/switchProfile";
import { ThreadHandoffDialogHost } from "../components/chat/ThreadHandoffDialog";
import { ChangeThreadFolderDialogHost } from "../components/chat/ChangeThreadFolderDialog";
import { HandoffWorktreeDialogHost } from "../components/chat/HandoffWorktreeDialog";
import { type ServerLifecycleWelcomePayload } from "@weave/contracts";
import { scopedProjectKey, scopeProjectRef } from "@weave/client-runtime/environment";
import {
  Outlet,
  Link,
  redirect,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPalette";
import { DropdownTerminalHost } from "../components/DropdownTerminal";
import { AskThreadsDialogHost } from "../components/AskThreadsDialog";
import { CustomSnoozeDialogHost } from "../components/CustomSnoozeDialog";
import { ThreadMenuHost } from "../components/ThreadMenu";
import { AddProjectToMachineDialogHost } from "../components/AddProjectToMachineDialog";
import { ApprovalDeclineDialogHost } from "../components/chat/ApprovalDeclineDialog";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { GoalReviewDialogHost } from "../components/initiative/GoalReviewDialog";
import { DevReplayHost } from "../components/DevReplayHost";
import { FirstRunGate } from "../components/onboarding/FirstRunGate";
import { SshPasswordPromptDialog } from "../components/desktop/SshPasswordPromptDialog";
import { SnapShotCoordinator } from "../components/desktop/SnapShotCoordinator";
import { DesktopAppActivationCoordinator } from "../components/desktop/DesktopAppActivationCoordinator";
import { DesktopWebLinkCoordinator } from "../components/desktop/DesktopWebLinkCoordinator";
import { RunningThreadKeepAlive } from "../components/desktop/RunningThreadKeepAlive";
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { ProjectCloneToastCoordinator } from "../components/ProjectCloneToastCoordinator";
import { IncidentHost } from "../components/channels/IncidentHost";
import { NextEventHost } from "../components/calendar/NextEventHost";
import { ChatGptWelcomeCoordinator } from "../components/settings/ChatGptWelcomeCoordinator";
import { ThemeEditorHost } from "../components/settings/ThemeEditorHost";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { AnchoredToastProvider, toastManager, ToastProvider } from "../components/ui/toast";
import { subscribeComposerDraftStoragePressure } from "../composerDraftStore";
import { isElectron } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
  selectProjectGroupingSettings,
} from "@weave/client-runtime/state/project-grouping";
import { useUiStateStore } from "../uiStateStore";
import { configureClientTracing } from "../observability/clientTracing";
import { getPairingTokenFromUrl } from "@weave/shared/remote";
import { resolveInitialServerAuthGateState } from "../environments/primary";
import { resolveAuthGate } from "../state/signInGate";
import { isHostedPairingUrl, isHostedStaticApp } from "../hostedPairing";
import { useHostedPromptLinkLanding } from "../components/promptLinks/HostedPromptLinkLanding";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { useAtomValue } from "@effect/atom-react";
import { primaryServerConfigAtom, primaryServerWelcomeAtom } from "../state/server";
import { readProject } from "../state/entities";

import { getDesktopSnapShotBridge } from "../lib/desktopSnapShot";
import { isChunkLoadError } from "../lib/chunkReloadGuard";
import { shouldResumeSnapShotSetupOnStartup } from "../lib/snapShotSetupResume";
import {
  isTransientBootstrapError,
  PrimaryEnvironmentRequestError,
} from "../environments/primary/auth";
import { environmentCatalog } from "../connection/catalog";
import { BootstrapReconnect } from "../components/auth/BootstrapReconnect";
import { RetryFailedSignIn } from "../components/auth/RetryFailedSignIn";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

const isPrimaryEnvironmentRequestError = Schema.is(PrimaryEnvironmentRequestError);

const bootstrapConnectionGenerationAtom = Atom.make((get) => {
  const environmentId = get(primaryEnvironmentIdAtom);
  return environmentId === null
    ? 0
    : 1 + get(environmentCatalog.sessionGenerationAtom(environmentId));
});

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    const url = new URL(location.href, window.location.origin);
    if (location.pathname === "/pair" && isHostedPairingUrl(url)) {
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    if (isLocalEnvironmentDisabled() || isHostedStaticApp(url)) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    // The pairing page asks before it uses a code, whichever page the link opened.
    const linkCode = getPairingTokenFromUrl(url);
    if (linkCode !== null && location.pathname.replace(/\/+$/, "") !== "/pair") {
      throw redirect({
        to: "/pair",
        hash: new URLSearchParams([["token", linkCode]]).toString(),
        replace: true,
      });
    }

    const authGateState = await resolveAuthGate(url);
    if (authGateState.status === "authenticated") {
      // Idempotent, so every navigation can ask for it.
      void configureClientTracing();
    }
    if (
      authGateState.status === "authenticated" &&
      getDesktopSnapShotBridge() &&
      shouldResumeSnapShotSetupOnStartup() &&
      location.pathname !== "/settings/snap-shot"
    ) {
      throw redirect({ to: "/settings/snap-shot", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">Page not found</h1>
        <p className="text-sm text-muted-foreground">
          This link doesn't point to a page in {APP_DISPLAY_NAME}. Go home to choose a project or
          start a thread.
        </p>
        <Button render={<Link to="/" replace />}>Go home</Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reports draft storage failures from outside React
  useEffect(
    () =>
      subscribeComposerDraftStoragePressure((pressure) => {
        toastManager.add({
          type: "warning",
          title: "Draft storage is full",
          description: {
            originals:
              "Your text and edited images were saved. Reset to original may be unavailable after reload.",
            images: "Your text was saved. You may need to attach images again after reload.",
            text: "Your latest draft changes could not be saved. Keep this tab open to recover them.",
          }[pressure],
        });
      }),
    [],
  );

  // Above every branch: app services raise toasts for the whole page, so the surface they write to
  // must not unmount when the root switches branches (for example /welcome to the app shell).
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <RootRouteBranch />
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteBranch() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  // Once true, stays true: a visit to /welcome means the bootstrap already chose a route.
  const [returningFromWelcome, setReturningFromWelcome] = useState(pathname === "/welcome");
  if (pathname === "/welcome" && !returningFromWelcome) setReturningFromWelcome(true);
  const hostedPromptLinkLanding = useHostedPromptLinkLanding(
    authGateState.status === "hosted-static",
  );

  if (pathname === "/pair" || pathname === "/connect-agent") {
    return <Outlet />;
  }

  // Handle links before onboarding redirects lose them.
  if (hostedPromptLinkLanding !== null) {
    return hostedPromptLinkLanding;
  }

  const isWelcome = pathname === "/welcome";
  if (authGateState.status === "requires-auth" || authGateState.status === "hosted-pairing") {
    return <Outlet />;
  }

  // Settings can reopen /welcome mid-session, so it mounts everything the app does except the
  // first-run gate and the event router, whose first navigation would leave the page.
  const appHosts = (
    <>
      {primaryEnvironmentAuthenticated ? <DesktopAppActivationCoordinator /> : null}
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <DesktopWebLinkCoordinator />
      ) : null}
      {isElectron ? <RunningThreadKeepAlive /> : null}
      <SshPasswordPromptDialog />
      <SnapShotCoordinator />
      <ReopenClosedViewShortcut />
      <ConfirmDialogHost />
      <GoalReviewDialogHost />
      <ApprovalDeclineDialogHost />
      <ThreadMenuHost />
      <CustomSnoozeDialogHost />
      <AskThreadsDialogHost />
      <ChangeThreadFolderDialogHost />
      <ThreadHandoffDialogHost />
      <HandoffWorktreeDialogHost />
      <ProjectCloneToastCoordinator />
      <IncidentHost />
      <NextEventHost />
      <AddProjectToMachineDialogHost />
      {import.meta.env.DEV && primaryEnvironmentAuthenticated ? <DevReplayHost /> : null}
    </>
  );
  const appShell = (
    <CommandPalette>
      {/* Setup starts with an empty workspace, so the Welcome page has no thread list. */}
      <AppSidebarLayout showSidebar={!isWelcome}>
        <Outlet />
      </AppSidebarLayout>
      {!isWelcome && primaryEnvironmentAuthenticated ? <DropdownTerminalHost /> : null}
    </CommandPalette>
  );

  return (
    <>
      <ChatGptWelcomeCoordinator />
      {isWelcome ? (
        <>
          {appHosts}
          {appShell}
        </>
      ) : (
        <FirstRunGate
          enabled={primaryEnvironmentAuthenticated}
          hostedStatic={authGateState.status === "hosted-static"}
        >
          {appHosts}
          {primaryEnvironmentAuthenticated ? (
            <EventRouter skipInitialBootstrapNavigation={returningFromWelcome} />
          ) : null}
          {appShell}
        </FirstRunGate>
      )}
      {/* Above both shells and the router, so drafts survive navigation, including to /welcome. */}
      <ThemeEditorHost />
    </>
  );
}

/** A refusal stays one until someone acts. Any other failure can pass, as when a server restarts. */
const canSignInRecover = (error: unknown) =>
  isPrimaryEnvironmentRequestError(error) && error.status !== 401 && error.status !== 403;

function RootRouteErrorView({ error }: ErrorComponentProps) {
  const router = useRouter();
  const message = errorMessage(error);
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);

  if (isPrimaryEnvironmentRequestError(error) && isTransientBootstrapError(error)) {
    return (
      <BootstrapReconnect
        generationAtom={bootstrapConnectionGenerationAtom}
        onReconnect={() => {
          void router.invalidate();
        }}
      />
    );
  }

  const retries = canSignInRecover(error);
  const retrySignIn = async () => {
    try {
      await resolveInitialServerAuthGateState();
    } catch (failure) {
      // Drawing the page again would take the focus and any selected text with it.
      if (canSignInRecover(failure)) return;
    }
    await router.invalidate();
  };
  return (
    <StandalonePage>
      {retries ? <RetryFailedSignIn onRetry={retrySignIn} /> : null}
      <StandalonePageHeader
        title="Something went wrong."
        description={retries ? `${message} Still trying.` : message}
      />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          Try again
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          Reload app
        </Button>
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">Error report</p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "error-report" });

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? "Copied" : "Copy error"}
    </Button>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return "An unexpected router error occurred.";
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}

function EventRouter({
  skipInitialBootstrapNavigation,
}: {
  readonly skipInitialBootstrapNavigation: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const serverWelcome = useAtomValue(primaryServerWelcomeAtom);
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;

    void (async () => {
      if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
        return;
      }
      const bootstrapProject = readProject(
        scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
      );
      const bootstrapProjectKey =
        (bootstrapProject
          ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
          : null) ??
        (serverConfig?.cwd
          ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
          : null) ??
        scopedProjectKey(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

      if (readPathname() !== "/") {
        return;
      }
      if (skipInitialBootstrapNavigationRef.current) {
        skipInitialBootstrapNavigationRef.current = false;
        handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
        return;
      }
      if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
        return;
      }
      const route = await routeForNewWindow({
        environmentId: payload.environment.environmentId,
        threadId: payload.bootstrapThreadId,
      });
      if (route === null || readPathname() !== "/") return;
      await navigate({ ...route, replace: true });
      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
    })().catch(() => undefined);
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- expands the bootstrap project in the UI store and navigates the router on a server welcome
  useEffect(() => {
    handleWelcome(serverWelcome);
  }, [serverWelcome]);

  return null;
}
