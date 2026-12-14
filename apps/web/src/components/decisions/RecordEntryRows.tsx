import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  decisionScopeLabel,
  type DecisionScopeOption,
  type DecisionSourceThread,
  type ScopedThreadRef,
  type ThreadRecordDraft,
  type ThreadRecordEntry,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { Link } from "@tanstack/react-router";
import { NotebookPenIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { HelpButton } from "../questions/ThreadCardShell";
import { SideToolTime, useSideToolPreferences } from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { entryDraft, ThreadRecordEditor } from "../threadRecord/ThreadRecordEditor";
import {
  threadRecordRescope,
  threadRecordRetire,
  threadRecordRevise,
} from "../threadRecord/threadRecordState";
import { ScopeChangeForm } from "./DecisionEditors";
import { recordEntryScope, recordKindLabel } from "./decisionsView.logic";

const READ_ONLY_HELP = "This connection can’t change the thread record.";

/** The element id of a record entry in the Decisions panel, for links that open it. */
export const recordEntryElementId = (id: string) => `decisions-record-${id}`;

function toastResult(result: AtomCommandResult<unknown, unknown>, success: string) {
  toastManager.add(
    stackedThreadToast(
      result._tag === "Success"
        ? { type: "success", title: success }
        : {
            type: "error",
            title: "Could not update the thread record",
            description: formatEnvironmentQueryError(result.cause),
          },
    ),
  );
}

/** The writes a record entry row makes, each reporting through a toast and `onChanged`. */
function useRecordWrites(threadRef: ScopedThreadRef, onChanged: () => void) {
  const { environmentId } = threadRef;
  const canRevise = useAtomValue(threadRecordRevise.permissionAtom(environmentId));
  const canRetire = useAtomValue(threadRecordRetire.permissionAtom(environmentId));
  const revise = useAtomCommand(threadRecordRevise);
  const retire = useAtomCommand(threadRecordRetire);
  const [busy, setBusy] = useState(false);

  async function run<A>(
    write: () => Promise<AtomCommandResult<A, unknown>>,
    success: string,
  ): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    const result = await write();
    setBusy(false);
    toastResult(result, success);
    onChanged();
    return result._tag === "Success";
  }

  return {
    busy,
    canRevise,
    canRetire,
    save: (entry: ThreadRecordEntry, draft: ThreadRecordDraft, success: string) =>
      run(
        () =>
          revise({
            environmentId,
            input: {
              threadId: entry.threadId,
              id: entry.id,
              expectedRevision: entry.revision,
              entry: draft,
            },
          }),
        success,
      ),
    retire: (entry: ThreadRecordEntry, success: string) =>
      run(
        () =>
          retire({
            environmentId,
            input: { threadId: entry.threadId, id: entry.id, expectedRevision: entry.revision },
          }),
        success,
      ),
  };
}

/** The kind, label and full wording every record entry shows. */
function RecordEntryText({ entry }: { readonly entry: ThreadRecordEntry }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <NotebookPenIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <Badge variant="outline" size="sm">
          {recordKindLabel(entry)}
        </Badge>
        <span className="min-w-0 font-medium wrap-anywhere">
          {withoutInvisibleCharacters(entry.label)}
        </span>
      </div>
      <p className="ml-5.5 text-sm wrap-anywhere whitespace-pre-wrap">
        {withoutInvisibleCharacters(entry.text)}
      </p>
    </div>
  );
}

