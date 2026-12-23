import { EnvironmentId, ProjectId, GroupImportInput } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { planLegacyGroupImport } from "./useServerThreadGroups";

const environmentId = EnvironmentId.make("home");
const projectId = ProjectId.make("project");
const encodeGroupImport = Schema.encodeSync(Schema.fromJsonString(GroupImportInput));

it("retries a pending legacy import with its original command and group IDs", () => {
  const projects = [{ id: projectId, environmentId }];
  const groups = [{ id: "old", name: "Planning", threadKeys: ["home:a"], collapsed: true }];
  const planned = planLegacyGroupImport(groups, projects, environmentId, null)!;
  const stored = encodeGroupImport(planned);
  const replay = planLegacyGroupImport(
    [{ ...groups[0]!, threadKeys: ["home:b"] }],
    projects,
    environmentId,
    stored,
  );
  expect(replay).toEqual(planned);
  expect(planLegacyGroupImport(groups, projects, environmentId, "done")).toBeNull();
});
