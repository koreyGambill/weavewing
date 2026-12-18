import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  THREAD_BRIEF_MAX_LENGTH,
  type ScopedThreadRef,
  type ThreadBrief,
  type RunId,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { create } from "zustand";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import { THREAD_BRIEF_REFRESH_REQUEST } from "../automations/threadBriefTemplatePrompt";
import { threadBriefUpdate } from "../../state/threadWorkspace";
import { useBriefWorkspace } from "../../state/useBriefWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

interface BriefDraft {
  text: string;
  revision: number;
  sourceRunId?: RunId;
  saving?: boolean;
}

// Following a source can unmount the editor before the user returns to save or discard.
export const useBriefDrafts = create<ReadonlyMap<string, BriefDraft>>(() => new Map());

export function ThreadBriefEditor({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const timeZone = useSideToolPreferences((state) => (state.utc ? "UTC" : undefined));
  const { readable, query } = useBriefWorkspace(threadRef);
  const canWrite = useAtomValue(threadBriefUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(threadBriefUpdate, { reportFailure: false });
  const key = scopedThreadKey(threadRef);
  const draft = useBriefDrafts((drafts) => drafts.get(key));
  const busy = draft?.saving === true;
  const [saved, setSaved] = useState<ThreadBrief | null>(null);
  function setDraft(next: BriefDraft | null) {
    useBriefDrafts.setState((current) => {
      const drafts = new Map(current);
      if (next) drafts.set(key, next);
      else drafts.delete(key);
      return drafts;
    }, true);
  }
  const [notice, setNotice] = useState("");
  const workspace = query.data;
  if (!readable || !workspace) {
    return (
      <p role="status">{query.error ?? (readable ? "Loading brief…" : "Brief unavailable.")}</p>
    );
  }
  const brief =
    saved && saved.revision > (workspace.brief?.revision ?? 0) ? saved : workspace.brief;
  const revision = brief?.revision ?? 0;
  const conflicted = draft !== undefined && draft.revision !== revision;
  const save = async () => {
    if (!draft || conflicted || !canWrite || useBriefDrafts.getState().get(key) !== draft || busy)
      return;
    setDraft({ ...draft, saving: true });
    const result = await update({
      environmentId,
      input: {
        threadId,
        expectedRevision: draft.revision,
        text: draft.text,
        ...(draft.sourceRunId === undefined ? {} : { sourceRunId: draft.sourceRunId }),
      },
    });
    if (result._tag === "Success") {
      if (result.value?.revision === draft.revision + 1) {
        setSaved(result.value);
        setDraft(null);
        setNotice("Brief saved.");
      } else {
        setDraft(draft);
        setNotice("This environment did not save the brief. Your edits are still here.");
      }
    } else {
      setDraft(draft);
      const error = squashAtomCommandFailure(result);
      const reason = error instanceof Error ? error.message : String(error);
      setNotice(
        reason.includes("Unknown request tag")
          ? "This environment does not support brief edits yet. Your draft is still here."
          : reason,
      );
    }
    query.refresh();
  };
  const draftRefresh = () => {
    const store = useComposerDraftStore.getState();
    const current = store.getComposerDraft(threadRef)?.prompt ?? "";
    if (!current.includes(THREAD_BRIEF_REFRESH_REQUEST)) {
      store.setPrompt(
        threadRef,
        current ? `${current}\n\n${THREAD_BRIEF_REFRESH_REQUEST}` : THREAD_BRIEF_REFRESH_REQUEST,
      );
    }
    setNotice("Refresh request added to the composer. Send it when ready.");
  };
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        The handoff a later session starts from: the current facts and their reasons, then a map of
        their sources.
      </p>
      {conflicted ? (
        <p role="status">
          Your draft is based on revision {draft.revision}. Review the latest saved version below.
        </p>
      ) : brief ? (
        <p className="text-muted-foreground">
          Revision {brief.revision} · {brief.author === "user" ? "Human" : "Agent"} edit ·{" "}
          {new Date(brief.updatedAt).toLocaleString(undefined, { timeZone })}
        </p>
      ) : null}
      {!conflicted && brief?.sourceRunAt ? (
        <p className="text-muted-foreground">
          Source run {new Date(brief.sourceRunAt).toLocaleString(undefined, { timeZone })}
        </p>
      ) : null}
      {workspace.briefHasNewerRun ? (
        <p className="text-muted-foreground">Newer run activity is available.</p>
      ) : null}
      <Textarea
        aria-label="Thread brief"
        value={draft?.text ?? brief?.text ?? ""}
        maxLength={THREAD_BRIEF_MAX_LENGTH}
        readOnly={!canWrite}
        disabled={busy}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(
            !conflicted && text === (brief?.text ?? "")
              ? null
              : draft
                ? { ...draft, text }
                : {
                    text,
                    revision,
                    ...(workspace.briefSourceRunId === undefined
                      ? {}
                      : { sourceRunId: workspace.briefSourceRunId }),
                  },
          );
        }}
      />
      {conflicted ? (
        <div className="space-y-2">
          <p>Latest saved brief · revision {revision}</p>
          <Textarea aria-label="Latest saved brief" value={brief?.text ?? ""} readOnly />
          {canWrite ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDraft(draft.text === (brief?.text ?? "") ? null : { ...draft, revision });
                setNotice("Draft kept. Save when your edits are ready.");
              }}
            >
              Keep draft on revision {revision}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canWrite ? (
          <Button size="sm" onClick={() => void save()} disabled={!draft || conflicted || busy}>
            Save brief
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setNotice("");
            query.refresh();
          }}
        >
          Reload latest
        </Button>
        {canWrite ? (
          <Button size="sm" variant="outline" disabled={busy || !!draft} onClick={draftRefresh}>
            Draft refresh request
          </Button>
        ) : null}
        {draft ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setNotice("");
            }}
          >
            Discard edits
          </Button>
        ) : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}
