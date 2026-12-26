import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { GroupProjection, GroupStreamItem } from "./groups.ts";

const wire = Schema.encodeUnknownSync(GroupStreamItem);
const read = Schema.decodeSync(GroupStreamItem);
const readFull = Schema.decodeSync(GroupProjection);
const readOlderRequest = Schema.decodeUnknownSync(Schema.Struct({}));
const list = { sequence: 4, groups: [], memberships: [] };

it("tells changes from a full list, which older apps still read", () => {
  const changes = {
    ...list,
    kind: "changes",
    afterSequence: 3,
    removedGroupIds: ["00000000-0000-4000-8000-000000000001"],
    removedMembershipIds: [],
  };
  expect(read(wire(changes))).toEqual(changes);
  expect(read(wire(list))).toEqual(list);
  expect(readFull(wire(list))).toEqual(list);
});

it("is not refused by an older server, whose request had no fields", () => {
  expect(() => readOlderRequest({ changes: true, afterSequence: 3 })).not.toThrow();
});
