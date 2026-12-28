import { useAtomValue } from "@effect/atom-react";
import {
  MIN_GROUP_SEARCH_LENGTH,
  WS_METHODS,
  type EnvironmentId,
  type GroupId,
} from "@weave/contracts";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { connectedGroupReadStatesAtom } from "../../state/groups";
import { useDebouncedValue } from "../../state/queries";

/** A goal its server found by reported evidence, and the line that says so. */
export interface EvidenceHit {
  readonly environmentId: EnvironmentId;
  readonly goalId: GroupId;
  readonly line: string;
}
export interface EvidenceSearch {
  readonly hits: readonly EvidenceHit[];
  /** An answer to this very text is still to come. */
  readonly searching: boolean;
}

const NOTHING: EvidenceSearch = { hits: [], searching: false };
const SEARCHING: EvidenceSearch = { hits: [], searching: true };

const groupSearchQuery = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:search",
  tag: WS_METHODS.groupsSearch,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
});

const nothingAtom = Atom.make(NOTHING);
/** By its text, so an answer to an earlier text can never stand for a later one. */
const evidenceSearchAtom = Atom.family((query: string) =>
  Atom.make((get): EvidenceSearch => {
    const results = get(connectedGroupReadStatesAtom).flatMap(({ environmentId, state }) =>
      state.kind === "readable"
        ? [{ environmentId, result: get(groupSearchQuery({ environmentId, input: { query } })) }]
        : [],
    );
    return {
      // A server that fails or predates this search adds nothing; what the browser found stays.
      hits: results.flatMap(({ environmentId, result }) =>
        AsyncResult.getOrElse(result, () => ({ hits: [] })).hits.map((hit) => ({
          environmentId,
          ...hit,
        })),
      ),
      searching: results.some(({ result }) => AsyncResult.isInitial(result)),
    };
  }),
);

/** Asks the connected servers for goals by their evidence once typing pauses. */
export function useEvidenceSearch(query: string): EvidenceSearch {
  const asked = useDebouncedValue(query, 250);
  const search = useAtomValue(
    asked.length >= MIN_GROUP_SEARCH_LENGTH ? evidenceSearchAtom(asked) : nothingAtom,
  );
  if (query.length < MIN_GROUP_SEARCH_LENGTH) return NOTHING;
  return asked === query ? search : SEARCHING;
}
