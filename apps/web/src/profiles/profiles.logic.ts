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
