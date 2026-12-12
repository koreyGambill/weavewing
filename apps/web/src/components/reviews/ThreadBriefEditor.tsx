import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  THREAD_BRIEF_MAX_LENGTH,
  type ScopedThreadRef,
  type ThreadWorkspace,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadListUpdate, threadWorkspaceGet } from "../../state/threadWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSideToolPreferences } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export function ThreadBriefEditor({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const timeZone = useSideToolPreferences((state) => (state.utc ? "UTC" : undefined));
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    readable ? threadWorkspaceGet({ environmentId, input: { threadId } }) : null,
  );
  const canWrite = useAtomValue(threadListUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(threadListUpdate, { reportFailure: false });
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const [saved, setSaved] = useState<ThreadWorkspace | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const workspace = saved && saved.revision > (query.data?.revision ?? 0) ? saved : query.data;
  if (!readable || !workspace) {
    return (
      <p role="status">{query.error ?? (readable ? "Loading brief…" : "Brief unavailable.")}</p>
    );
  }
  const brief = workspace.brief;
  const save = async () => {
    if (!draft || busy || !canWrite) return;
    setBusy(true);
    const result = await update({
      environmentId,
      input: {
        threadId,
        expectedRevision: workspace.revision,
        changes: [],
        brief: { expectedRevision: draft.revision, text: draft.text },
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.brief?.revision === draft.revision + 1) {
        setSaved(result.value);
        setDraft(null);
        setNotice("Brief saved.");
      } else {
        setNotice("This environment did not save the brief. Your edits are still here.");
      }
    } else {
      const error = squashAtomCommandFailure(result);
      setNotice(error instanceof Error ? error.message : String(error));
    }
    query.refresh();
  };
  const draftRefresh = () => {
    const store = useComposerDraftStore.getState();
    const current = store.getComposerDraft(threadRef)?.prompt ?? "";
    const request =
      "Refresh the historical thread brief using the latest conversation and evidence. Keep relevant constraints and sources, decisions and reasons, rejected options, ideas, and next steps. Preserve newer information. Read the current revision with thread_brief_read, then save with thread_brief_write.";
    if (!current.includes(request)) {
      store.setPrompt(threadRef, current ? `${current}\n\n${request}` : request);
    }
    setNotice("Refresh request added to the composer. Send it when ready.");
  };
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        Record constraints and sources, decisions and reasons, rejected options, ideas, next steps,
        and evidence.
      </p>
      {brief ? (
        <p className="text-muted-foreground">
          Revision {brief.revision} · {brief.author === "user" ? "Human" : "Agent"} edit ·{" "}
          {new Date(brief.updatedAt).toLocaleString(undefined, { timeZone })}
        </p>
      ) : null}
      {brief?.sourceRunAt ? (
        <p className="text-muted-foreground">
          Source run completed {new Date(brief.sourceRunAt).toLocaleString(undefined, { timeZone })}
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
        onChange={(event) =>
          setDraft({ text: event.target.value, revision: draft?.revision ?? brief?.revision ?? 0 })
        }
      />
      <div className="flex flex-wrap gap-2">
        {canWrite ? (
          <Button size="sm" onClick={() => void save()} disabled={!draft || busy}>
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
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
            Discard edits
          </Button>
        ) : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}
