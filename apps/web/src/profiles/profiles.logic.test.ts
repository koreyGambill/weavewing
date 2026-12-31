import {
  EnvironmentId,
  GroupId,
  type GroupProjection,
  type Profile,
  ProfileId,
} from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { groupsIn, homeOf, isShownIn, onlyProfileOn, scopeIn, threadsIn } from "./profiles.logic";

const profile = (id: string, first: boolean): Profile => ({
  id: ProfileId.make(id),
  name: id,
  symbol: "home",
  color: "sky",
  first,
});
const work = profile("work", true);
const personal = profile("personal", false);
const profiles = [personal, work];

it("puts what names no profile, or one that is gone, into the first", () => {
  expect(homeOf({}, profiles)).toBe(work);
  expect(homeOf({ homeProfileId: ProfileId.make("gone") }, profiles)).toBe(work);
  expect(homeOf({ homeProfileId: personal.id }, profiles)).toBe(personal);
});

it("lists a thread at home and where it visits, and everything while there is one profile", () => {
  const visitor = { homeProfileId: personal.id, shownInProfileIds: [work.id] };
  const threads = [{}, { homeProfileId: personal.id }, visitor];
  expect(threadsIn(threads, work, profiles)).toEqual([{}, visitor]);
  expect(threadsIn(threads, personal, profiles)).toEqual([threads[1], visitor]);
  expect(isShownIn({}, personal, profiles)).toBe(false);
  expect(threadsIn(threads, null, [])).toBe(threads);
});

it("keeps arcs and folders with the one at the top, also in a loop", () => {
  const id = (n: number) => GroupId.make(`${`${n}`.repeat(8)}-1111-4111-8111-111111111111`);
  const group = (n: number, parent: number | null, home?: ProfileId) => ({
    id: id(n),
    parentId: parent === null ? null : id(parent),
    ...(home === undefined ? {} : { homeProfileId: home }),
  });
  const environment = EnvironmentId.make("e");
  const projection = {
    sequence: 1,
    groups: [group(1, null, personal.id), group(2, 1), group(3, null), group(4, 5), group(5, 4)],
    memberships: [{ groupId: id(2) }, { groupId: id(3) }],
  } as unknown as GroupProjection;
  const projections = new Map([[environment, projection]]);
  const ids = (open: Profile) => {
    const kept = groupsIn(projections, open, profiles).get(environment)!;
    return [kept.groups.map((each) => each.id), kept.memberships.map(({ groupId }) => groupId)];
  };
  expect(ids(personal)).toEqual([[id(1), id(2)], [id(2)]]);
  expect(ids(work)).toEqual([[id(3), id(4), id(5)], [id(3)]]);
  expect(groupsIn(projections, null, [])).toBe(projections);
});

it("leaves other computers to the first profile", () => {
  const [here, there] = [EnvironmentId.make("here"), EnvironmentId.make("there")];
  expect(onlyProfileOn(there, here, { profiles, open: personal })).toBe("work");
  expect(onlyProfileOn(here, here, { profiles, open: personal })).toBeNull();
  expect(onlyProfileOn(there, here, { profiles, open: work })).toBeNull();
  expect(onlyProfileOn(there, here, { profiles: [], open: null })).toBeNull();

  const scope = { environmentId: there, projectIds: null };
  expect(scopeIn(scope, personal, here)).toEqual([]);
  expect(scopeIn(scope, work, here)).toEqual([scope]);
  expect(scopeIn(scope, null, here)).toEqual([scope]);
});
