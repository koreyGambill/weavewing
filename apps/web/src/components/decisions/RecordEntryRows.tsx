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
import { NotebookPenIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { HelpButton } from "../questions/ThreadCardShell";
import { SideToolTime, useSideToolPreferences } from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { entryDraft, ThreadRecordEditor } from "../threadRecord/ThreadRecordEditor";
import {
  threadRecordAdd,
  threadRecordRead,
  threadRecordRescope,
  threadRecordRestore,
  threadRecordRetire,
  threadRecordRevise,
} from "../threadRecord/threadRecordState";
import { ScopeChangeForm } from "./DecisionEditors";
import {
  DecisionScopeSelect,
  DecisionWidenPrompt,
  useDecisionScopeChoice,
} from "./DecisionScopeChoice";
import { recordEntryScope, recordKindLabel } from "./decisionsView.logic";

const READ_ONLY_HELP = "This connection can’t change the thread record.";

/** The element id of a record entry in the Decisions panel, for links that open it. */
const recordEntryElementId = (id: string) => `decisions-record-${id}`;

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

  /** Runs a write and returns the entry it wrote, or null when it failed. */
  async function run(
    write: () => Promise<AtomCommandResult<ThreadRecordEntry, unknown>>,
    success: string,
  ): Promise<ThreadRecordEntry | null> {
    if (busy) return null;
    setBusy(true);
    const result = await write();
    setBusy(false);
    toastResult(result, success);
    onChanged();
    return result._tag === "Success" ? result.value : null;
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
function RecordEntryText({
  entry,
  state,
}: {
  readonly entry: ThreadRecordEntry;
  /** How it left force, for History. */
  readonly state?: string;
}) {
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
        {state === undefined ? null : (
          <Badge variant="outline" size="sm">
            {state}
          </Badge>
        )}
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
  inset = true,
}: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  /** Indents it under the entry's icon; off where its row already does. */
  readonly inset?: boolean;
}) {
  const utc = useSideToolPreferences((state) => state.utc);
  const source =
    entry.threadId === threadRef.threadId
      ? null
      : sources.find(({ threadId }) => threadId === entry.threadId);
  const sourceTitle = source ? withoutInvisibleCharacters(source.title) : "";
  return (
    <p
      className={cn(
        "flex min-w-0 flex-wrap items-baseline gap-x-1 text-muted-foreground",
        inset && "ml-5.5",
      )}
    >
      <span className="min-w-0 wrap-anywhere">
        Covers {withoutInvisibleCharacters(entry.appliesTo)}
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
  onWithdrawn,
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
  /** The entry as withdrawn, so its row can stay in place with Undo. */
  readonly onWithdrawn: (entry: ThreadRecordEntry) => void;
  readonly onReachChanged: () => void;
}) {
  const writes = useRecordWrites(threadRef, onChanged);
  const canRescope = useAtomValue(threadRecordRescope.permissionAtom(threadRef.environmentId));
  const rescope = useAtomCommand(threadRecordRescope);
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
      <div className="ml-5.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <RecordEntryMeta entry={entry} threadRef={threadRef} sources={sources} inset={false} />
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
                ? `Stop applying it ${scope.kind === "thread" ? "in this thread" : `for ${decisionScopeLabel(scope)}`} from the next turn. Undo shows in its place; later, ${own ? "this thread's History" : "the History of the thread it came from"} can restore it.`
                : READ_ONLY_HELP
            }
            variant="ghost-muted"
            disabled={!writes.canRetire || writes.busy}
            onClick={() =>
              void writes.retire(entry, `${name} withdrawn`).then((retired) => {
                if (retired !== null) onWithdrawn(retired);
              })
            }
          >
            Withdraw
          </HelpButton>
        </span>
      </div>
      {mode === "edit" ? (
        <ThreadRecordEditor
          entry={entry}
          busy={writes.busy}
          canSave={writes.canRevise}
          onSave={(draft) =>
            void writes.save(entry, draft, `${name} saved`).then((saved) => {
              if (saved !== null) setMode(null);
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
            toastManager.add(
              stackedThreadToast({
                type: "success",
                title: `${name} now applies to ${decisionScopeLabel(recordEntryScope(changed))}`,
              }),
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
          busy={writes.busy}
          canSave={writes.canRevise}
          onSave={(draft) =>
            void writes.save(entry, draft, `${name} confirmed`).then((saved) => {
              if (saved !== null) setEditing(false);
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

/**
 * A standing instruction the user writes, in force once added. The record adds it for this
 * thread, then moves it to a wider scope the user chose and accepted the reach of.
 */
export function AddInstructionForm({
  threadRef,
  scopes,
  onAdded,
  onReachChanged,
  onCancel,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly scopes: ReadonlyArray<DecisionScopeOption>;
  /** `stayedHere` when the entry was added but the server refused its wider scope. */
  readonly onAdded: (entry: ThreadRecordEntry, outcome: { readonly stayedHere: boolean }) => void;
  readonly onReachChanged: () => void;
  readonly onCancel: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const canAdd = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const canRescope = useAtomValue(threadRecordRescope.permissionAtom(environmentId));
  const add = useAtomCommand(threadRecordAdd);
  const rescope = useAtomCommand(threadRecordRescope);
  const scopeChoice = useDecisionScopeChoice(scopes, { kind: "thread" });
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const wider = scopeChoice.chosen.scope.kind !== "thread";

  async function save(draft: ThreadRecordDraft) {
    if (busy || !canAdd || scopeChoice.pending !== undefined) return;
    setBusy(true);
    const added = await add({ environmentId, input: { threadId, entry: draft } });
    if (added._tag !== "Success") {
      setBusy(false);
      setRefusal(formatEnvironmentQueryError(added.cause));
      return;
    }
    if (!wider) {
      setBusy(false);
      return onAdded(added.value, { stayedHere: false });
    }
    const moved = await rescope({
      environmentId,
      input: {
        threadId,
        id: added.value.id,
        expectedRevision: added.value.revision,
        scope: scopeChoice.chosen.scope,
        ...(scopeChoice.wideningCount === undefined
          ? {}
          : { widening: { threadCount: scopeChoice.wideningCount } }),
      },
    });
    setBusy(false);
    if (moved._tag === "Success") return onAdded(moved.value, { stayedHere: false });
    // The entry exists for this thread; say so, so the user can change its scope from In force.
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: `${withoutInvisibleCharacters(added.value.label)} added for this thread only`,
        description: formatEnvironmentQueryError(moved.cause),
      }),
    );
    onReachChanged();
    onAdded(added.value, { stayedHere: true });
  }

  return (
    <section aria-label="Add standing instruction" className="border-b">
      <ThreadRecordEditor
        entry={null}
        busy={busy}
        canSave={canAdd && (!wider || canRescope) && scopeChoice.pending === undefined}
        onSave={(draft) => void save(draft)}
        onCancel={onCancel}
      >
        <div className="grid gap-1">
          <span>Scope</span>
          <DecisionScopeSelect choice={scopeChoice} disabled={busy || !canRescope} />
          <DecisionWidenPrompt choice={scopeChoice} />
        </div>
        {refusal === null ? null : (
          <p role="alert" className="text-destructive-foreground wrap-anywhere">
            {refusal}
          </p>
        )}
      </ThreadRecordEditor>
    </section>
  );
}

/** How a record entry left force, as History names it. */
function recordHistoryState(entry: Pick<ThreadRecordEntry, "state" | "retiredAs">) {
  if (entry.state === "expired") return "Expired";
  if (entry.retiredAs === "withdrawn") return "Withdrawn";
  if (entry.retiredAs === "discarded") return "Discarded";
  return "Retired";
}

/**
 * The thread record entries that left force, newest first: withdrawn ones offer Restore until
 * their end date, and the server refuses any it cannot put back.
 */
export function RecordHistory({
  threadRef,
  onRestored,
  onShowAll,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onRestored: (entry: ThreadRecordEntry) => void;
  readonly onShowAll: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const retired = useEnvironmentQuery(
    threadRecordRead({ environmentId, input: { threadId, view: "retired" } }),
  );
  const expired = useEnvironmentQuery(
    threadRecordRead({ environmentId, input: { threadId, view: "expired" } }),
  );
  const canRestore = useAtomValue(threadRecordRestore.permissionAtom(environmentId));
  const restore = useAtomCommand(threadRecordRestore);
  const [busy, setBusy] = useState(false);
  const [refusals, setRefusals] = useState<Readonly<Record<string, string>>>({});
  const [openedAt] = useState(() => Date.now());
  const entries = [...(retired.data?.entries ?? []), ...(expired.data?.entries ?? [])].toSorted(
    (a, b) => Date.parse(b.writtenAt) - Date.parse(a.writtenAt),
  );
  const more = retired.data?.next != null || expired.data?.next != null;
  const error = retired.error ?? expired.error;

  async function restoreEntry(entry: ThreadRecordEntry) {
    if (busy || !canRestore) return;
    setBusy(true);
    const result = await restore({
      environmentId,
      input: { threadId: entry.threadId, id: entry.id, expectedRevision: entry.revision },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastResult(result, `${withoutInvisibleCharacters(entry.label)} back in force`);
      retired.refresh();
      onRestored(result.value);
    } else {
      setRefusals((current) => ({
        ...current,
        [entry.id]: formatEnvironmentQueryError(result.cause),
      }));
    }
  }

  if (error !== null && entries.length === 0)
    return (
      <p className="flex items-center gap-2 border-b px-2.5 py-1.5 text-muted-foreground">
        <span className="min-w-0 flex-1">Couldn’t read the thread record: {error}</span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            retired.refresh();
            expired.refresh();
          }}
        >
          Retry
        </Button>
      </p>
    );
  if (entries.length === 0) return null;
  return (
    <section aria-label="Thread record history" className="text-xs">
      <h3 className="flex items-center gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">Standing instructions and record entries</span>
        {more ? (
          <Button size="xs" variant="ghost" onClick={onShowAll}>
            Show all
          </Button>
        ) : null}
      </h3>
      <ul>
        {entries.map((entry) => {
          const state = recordHistoryState(entry);
          const ended = entry.until !== undefined && Date.parse(entry.until) <= openedAt;
          const restorable = entry.state === "retired" && entry.retiredAs !== "discarded";
          const name = withoutInvisibleCharacters(entry.label);
          return (
            <li
              key={entry.id}
              aria-label={`${recordKindLabel(entry)} ${name}, ${state}`}
              className="border-b px-2.5 py-2 text-muted-foreground"
            >
              <RecordEntryText entry={entry} state={state} />
              <RecordEntryMeta entry={entry} threadRef={threadRef} sources={[]} />
              {!restorable ? null : ended ? (
                <p className="mt-1 ml-5.5">Can’t restore: its end date has passed.</p>
              ) : (
                <div className="mt-1 ml-5.5 flex min-w-0 flex-col items-start gap-1">
                  <HelpButton
                    help={
                      canRestore
                        ? "Put it back in force with the same wording, scope and end date."
                        : READ_ONLY_HELP
                    }
                    variant="outline"
                    disabled={!canRestore || busy}
                    onClick={() => void restoreEntry(entry)}
                  >
                    <Undo2Icon />
                    Restore
                  </HelpButton>
                  {refusals[entry.id] === undefined ? null : (
                    <p role="alert" className="text-destructive-foreground wrap-anywhere">
                      {refusals[entry.id]}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A record entry withdrawn in this panel: one muted line in its old place with Undo, which puts
 * it back in force in the thread it belongs to.
 */
export function WithdrawnRecordRow({
  entry,
  threadRef,
  onRestored,
}: {
  readonly entry: ThreadRecordEntry;
  readonly threadRef: ScopedThreadRef;
  readonly onRestored: (entry: ThreadRecordEntry) => void;
}) {
  const { environmentId } = threadRef;
  const canRestore = useAtomValue(threadRecordRestore.permissionAtom(environmentId));
  const restore = useAtomCommand(threadRecordRestore);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const name = withoutInvisibleCharacters(entry.label);

  async function undo() {
    if (busy || !canRestore) return;
    setBusy(true);
    const result = await restore({
      environmentId,
      input: { threadId: entry.threadId, id: entry.id, expectedRevision: entry.revision },
    });
    setBusy(false);
    if (result._tag === "Success") onRestored(result.value);
    else setRefusal(formatEnvironmentQueryError(result.cause));
  }

  return (
    <li
      aria-label={`${recordKindLabel(entry)} ${name}, withdrawn`}
      className="border-b px-2.5 py-1 text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <NotebookPenIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
        <Badge variant="outline" size="sm">
          Withdrawn
        </Badge>
        <HelpButton
          help={canRestore ? "Put it back in force, as it was." : READ_ONLY_HELP}
          variant="outline"
          disabled={!canRestore || busy}
          onClick={() => void undo()}
        >
          <Undo2Icon />
          Undo
        </HelpButton>
      </div>
      {refusal === null ? null : (
        <p role="alert" className="mt-1 text-destructive-foreground wrap-anywhere">
          {refusal}
        </p>
      )}
    </li>
  );
}
