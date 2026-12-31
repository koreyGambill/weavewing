import type { ScopedThreadRef } from "@weave/contracts";

import { useQuietThreadShell, useVisibleThreadShells } from "../state/entities";
import { useProfiles } from "./profiles";
import { homeOf, threadsIn } from "./profiles.logic";

/**
 * The threads to pick from for a profile's work: its own and its visitors. What is picked goes to
 * an agent, or is tied to the profile, whose agents cannot read another one's threads. A pick for
 * `forThread` follows that thread's home, which is not the open profile while the thread visits.
 */
export function usePickableThreadShells(enabled = true, forThread: ScopedThreadRef | null = null) {
  const { profiles, open } = useProfiles();
  const thread = useQuietThreadShell(open === null ? null : forThread);
  const profile = open && thread ? (homeOf(thread, profiles) ?? open) : open;
  return threadsIn(useVisibleThreadShells(enabled), profile, profiles);
}
