import {
  connectionStatusTitle,
  type EnvironmentPresentation,
} from "@weave/client-runtime/connection";
import type { EnvironmentId } from "@weave/contracts";

export type RunningBuild = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Set only when another known server shares the label, so the two rows stay apart. */
  readonly distinguisher: string | null;
  /** Null unless the server is connected now: a cached config may describe an earlier build. */
  readonly live: { readonly version: string; readonly commit: string | null } | null;
  readonly status: string;
};

type Source = Pick<EnvironmentPresentation, "entry" | "connection" | "serverConfig"> & {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
};

/** Every known server, connected ones first, naming only what a live connection reports. */
export function runningBuilds(environments: readonly Source[]): RunningBuild[] {
  return environments
    .map((environment): RunningBuild => {
      const connected = environment.entry.enabled && environment.connection.phase === "connected";
      const config = connected ? environment.serverConfig : null;
      const twins = environments.filter((other) => other.label === environment.label);
      const urlIsUnique =
        environment.displayUrl !== null &&
        twins.filter((twin) => twin.displayUrl === environment.displayUrl).length === 1;
      return {
        environmentId: environment.environmentId,
        label: environment.label,
        distinguisher:
          twins.length < 2
            ? null
            : urlIsUnique
              ? environment.displayUrl
              : environment.environmentId,
        live: config
          ? {
              version: config.environment.serverVersion,
              commit: config.sourceCommit ?? null,
            }
          : null,
        status: !environment.entry.enabled
          ? "Disabled"
          : connectionStatusTitle(environment.connection),
      };
    })
    .toSorted((a, b) => Number(b.live !== null) - Number(a.live !== null));
}

/** The stated revision as a lowercase commit or abbreviation, or null for any other text. */
export function statedCommit(revision: string): string | null {
  const value = revision.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(value) ? value : null;
}

export type RevisionMatch = "same" | "prefix" | "different";

/** Only a full 40-character commit can be the same build; a shorter one is at most a prefix. */
export function compareRevision(stated: string, running: string): RevisionMatch {
  if (stated.length === 40) return stated === running ? "same" : "different";
  return running.startsWith(stated) ? "prefix" : "different";
}
