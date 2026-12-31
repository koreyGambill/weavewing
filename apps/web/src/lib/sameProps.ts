import * as Equal from "effect/Equal";

/**
 * Compares props by what is in them, for `memo`. The copies leave out the hidden `key` React adds
 * while developing, which logs an error when read.
 */
export const sameProps = <Props extends object>(before: Props, after: Props) =>
  Equal.equals({ ...before }, { ...after });
