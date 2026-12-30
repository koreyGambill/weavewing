import { useAtomValue } from "@effect/atom-react";
import { useParams, useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useEffect, useRef } from "react";

import { useThreadShell } from "~/state/entities";
import { resolveThreadRouteRef } from "~/threadRoutes";
import { CrossingDialog } from "./CrossingDialog";
import { profilesAtom, rememberProfiles } from "./profiles";
import { followPlaceOnScreen, startProfileSwitching } from "./switchProfile";

/** Runs once beside the workspace. With one profile it does nothing. */
export function ProfileSwitching() {
  const profiles = useAtomValue(profilesAtom);
  const router = useRouter();
  const several = profiles.length > 0;
  const params = useParams({ strict: false });
  const route = resolveThreadRouteRef(params);
  const loaded = useThreadShell(several ? route : null) !== null;
  // A draft is stored here, so it is known from the start.
  const known = loaded || params.draftId !== undefined;
  const routeKey = route === null ? (params.draftId ?? null) : scopedThreadKey(route);
  const followed = useRef<string | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the last known profiles in browser storage for the next start
  useEffect(() => rememberProfiles(profiles), [profiles]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers shortcuts and a navigation guard with the router
  useEffect(() => (several ? startProfileSwitching(router) : undefined), [several, router]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a window opened at a thread learns that thread's profile only when its server answers
  useEffect(() => {
    // Once per thread, so moving the open one to another profile does not take the user along.
    if (!several || !known || followed.current === routeKey) return;
    followed.current = routeKey;
    followPlaceOnScreen();
  }, [several, known, routeKey]);
  return several ? <CrossingDialog /> : null;
}
