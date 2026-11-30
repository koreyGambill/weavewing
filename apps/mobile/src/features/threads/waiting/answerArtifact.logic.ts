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

/** What the artifact view shows for its read: the version, or why there is none. */
export function answerArtifactView<A>(read: {
  readonly data: A | null;
  readonly failure: unknown;
  readonly error: string | null;
  /** The host answered without the read scope. */
  readonly denied: boolean;
}): AnswerArtifactView<A> {
  if (read.denied || isAuthorizationError(read.failure))
    return { kind: "denied" };
  if (read.error !== null) {
    if (isWorkspaceError(read.failure) && read.failure.code === "not_found")
      return { kind: "missing" };
    if (isUnknownMethod(read.failure)) return { kind: "older-server" };
    return { kind: "failed", message: read.error };
  }
  return read.data === null ? { kind: "loading" } : { kind: "ready", version: read.data };
}