/** What the entry covers, until when, and the thread it came from when that is another one. */
function RecordEntryMeta({
  entry,
  threadRef,
  sources,
}: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
}) {
  const utc = useSideToolPreferences((state) => state.utc);
  const source =
    entry.threadId === threadRef.threadId
      ? null
      : sources.find(({ threadId }) => threadId === entry.threadId);
  const sourceTitle = source ? withoutInvisibleCharacters(source.title) : "";
  return (
    <p className="ml-5.5 flex min-w-0 flex-wrap items-baseline gap-x-1 text-muted-foreground">
      <span className="min-w-0 wrap-anywhere">
        For {withoutInvisibleCharacters(entry.appliesTo)}
      </span>
      <span aria-hidden>·</span>
      {entry.until === undefined ? (
        <span className="shrink-0">Standing</span>
      ) : (
        <span className="shrink-0">
          Until <SideToolTime value={entry.until} utc={utc} />
        </span>
      )}
      {entry.threadId === threadRef.threadId ? null : (
        <>
          <span aria-hidden>·</span>
          <span className="flex min-w-0 max-w-full items-baseline gap-x-1">
            <span className="shrink-0">From</span>
            <span className="flex min-w-0 [&>*]:max-w-full [&>*]:min-w-0">
              <Button
                variant="link"
                size="micro"
                render={
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(
                      scopeThreadRef(threadRef.environmentId, entry.threadId),
                    )}
                  />
                }
              >
                <span className="truncate">
                  {sourceTitle === "" ? "another thread" : sourceTitle}
                </span>
              </Button>
            </span>
            {source?.archived ? <span className="shrink-0">(archived)</span> : null}
          </span>
        </>
      )}
    </p>
  );
}

/**
 * A thread record entry in force, in the reach group its scope puts it in: Change scope and Edit
 * for this thread's own entries, and Withdraw.
 */
export function RecordInForceRow({
  entry,
  threadRef,
  scopes,
  sources,
  focused,
  onFocused,
  onChanged,
  onReachChanged,
}: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  /** Another surface asked to show this entry: it is scrolled to and focused once. */
  readonly focused: boolean;
  readonly onFocused: () => void;
  readonly onChanged: () => void;
  readonly onReachChanged: () => void;
}) {
  const writes = useRecordWrites(threadRef, onChanged);
  const canRescope = useAtomValue(threadRecordRescope.permissionAtom(threadRef.environmentId));
  const rescope = useAtomCommand(threadRecordRescope);
  const utc = useSideToolPreferences((state) => state.utc);
  const [mode, setMode] = useState<"edit" | "scope" | null>(null);
  const own = entry.threadId === threadRef.threadId;
  const scope = recordEntryScope(entry);
  const name = withoutInvisibleCharacters(entry.label);
  return (
    <li
      id={recordEntryElementId(entry.id)}
      tabIndex={-1}
      aria-label={`${recordKindLabel(entry)} ${name}, in force`}
      className="border-b px-2.5 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      ref={
        focused
          ? (node) => {
              if (node === null) return;
              node.scrollIntoView({ block: "nearest" });
              node.focus({ preventScroll: true });
              onFocused();
            }
          : undefined
      }
    >
      <RecordEntryText entry={entry} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <RecordEntryMeta entry={entry} threadRef={threadRef} sources={sources} />
        </div>
        <span className="flex shrink-0 items-center gap-1">
          {own ? (
            <HelpButton
              help={
                canRescope
                  ? "Choose another scope and see who it reaches before saving."
                  : READ_ONLY_HELP
              }
              variant="ghost-muted"
              aria-pressed={mode === "scope"}
              disabled={!canRescope || writes.busy}
              onClick={() => setMode(mode === "scope" ? null : "scope")}
            >
              Change scope
            </HelpButton>
          ) : null}
          {own ? (
            <HelpButton
              help={writes.canRevise ? "Change its wording, coverage or end date." : READ_ONLY_HELP}
              variant="ghost-muted"
              aria-pressed={mode === "edit"}
              disabled={!writes.canRevise || writes.busy}
              onClick={() => setMode(mode === "edit" ? null : "edit")}
            >
              Edit
            </HelpButton>
          ) : null}
          <HelpButton
            help={
              writes.canRetire
                ? `Stop applying it ${scope.kind === "thread" ? "in this thread" : `for ${decisionScopeLabel(scope)}`} from the next turn. History can restore it.`
                : READ_ONLY_HELP
            }
            variant="ghost-muted"
            disabled={!writes.canRetire || writes.busy}
            onClick={() => void writes.retire(entry, `${name} withdrawn`)}
          >
            Withdraw
          </HelpButton>
        </span>
      </div>
      {mode === "edit" ? (
        <ThreadRecordEditor
          entry={entry}
          utc={utc}
          busy={writes.busy}
          canSave={writes.canRevise}
          onSave={(draft) =>
            void writes.save(entry, draft, `${name} saved`).then((saved) => {
              if (saved) setMode(null);
            })
          }
          onCancel={() => setMode(null)}
        />
      ) : null}
      {mode === "scope" ? (
        <ScopeChangeForm
          name={name}
          current={scope}
          scopes={scopes}
          canSave={canRescope}
          savedNote={`${name} keeps its wording and end date. Threads the new scope reaches receive it from their next turn.`}
          save={(next, accepted) =>
            rescope({
              environmentId: threadRef.environmentId,
              input: {
                threadId: entry.threadId,
                id: entry.id,
                expectedRevision: entry.revision,
                scope: next,
                ...accepted,
              },
            })
          }
          onChanged={(changed) => {
            setMode(null);
            toastResult(
              { _tag: "Success", value: changed },
              `${name} now applies to ${decisionScopeLabel(recordEntryScope(changed))}`,
            );
            onChanged();
          }}
          onReachChanged={onReachChanged}
          onCancel={() => setMode(null)}
        />
      ) : null}
    </li>
  );
}

