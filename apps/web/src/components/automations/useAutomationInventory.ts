import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";

import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { AutomationEntry } from "./automationsTool.logic";

const automationListsAtom = environmentAtomList("web-automations-tool-lists", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

const deletePermissionsAtom = environmentAtomList(
  "web-automations-tool-delete-permissions",
  serverEnvironment.deleteScheduledTask.permissionAtom,
);

const upsertPermissionsAtom = environmentAtomList(
  "web-automations-tool-upsert-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

export interface AutomationInventory {
  readonly entries: ReadonlyArray<AutomationEntry>;
  readonly timeZones: ReadonlyMap<EnvironmentId, string | undefined>;
  /** Environments whose list has not arrived yet. */
  readonly loading: ReadonlyArray<EnvironmentId>;
  readonly errors: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly error: string }>;
}

/** Every listed environment's automations, from one live subscription per environment. */
export function useAutomationInventory(
  environmentIds: ReadonlyArray<EnvironmentId>,
): AutomationInventory {
  const results = useAtomValue(automationListsAtom(environmentIdsKey(environmentIds)));
  const entries: AutomationEntry[] = [];
  const timeZones = new Map<EnvironmentId, string | undefined>();
  const loading: EnvironmentId[] = [];
  const errors: Array<{ environmentId: EnvironmentId; error: string }> = [];
  environmentIds.forEach((environmentId, index) => {
    const result = results[index];
    if (result === undefined) return;
    const data = AsyncResult.getOrElse(result, () => null);
    if (result._tag === "Failure" && data === null) {
      errors.push({ environmentId, error: formatEnvironmentQueryError(result.cause) });
    } else if (data === null) {
      loading.push(environmentId);
    } else {
      timeZones.set(environmentId, data.timeZone);
      for (const task of data.tasks) entries.push({ environmentId, task });
    }
  });
  return { entries, timeZones, loading, errors };
}

/** The environments among `environmentIds` where this connection may delete automations. */
export function useDeletableEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlySet<EnvironmentId> {
  const allowed = useAtomValue(deletePermissionsAtom(environmentIdsKey(environmentIds)));
  return new Set(environmentIds.filter((_id, index) => allowed[index] === true));
}

/** The environments among `environmentIds` where this connection may create automations. */
export function useCreatableEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlySet<EnvironmentId> {
  const allowed = useAtomValue(upsertPermissionsAtom(environmentIdsKey(environmentIds)));
  return new Set(environmentIds.filter((_id, index) => allowed[index] === true));
}
