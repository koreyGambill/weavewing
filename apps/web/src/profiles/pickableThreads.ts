import { useVisibleThreadShells } from "../state/entities";
import { useProfiles } from "./profiles";
import { threadsIn } from "./profiles.logic";

/**
 * The threads to pick from for this profile's work: its own and its visitors. What is picked goes
 * to an agent, or is tied to this profile, whose agents cannot read another one's threads.
 */
export function usePickableThreadShells(enabled = true) {
  const { profiles, open } = useProfiles();
  return threadsIn(useVisibleThreadShells(enabled), open, profiles);
}