/**
 * An agent's thread record proposal: it applies only once the user confirms it, as written or
 * after editing, and Discard drops it.
 */
export function RecordProposalCard({
  entry,
  threadRef,
  focused,
  onFocused,
  onChanged,
}: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly focused: boolean;
  readonly onFocused: () => void;
  readonly onChanged: () => void;
}) {
  const writes = useRecordWrites(threadRef, onChanged);
  const utc = useSideToolPreferences((state) => state.utc);
  const [editing, setEditing] = useState(false);
  const name = withoutInvisibleCharacters(entry.label);
  return (
    <div
      id={recordEntryElementId(entry.id)}
      tabIndex={-1}
      role="group"
      aria-label={`${recordKindLabel(entry)} ${name}, awaiting your confirmation`}
      className="flex flex-col gap-1.5 rounded-lg border bg-card p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      ref={
        focused
          ? (node) => {
              if (node === null) return;
              node.scrollIntoView({ block: "nearest" });
              node.focus({ preventScroll: true });
              onFocused();
            }
          : undefined
      }
    >
      <RecordEntryText entry={entry} />
      <RecordEntryMeta entry={entry} threadRef={threadRef} sources={[]} />
      {editing ? (
        <ThreadRecordEditor
          entry={entry}
          utc={utc}
          busy={writes.busy}
          canSave={writes.canRevise}
          onSave={(draft) =>
            void writes.save(entry, draft, `${name} confirmed`).then((saved) => {
              if (saved) setEditing(false);
            })
          }
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="ml-5.5 flex flex-wrap items-center gap-1.5">
          <HelpButton
            help={writes.canRevise ? "Apply it to this thread as written." : READ_ONLY_HELP}
            variant="default"
            disabled={!writes.canRevise || writes.busy}
            onClick={() => void writes.save(entry, entryDraft(entry), `${name} confirmed`)}
          >
            Confirm
          </HelpButton>
          <HelpButton
            help={writes.canRevise ? "Change it, then confirm your version." : READ_ONLY_HELP}
            variant="outline"
            disabled={!writes.canRevise || writes.busy}
            onClick={() => setEditing(true)}
          >
            Edit
          </HelpButton>
          <HelpButton
            help={writes.canRetire ? "Drop it without applying it." : READ_ONLY_HELP}
            variant="ghost-muted"
            disabled={!writes.canRetire || writes.busy}
            onClick={() => void writes.retire(entry, `${name} discarded`)}
          >
            Discard
          </HelpButton>
        </div>
      )}
    </div>
  );
}
