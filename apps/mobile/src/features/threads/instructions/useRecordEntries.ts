import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo, useState } from "react";

import { appAtomRegistry } from "../../../state/atom-registry";
import { threadRecordRead } from "../../../state/thread-record";
import { mergeRecordPages } from "./recordEntries.logic";

const FIRST_PAGE: ReadonlyArray<number> = [0];

/**
 * The thread record's entries in force and proposals across the pages loaded so far, read only while `enabled`. Load
 * more appends the next page; refresh rereads every loaded page, so resolving one proposal keeps
 * the later pages' entries listed.
 */
export function useRecordEntries(threadRef: ScopedThreadRef, enabled: boolean) {
  const { environmentId, threadId } = threadRef;
  const threadKey = `${environmentId}:${threadId}`;
  const [pagination, setPagination] = useState({ threadKey, cursors: FIRST_PAGE });
  const cursors = pagination.threadKey === threadKey ? pagination.cursors : FIRST_PAGE;
  const pageAtoms = useMemo(
    () =>
      enabled
        ? cursors.map((after) =>
            threadRecordRead({
              environmentId,
              input: { threadId, view: "current", ...(after === 0 ? {} : { after }) },
            }),
          )
        : [],
    [enabled, cursors, environmentId, threadId],
  );
  const pagesAtom = useMemo(
    () =>
      Atom.make((get) => pageAtoms.map((atom) => get(atom))).pipe(
        Atom.withLabel(`mobile:thread-record-pages:${threadKey}`),
      ),
    [pageAtoms, threadKey],
  );
  const results = useAtomValue(pagesAtom);
  const { active, proposals, next } = mergeRecordPages(
    results.map((result) => AsyncResult.getOrElse(result, () => null)),
  );
  const failed = results.find((result) => result._tag === "Failure");
  const failure = failed?._tag === "Failure" ? Cause.squash(failed.cause) : null;
  return {
    active,
    proposals,
    hasMore: next !== null,
    isPending: results.some((result) => result.waiting),
    error:
      failure === null
        ? null
        : failure instanceof Error && failure.message.trim().length > 0
          ? failure.message
          : "The thread record could not be read.",
    loadMore: () => {
      if (next === null) return;
      setPagination({
        threadKey,
        cursors: cursors.includes(next) ? cursors : [...cursors, next],
      });
    },
    refresh: () => {
      for (const atom of pageAtoms) appAtomRegistry.refresh(atom);
    },
  };
}
