import type { OlderSettledScope } from "@weave/client-runtime/state/threads";
import type { EnvironmentId, Group, GroupProjection, Profile, ProfileId } from "@weave/contracts";

/** The user's profiles and the open one, which is null while there is only one. */
export interface ProfileView {
  readonly profiles: ReadonlyArray<Profile>;
  readonly open: Profile | null;
}

/** What says where a thread, arc or folder belongs. Without a known home it is the first profile's. */
interface Homed {
  readonly homeProfileId?: ProfileId | undefined;
  readonly shownInProfileIds?: ReadonlyArray<ProfileId> | undefined;
}

export const firstProfile = (profiles: ReadonlyArray<Profile>) =>
  profiles.find(({ first }) => first) ?? profiles[0];

export const homeOf = (item: Homed, profiles: ReadonlyArray<Profile>) =>
  profiles.find(({ id }) => id === item.homeProfileId) ?? firstProfile(profiles);

/** Whether a profile lists a thread: at home there, or visiting. */
export const isShownIn = (item: Homed, profile: Profile, profiles: ReadonlyArray<Profile>) =>
  homeOf(item, profiles)?.id === profile.id ||
  item.shownInProfileIds?.includes(profile.id) === true;

/** The threads a profile lists. Without profiles, the very list that came in. */
export const threadsIn = <T extends Homed>(
  threads: ReadonlyArray<T>,
  open: Profile | null,
  profiles: ReadonlyArray<Profile>,
): ReadonlyArray<T> =>
  open === null ? threads : threads.filter((thread) => isShownIn(thread, open, profiles));

/**
 * The older settled threads a profile lists. Those of another computer know no profile of this
 * one, so they are the first one's.
 */
export function scopeIn(
  scope: OlderSettledScope,
  open: Profile | null,
  primary: EnvironmentId | null,
): ReadonlyArray<OlderSettledScope> {
  if (open === null) return [scope];
  if (scope.environmentId !== primary) return open.first ? [scope] : [];
  return [{ ...scope, profile: { id: open.id, first: open.first } }];
}

/**
 * The one profile that can use another computer, by name, or null when the open one can use
 * `environmentId`. Other computers know no profiles, so what starts there is the first one's.
 */
export function onlyProfileOn(
  environmentId: EnvironmentId,
  primary: EnvironmentId | null,
  { profiles, open }: ProfileView,
): string | null {
  if (open === null || open.first || environmentId === primary) return null;
  return firstProfile(profiles)?.name ?? null;
}

export const onlyInLabel = (profileName: string) => `Only in ${profileName} for now`;

/** The arcs and folders of a profile. Those inside others follow the one at the top. */
export function groupsIn(
  projections: ReadonlyMap<EnvironmentId, GroupProjection>,
  open: Profile | null,
  profiles: ReadonlyArray<Profile>,
): ReadonlyMap<EnvironmentId, GroupProjection> {
  if (open === null) return projections;
  return new Map(
    [...projections].map(([environmentId, projection]) => {
      const byId = new Map(projection.groups.map((group) => [group.id, group]));
      const top = (group: Group): Group => {
        const seen = new Set<string>();
        let current = group;
        while (current.parentId !== null && !seen.has(current.id)) {
          seen.add(current.id);
          const parent = byId.get(current.parentId);
          if (parent === undefined) break;
          current = parent;
        }
        return current;
      };
      const groups = projection.groups.filter(
        (group) => homeOf(top(group), profiles)?.id === open.id,
      );
      const kept = new Set(groups.map(({ id }) => id));
      const memberships = projection.memberships.filter(({ groupId }) => kept.has(groupId));
      return [environmentId, { ...projection, groups, memberships }];
    }),
  );
}
