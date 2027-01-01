import * as Cause from "effect/Cause";
import * as Context from "effect/Context";

/** The computer that had a request and dropped out before it answered. */
class UnansweredBy extends Context.Service<UnansweredBy, string>()(
  "@weave/client-runtime/errors/unanswered/UnansweredBy",
) {}

/**
 * Notes the computer on a request that its lost connection ended. It stays an interruption: only
 * the computer knows whether the request arrived, and callers rely on telling that from a failure.
 */
export const noteUnanswered = <E>(cause: Cause.Cause<E>, computer: string): Cause.Cause<E> =>
  Cause.annotate(cause, Context.make(UnansweredBy, computer));

export const unansweredBy = (cause: Cause.Cause<unknown>): string | undefined =>
  Context.getOrUndefined(Cause.annotations(cause), UnansweredBy);

/** `Cause.squash` for text that people read: an interruption says only what is known. */
export function squashCause(cause: Cause.Cause<unknown>): unknown {
  if (!Cause.hasInterruptsOnly(cause)) return Cause.squash(cause);
  const computer = unansweredBy(cause);
  return new Error(
    computer
      ? `${computer} didn't answer, so it's unclear whether this worked.`
      : "This was interrupted, so it's unclear whether it worked.",
  );
}

/**
 * `squashCause` for loading, which changes nothing and so leaves nothing unclear. `next` says what
 * the reader can do on this screen, such as "Try again.".
 */
export function squashLoadCause(cause: Cause.Cause<unknown>, next?: string): unknown {
  if (!Cause.hasInterruptsOnly(cause)) return Cause.squash(cause);
  const computer = unansweredBy(cause);
  const sentence = computer ? `${computer} didn't answer.` : "Loading was interrupted.";
  return new Error(next ? `${sentence} ${next}` : sentence);
}
