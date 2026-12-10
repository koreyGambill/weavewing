/**
 * How a relink ended. Before the link call nothing has changed; once the target has been
 * asked to accept the link, it may already have replaced the old credential, so a failure
 * from then on leaves the access uncertain.
 */
export type RelinkOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "unchanged"; readonly message: string }
  | { readonly kind: "uncertain"; readonly message: string };

export async function runRelink(input: {
  readonly from: string;
  readonly to: string;
  /**
   * What the source holds now: a level in words, such as "Full access", a link that is expired or
   * refused and so grants nothing, or null when that is uncertain.
   */
  readonly current: { readonly holds: string } | { readonly broken: "expired" | "refused" } | null;
  readonly hasAddress: boolean;
  readonly mint: () => Promise<{ readonly code: string } | { readonly failure: string }>;
  readonly link: (code: string) => Promise<{ readonly failure: string } | null>;
}): Promise<RelinkOutcome> {
  const { from, to, current } = input;
  if (!input.hasAddress) {
    return { kind: "unchanged", message: `${from} has no address for ${to}. Nothing changed.` };
  }
  const minted = await input.mint();
  if ("failure" in minted) {
    return {
      kind: "unchanged",
      message: `Could not get a code from ${to}: ${minted.failure} ${
        current === null
          ? `Nothing changed, so ${from}'s access there is still uncertain.`
          : "broken" in current
            ? `Nothing changed, so ${from}'s link there is still ${current.broken} and gives it no access.`
            : `Nothing changed; ${from} still has ${current.holds} there.`
      }`,
    };
  }
  const linked = await input.link(minted.code);
  if (linked === null) return { kind: "done" };
  return {
    kind: "uncertain",
    message: `${to} issued a code, but ${from} could not save the link: ${linked.failure} ${to} may already have ended the old link, so ${from}'s access there is uncertain.`,
  };
}

/**
 * Which lines stay uncertain after a change. Only a change that completed learned the real
 * level; one that failed before changing anything leaves an earlier uncertainty in place.
 */
export function settleUncertain<Entry>(
  current: ReadonlyMap<string, Entry>,
  key: string,
  outcome: RelinkOutcome["kind"],
  entry: Entry,
): ReadonlyMap<string, Entry> {
  if (outcome === "unchanged" || (outcome === "done" && !current.has(key))) return current;
  const next = new Map(current);
  if (outcome === "uncertain") next.set(key, entry);
  else next.delete(key);
  return next;
}
