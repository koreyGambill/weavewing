import { EnvironmentAuthorizationError, ThreadWorkspaceError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export type AnswerArtifactView<A> =
  | { readonly kind: "ready"; readonly version: A }
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "missing" }
  | { readonly kind: "older-server" }
  | { readonly kind: "failed"; readonly message: string };

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isWorkspaceError = Schema.is(ThreadWorkspaceError);

// A server without the method answers with this defect, which arrives as a plain string.
const isUnknownMethod = (failure: unknown) =>
  String(failure instanceof Error ? failure.message : failure).startsWith("Unknown request tag:");

interface ArtifactRead<A> {
  readonly data: A | null;
  readonly failure: unknown;
  readonly error: string | null;
  /** The host answered without the read scope. */
  readonly denied: boolean;
}

/** What the artifact view shows for its read: the version, or why there is none. */
export function answerArtifactView<A>(read: ArtifactRead<A>): AnswerArtifactView<A> {
  if (read.denied || isAuthorizationError(read.failure)) return { kind: "denied" };
  if (read.error !== null) {
    if (isWorkspaceError(read.failure) && read.failure.code === "not_found")
      return { kind: "missing" };
    if (isUnknownMethod(read.failure)) return { kind: "older-server" };
    return { kind: "failed", message: read.error };
  }
  return read.data === null ? { kind: "loading" } : { kind: "ready", version: read.data };
}

/**
 * The view for one chosen version: a server that answers with another version than the one asked
 * for (one that ignores `version`) is treated as missing that version rather than mislabelled.
 */
export function artifactVersionView<A extends { readonly version: number }>(
  read: ArtifactRead<A>,
  chosen: number | null,
): AnswerArtifactView<A> {
  const view = answerArtifactView(read);
  return chosen !== null && view.kind === "ready" && view.version.version !== chosen
    ? { kind: "missing" }
    : view;
}

export interface ArtifactVersionNav {
  readonly current: number;
  readonly latest: number;
  readonly isLatest: boolean;
  /** The version Older shows, or undefined at the first version. */
  readonly older: number | undefined;
  /** The version Newer shows, null for the latest, or undefined when already there. */
  readonly newer: number | null | undefined;
}

/**
 * The version controls for an artifact whose versions run contiguously from 1 to `latest`, with
 * `chosen` null while the latest is shown. Null hides them: the latest is unknown, or it is the
 * only version.
 */
export function artifactVersionNav(
  chosen: number | null,
  latest: number | null,
): ArtifactVersionNav | null {
  if (latest === null || (chosen === null && latest < 2)) return null;
  const current = chosen ?? latest;
  return {
    current,
    latest,
    isLatest: chosen === null,
    older: current > 1 ? current - 1 : undefined,
    // Stepping onto the latest reads it unpinned, so a version written meanwhile still shows.
    newer: current >= latest ? undefined : current + 1 >= latest ? null : current + 1,
  };
}
