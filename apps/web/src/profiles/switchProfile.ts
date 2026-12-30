import type { KeybindingCommand, Profile, ScopedThreadRef } from "@weave/contracts";

import { toastManager } from "~/components/ui/toast";
import type { AppRouter } from "~/router";
import { registerCommands } from "~/shortcuts/dispatcher";
import { readThreadShell, readThreadShells } from "~/state/entities";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";
import {
  askToCross,
  livesElsewhere,
  openProfile,
  profileElsewhere,
  readLastThread,
  readProfiles,
  rememberWindowProfile,
} from "./profiles";
import { isShownIn } from "./profiles.logic";

let router: AppRouter | null = null;

const threadOnScreen = () => resolveThreadRouteRef(router?.state.matches.at(-1)?.params ?? {});

const threadAt = (pathname: string): ScopedThreadRef | null => {
  const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // Any other page of two parts names no known thread.
  return parts.length === 2
    ? resolveThreadRouteRef({ environmentId: parts[0], threadId: parts[1] })
    : null;
};

let note: string | undefined;
/** The way back is over once the user is somewhere else. */
const closeNote = () => {
  if (note !== undefined) toastManager.close(note);
  note = undefined;
};

/** Where a profile starts: at its last thread, else at the one it used last. */
function startOf(profile: Profile): ScopedThreadRef | null {
  const { profiles } = readProfiles();
  const last = readLastThread(profile);
  const thread = last === undefined ? null : readThreadShell(last);
  if (last && thread && thread.archivedAt === null && isShownIn(thread, profile, profiles))
    return last;
  const [latest] = readThreadShells()
    .filter(
      (shell) =>
        shell.archivedAt === null &&
        shell.lineage.parentThreadId === null &&
        isShownIn(shell, profile, profiles),
    )
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return latest ? { environmentId: latest.environmentId, threadId: latest.id } : null;
}

/** Opens a profile at `thread`, or where the user left it. */
export function switchProfile(profile: Profile, thread = startOf(profile)) {
  if (router === null || readProfiles().open?.id === profile.id) return;
  closeNote();
  openProfile(profile, threadOnScreen());
  void (thread === null
    ? router.navigate({ to: "/" })
    : router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(thread),
      }));
}

export function switchToNextProfile() {
  const { profiles, open } = readProfiles();
  if (open === null) return;
  const index = profiles.findIndex(({ id }) => id === open.id);
  switchProfile(profiles[(index + 1) % profiles.length]!);
}

/** The route leads to a thread of another profile, so that one opens. */
function follow(thread: ScopedThreadRef, asked: boolean) {
  const profile = profileElsewhere(thread);
  const { open } = readProfiles();
  if (profile === null || open === null) return;
  const from = threadOnScreen();
  closeNote();
  openProfile(profile, from);
  if (!asked) return;
  note = toastManager.add({
    type: "info",
    title: `Switched to ${profile.name}`,
    description: "This thread lives there.",
    actionProps: {
      children: `Back to ${open.name}`,
      onClick: () => switchProfile(open, from ?? undefined),
    },
  });
}

/** While there are several profiles: the shortcuts, the question before crossing, and following. */
export function startProfileSwitching(appRouter: AppRouter) {
  router = appRouter;
  let allowed: ScopedThreadRef | null = null;
  const stop = [
    // Every way to a thread passes here. Back and Forward retrace the user's own steps, unasked.
    appRouter.history.block({
      enableBeforeUnload: false,
      blockerFn: async ({ nextLocation, action }) => {
        const to = threadAt(nextLocation.pathname);
        if (to === null || !livesElsewhere(to) || (action !== "PUSH" && action !== "REPLACE"))
          return false;
        const go = await askToCross(to);
        allowed = go ? to : null;
        return !go;
      },
    }),
    appRouter.subscribe("onBeforeNavigate", ({ toLocation }) => {
      const to = threadAt(toLocation.pathname);
      if (to !== null) follow(to, allowed?.threadId === to.threadId);
      allowed = null;
    }),
    registerCommands({
      "profile.next": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) switchToNextProfile();
      },
      ...Object.fromEntries(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [
          `profile.open.${n}` as KeybindingCommand,
          (event: KeyboardEvent) => {
            const profile = readProfiles().profiles[n - 1];
            if (profile === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            switchProfile(profile);
          },
        ]),
      ),
    }),
  ];
  window.addEventListener("focus", rememberWindowProfile);
  return () => {
    for (const end of stop) end();
    window.removeEventListener("focus", rememberWindowProfile);
    closeNote();
    router = null;
  };
}

/** For a thread that became known only after its route opened, as in a new window. */
export const followThreadOnScreen = () => {
  const thread = threadOnScreen();
  if (thread !== null) follow(thread, false);
};
