import type { ExecutionEnvironmentDescriptor } from "@weave/contracts";

/**
 * Replay does not refresh what the server worked out without an event, so drift grows with the age
 * of the last full answer.
 */
const RESUME_MAX_AGE_MILLIS = 12 * 60 * 60 * 1000;

export interface ServerBuild {
  readonly serverVersion: string;
  /** Migrations rewrite projections without events, so a migrated server reloads. */
  readonly databaseMigration: number | null;
}

/** The full answer that held rows descend from. Changes on top of it do not renew it. */
export interface ResumeOrigin extends ServerBuild {
  readonly snapshotAt: number;
}

export const serverBuild = (
  environment: Pick<ExecutionEnvironmentDescriptor, "serverVersion" | "databaseMigration">,
): ServerBuild => ({
  serverVersion: environment.serverVersion,
  databaseMigration: environment.databaseMigration ?? null,
});

/** Whether to ask only for changes. The thread list and the arcs and goals both decide here. */
export function canResumeOnBuild(origin: ResumeOrigin, build: ServerBuild, now: number): boolean {
  const age = now - origin.snapshotAt;
  return (
    origin.serverVersion === build.serverVersion &&
    origin.databaseMigration === build.databaseMigration &&
    age >= 0 &&
    age < RESUME_MAX_AGE_MILLIS
  );
}
