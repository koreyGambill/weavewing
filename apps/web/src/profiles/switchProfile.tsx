import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { KeybindingCommand, Profile, ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { toastManager } from "~/components/ui/toast";
import { startClientSettingsOf } from "~/hooks/useSettings";
import type { AppRouter } from "~/router";
import { registerCommands } from "~/shortcuts/dispatcher";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { serverEnvironment } from "~/state/server";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "~/threadRoutes";
import {
  answerCrossing,
  askToCross,
  decideWay,
  learnHome,
  livesElsewhere,
  openProfile,
  profileElsewhere,
  profilesAtom,
  type ProfilePlace,
  readPlace,
  readLastPlace,
  readProfiles,
  rememberWindowProfile,
  tellRequestsOpenProfile,
} from "./profiles";
import { setOpenProfileOfWindow } from "./openProfileOfWindow";
import { ProfileTile } from "./profileLook";
import { isShownIn } from "./profiles.logic";

let router: AppRouter | null = null;

const asPlace = (target: ThreadRouteTarget | null): ProfilePlace | null =>
  target === null ? null : target.kind === "draft" ? { draftId: target.draftId } : target.threadRef;

const placeOnScreen = () =>
  asPlace(resolveThreadRouteTarget(router?.state.matches.at(-1)?.params ?? {}));

const placeAt = (pathname: string): ProfilePlace | null => {
  const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts.length !== 2) return null;
  // Any other page of two parts names no known thread.
  return asPlace(
    resolveThreadRouteTarget(
      parts[0] === "draft"
        ? { draftId: parts[1] }
        : { environmentId: parts[0], threadId: parts[1] },
    ),
  );
};

let note: string | undefined;
/** The way back is over once the user is somewhere else. */
const closeNote = () => {
  if (note !== undefined) toastManager.close(note);
  note = undefined;
};

/** Where a profile starts: where it was last, else at the thread it used last. */
function startOf(profile: Profile): ProfilePlace | null {
  const { profiles } = readProfiles();
  const last = readLastPlace(profile);
  const stored = last === undefined ? null : readPlace(last);
  const isGone =
    stored === null ||
    ("archivedAt" in stored && stored.archivedAt !== null) ||
    ("promotedTo" in stored && stored.promotedTo != null);
  if (last !== undefined && !isGone && isShownIn(stored, profile, profiles)) return last;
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

const routeTo = (place: ProfilePlace) =>
  "draftId" in place
    ? ({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(place.draftId) } as const)
    : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(place) } as const);

/**
 * Where a window without an address goes: to `greeted`, the thread of the folder the server was
 * started in, or, when that is another profile's, to where the open one was last.
 */
export async function routeForNewWindow(greeted: ScopedThreadRef) {
  const { open } = readProfiles();
  await learnHome(greeted);
  if (open === null || !livesElsewhere(greeted)) return routeTo(greeted);
  const last = readLastPlace(open);
  if (last !== undefined && !("draftId" in last)) await learnHome(last);
  const place = startOf(open);
  return place === null ? null : routeTo(place);
}

/** Opens a profile at `place`, or where the user left it. */
export function switchProfile(profile: Profile, place = startOf(profile)) {
  if (router === null || readProfiles().open?.id === profile.id) return;
  closeNote();
  openProfile(profile, placeOnScreen());
  void router.navigate(place === null ? { to: "/" } : routeTo(place));
}

export function switchToNextProfile() {
  const { profiles, open } = readProfiles();
  if (open === null) return;
  const index = profiles.findIndex(({ id }) => id === open.id);
  switchProfile(profiles[(index + 1) % profiles.length]!);
}

/** The route leads to a thread or draft of another profile, so that one opens. */
function follow(place: ProfilePlace, asked: boolean) {
  const profile = profileElsewhere(place);
  const { open } = readProfiles();
  if (profile === null || open === null) return;
  const from = placeOnScreen();
  closeNote();
  openProfile(profile, from);
  if (!asked) return;
  note = toastManager.add({
    type: "info",
    title: `Switched to ${profile.name}`,
    description: "This thread lives there.",
    // Its own color and symbol, as in the question before it.
    data: { leadingIcon: <ProfileTile profile={profile} filled small />, actionVariant: "outline" },
    actionProps: {
      children: `Back to ${open.name}`,
      onClick: () => switchProfile(open, from ?? undefined),
    },
  });
}

/** The further profiles whose settings the server sent, and how each was created. */
const profileStartsAtom = Atom.make((get) => {
  const environmentId = get(primaryEnvironmentIdAtom);
  const config = environmentId && get(serverEnvironment.configValueAtom(environmentId));
  return get(profilesAtom).flatMap(({ id }) => {
    const from = (config || undefined)?.profileSettings?.[id]?.appSettingsStart;
    return from === undefined ? [] : [{ id, from }];
  });
}).pipe(Atom.withLabel("web-profile-starts"));

/** While there are several profiles: the shortcuts, the question before crossing, and following. */
export function startProfileSwitching(appRouter: AppRouter) {
  router = appRouter;
  /** The latest way to a thread. One that still waits gives way to any newer step of the user's. */
  interface Attempt {
    allowed: string | null;
  }
  let attempt: Attempt = { allowed: null };
  const begin = (): Attempt => {
    answerCrossing(false);
    return (attempt = { allowed: null });
  };
  const stop = [
    appAtomRegistry.subscribe(
      profileStartsAtom,
      (starts) => {
        for (const { id, from } of starts)
          // Settings that can't be read are reported where they are read, and tried again there.
          void startClientSettingsOf(id, from).catch(() => undefined);
      },
      { immediate: true },
    ),
    // Every way to a thread passes here. Back and Forward retrace the user's own steps, unasked.
    appRouter.history.block({
      enableBeforeUnload: false,
      blockerFn: async ({ currentLocation, nextLocation, action }) => {
        // The page on screen keeping its own address up to date is no step of the user's.
        if (action === "REPLACE" && nextLocation.pathname === currentLocation.pathname)
          return false;
        const mine = begin();
        const to = placeAt(nextLocation.pathname);
        if (to === null || "draftId" in to || (action !== "PUSH" && action !== "REPLACE"))
          return false;
        const stays = async () => {
          await learnHome(to);
          if (mine !== attempt) return true;
          if (!livesElsewhere(to)) return false;
          const go = await askToCross(to);
          if (go) mine.allowed = scopedThreadKey(to);
          return !go || mine !== attempt;
        };
        return decideWay(stays());
      },
    }),
    appRouter.subscribe("onBeforeNavigate", ({ toLocation, pathChanged }) => {
      if (!pathChanged) return;
      const to = placeAt(toLocation.pathname);
      const { allowed } = attempt;
      begin();
      if (to !== null) follow(to, !("draftId" in to) && allowed === scopedThreadKey(to));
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
  stop.push(
    appAtomRegistry.subscribe(profilesAtom, tellRequestsOpenProfile, { immediate: true }),
    appAtomRegistry.subscribe(primaryEnvironmentIdAtom, tellRequestsOpenProfile),
    () => setOpenProfileOfWindow(null),
  );
  window.addEventListener("focus", rememberWindowProfile);
  return () => {
    for (const end of stop) end();
    begin();
    window.removeEventListener("focus", rememberWindowProfile);
    closeNote();
    router = null;
  };
}

/** For a thread that became known only after its route opened, as in a new window. */
export const followPlaceOnScreen = () => {
  const place = placeOnScreen();
  if (place !== null) follow(place, false);
};
