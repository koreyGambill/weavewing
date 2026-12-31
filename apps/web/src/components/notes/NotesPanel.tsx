import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EditorId,
  type EnvironmentId,
  type ProfileId,
  type ResolvedKeybindingsConfig,
  type ThreadId,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useEffect, useEffectEvent, useRef, useState, type RefCallback } from "react";
import { CircleHelpIcon, EyeIcon, PencilIcon, SendIcon, SettingsIcon } from "lucide-react";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import {
  threadNoteGet,
  threadNotesSettings,
  updateThreadNotesSettings,
} from "../../state/threadNotes";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import ChatMarkdown from "../ChatMarkdown";
import { PinnedFileActions } from "../files/PinnedFileActions";
import { subscribeDocumentReturn } from "../../lib/documentActivity";
import { randomUUID } from "../../lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import {
  copyAndLoadNote,
  editNote,
  flushNote,
  insertNoteText,
  movedCursor,
  noteInput,
  receiveNote,
  resendNote,
  retryNote,
  saveImageLink,
  useNoteDraft,
  type NoteOwner,
} from "./noteDraft";

// Keeps the separator for a root (/ or C:\) so relative links still resolve there.
function noteDirectory(notePath: string) {
  const separator = Math.max(notePath.lastIndexOf("/"), notePath.lastIndexOf("\\"));
  const directory = notePath.slice(0, separator);
  return directory === "" || directory.endsWith(":") ? notePath.slice(0, separator + 1) : directory;
}
/** How soon a change made on the page in another window or on another computer shows. */
const PAGE_FOLLOW_MS = 2_000;

/** Shows text from elsewhere in the field without moving the cursor, which React would do. */
function showKeepingCursor(field: HTMLTextAreaElement, text: string) {
  if (field.value === text) return;
  const { value, selectionStart, selectionEnd, scrollTop } = field;
  field.value = text;
  field.setSelectionRange(
    movedCursor(value, text, selectionStart),
    movedCursor(value, text, selectionEnd),
  );
  field.scrollTop = scrollTop;
}

const imageFiles = (files: FileList) => [...files].filter((file) => file.type.startsWith("image/"));

const ownerOf = (threadId: ThreadId | null, profileId: ProfileId | undefined): NoteOwner =>
  threadId ?? (profileId === undefined ? null : { profileId });

export function NotesPanel({
  environmentId,
  threadId,
  profile,
  fileActions,
  editorRef,
}: {
  readonly environmentId: EnvironmentId;
  /** The thread, or null for the computer's own page. */
  readonly threadId: ThreadId | null;
  /** Whose page it is, once there are several profiles. The first one's has no id. */
  readonly profile?: { readonly id: ProfileId | undefined; readonly name: string } | undefined;
  /** Shows the core file actions for the note file; Notes stays bound to that one file. */
  readonly fileActions?: {
    readonly projectName: string | null;
    readonly keybindings: ResolvedKeybindingsConfig;
    readonly availableEditors: ReadonlyArray<EditorId>;
  };
  readonly editorRef?: RefCallback<HTMLTextAreaElement>;
}) {
  const profileId = profile?.id;
  const owner = ownerOf(threadId, profileId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead ? threadNoteGet({ environmentId, input: noteInput(owner) }) : null,
  );
  const settings = useEnvironmentQuery(
    canRead ? threadNotesSettings({ environmentId, input: {} }) : null,
  );
  const draft = useNoteDraft(environmentId, owner);
  const canWrite = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canConfigure = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const updateSettings = useAtomCommand(updateThreadNotesSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [directory, setDirectory] = useState("");
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const attachField = (editor: HTMLTextAreaElement | null) => {
    field.current = editor;
    const detach = editorRef?.(editor);
    return () => {
      field.current = null;
      detach?.();
    };
  };
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Server refreshes reconcile only clean drafts; unsaved edits survive panel navigation.
  useEffect(() => {
    if (query.data && receiveNote(environmentId, query.data) && field.current)
      showKeepingCursor(field.current, query.data.text);
  }, [environmentId, query.data]);
  // An answer with the same text still says that the server can be reached again.
  const answeredAt = query.dataUpdatedAt;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Sends a save again that never reached the server, once the server answers.
  useEffect(() => {
    if (answeredAt > 0) resendNote(environmentId, ownerOf(threadId, profileId));
  }, [answeredAt, environmentId, threadId, profileId]);
  const ask = useEffectEvent(() => {
    // Asking again would cancel a request that a slow connection still answers.
    if (document.visibilityState === "visible" && !query.isPending) query.refresh();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Follows a page that other windows and computers edit, with a timer and window focus.
  useEffect(() => {
    if (threadId !== null) return;
    const timer = setInterval(ask, PAGE_FOLLOW_MS);
    const stopReturn = subscribeDocumentReturn(ask);
    return () => {
      clearInterval(timer);
      stopReturn();
    };
  }, [threadId]);
  async function insertImages(files: ReadonlyArray<File>, cursor: number) {
    if (!draft) return;
    setError(null);
    const anchor = { notePath: draft.note.path, prefix: draft.text.slice(0, cursor) };
    const links: string[] = [];
    const failures: string[] = [];
    for (const file of files) {
      try {
        links.push(await saveImageLink(environmentId, owner, anchor.notePath, file));
      } catch (cause) {
        failures.push(
          `${file.name}: ${cause instanceof Error ? cause.message : "Could not save the image."}`,
        );
      }
    }
    if (links.length > 0 && !insertNoteText(environmentId, owner, anchor, links.join("\n")))
      failures.push("The notes directory changed while the image was saving.");
    if (failures.length > 0) setError(failures.join(" "));
  }
  async function copyAndLoad() {
    setError(null);
    setReplacing(true);
    try {
      if (await copyAndLoadNote(environmentId, owner))
        toastManager.add({ type: "success", title: "Your text is on the clipboard" });
      field.current?.focus();
      query.refresh();
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : "Could not load the saved note."} Your text is still here.`,
      );
    }
    setReplacing(false);
  }
  async function shareSelection(threadId: ThreadId) {
    const selectedText = draft?.text.slice(selection.start, selection.end);
    setSending(true);
    setError(null);
    try {
      await flushNote(environmentId, threadId);
      const note = await flushNote(environmentId, threadId);
      if (!note.revision) {
        setError("Save the note before sharing it.");
      } else if (
        !selectedText ||
        note.text.slice(selection.start, selection.end) !== selectedText
      ) {
        setError("The selected text changed while saving. Select it again before sharing.");
      } else {
        useComposerDraftStore.getState().addReviewComment(
          { environmentId, threadId },
          {
            id: `note-${randomUUID()}`,
            sectionId: `note-${threadId}`,
            sectionTitle: "Personal note",
            filePath: note.path,
            startIndex: selection.start,
            endIndex: selection.end,
            rangeLabel: `Selected note text (${selection.start}-${selection.end})`,
            text: selectedText,
            diff: "",
          },
        );
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not add the selection to the composer.",
      );
    }
    setSending(false);
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-border px-1">
        <span role="status" className="px-1 text-2xs text-muted-foreground">
          {draft ? (draft.saving ? "Saving…" : draft.dirty ? "Unsaved" : "Saved") : ""}
        </span>
        <div className="flex items-center gap-0.5">
          {fileActions && draft && threadId !== null ? (
            <>
              <PinnedFileActions
                environmentId={environmentId}
                threadRef={scopeThreadRef(environmentId, threadId)}
                absolutePath={draft.note.path}
                {...fileActions}
              />
              <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />
            </>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-micro"
                  aria-label={viewing ? "Edit notes" : "View notes"}
                  disabled={!draft || sending}
                  onClick={() => {
                    setSelection({ start: 0, end: 0 });
                    setViewing(!viewing);
                  }}
                />
              }
            >
              {viewing ? <PencilIcon /> : <EyeIcon />}
            </TooltipTrigger>
            <TooltipPopup>{viewing ? "Edit notes" : "View notes"}</TooltipPopup>
          </Tooltip>
          <Popover>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={<Button variant="ghost" size="icon-micro" aria-label="Notes help" />}
                  />
                }
              >
                <CircleHelpIcon />
              </TooltipTrigger>
              <TooltipPopup>Notes help</TooltipPopup>
            </Tooltip>
            <PopoverPopup align="end" width="md">
              <div className="space-y-3 text-xs text-muted-foreground">
                <p>
                  {threadId === null
                    ? `${profile ? `The page of ${profile.name} on this computer` : "One page for this computer"}, not for a thread. Weavewing sends it to no agent.`
                    : "Notes stay private until you add selected text to chat."}
                </p>
                {draft && (
                  <>
                    <p className="break-all select-text">{draft.note.path}</p>
                    {draft.note.resumeCommand && (
                      <code className="block break-all select-text">
                        {draft.note.resumeCommand}
                      </code>
                    )}
                    {threadId !== null && <p>{draft.note.resumeExplanation}</p>}
                  </>
                )}
              </div>
            </PopoverPopup>
          </Popover>
          {!viewing && threadId !== null && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-micro"
                    aria-label="Add selection to chat"
                    disabled={
                      !canWrite ||
                      sending ||
                      selection.end <= selection.start ||
                      !draft ||
                      !!draft.error
                    }
                    onClick={() => void shareSelection(threadId)}
                  >
                    <SendIcon />
                  </Button>
                }
              />
              <TooltipPopup>Add selection to chat</TooltipPopup>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-micro"
                  aria-label="Notes directory"
                  disabled={sending}
                  onClick={() => {
                    setDirectory(settings.data?.directory ?? "");
                    setShowSettings(!showSettings);
                  }}
                />
              }
            >
              <SettingsIcon />
            </TooltipTrigger>
            <TooltipPopup>Notes directory</TooltipPopup>
          </Tooltip>
        </div>
      </div>
      {showSettings && (
        <div className="flex shrink-0 flex-col gap-2 border-b p-2">
          {draft && threadId !== null && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.includeThreadId}
                disabled={!canWrite || sending}
                onChange={(event) =>
                  editNote(environmentId, threadId, { includeThreadId: event.target.checked })
                }
              />
              Include thread ID in file
            </label>
          )}
          {draft && profile && (
            <div className="text-xs">
              File of this page
              <p className="break-all text-muted-foreground select-text">{draft.note.path}</p>
            </div>
          )}
          <label className="text-xs" htmlFor="notes-directory">
            Notes directory on this environment
          </label>
          <Input
            id="notes-directory"
            disabled={sending}
            value={directory}
            onChange={(event) => setDirectory(event.target.value)}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon-micro" aria-label="About notes directories" />
              }
            >
              <CircleHelpIcon />
            </TooltipTrigger>
            <TooltipPopup>
              Opens notes in the new directory. Existing files stay where they are.
            </TooltipPopup>
          </Tooltip>
          <Button
            variant="outline"
            size="sm"
            disabled={!canConfigure || sending}
            onClick={async () => {
              const result = await updateSettings({ environmentId, input: { directory } });
              if (result._tag === "Failure") {
                setError(
                  "Could not set the notes directory. Use an absolute path on this environment.",
                );
                return;
              }
              settings.refresh();
              query.refresh();
              setShowSettings(false);
            }}
          >
            Use directory
          </Button>
        </div>
      )}
      {(query.error || error || draft?.error) && (
        <div role="alert" className="rounded-lg border border-destructive p-3 text-sm">
          <p>{draft?.error ?? error ?? query.error}</p>
          {draft?.error && error && <p>{error}</p>}
          {draft?.conflict && (
            <Button
              variant="outline"
              size="sm"
              disabled={replacing}
              onClick={() => void copyAndLoad()}
            >
              Copy my text and load the saved note
            </Button>
          )}
          {draft?.error && !draft.conflict && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void retryNote(environmentId, owner).catch(() => {});
              }}
            >
              Retry save
            </Button>
          )}
          {!draft?.unsent && !draft?.conflict && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setError(null);
                  if (query.data) receiveNote(environmentId, query.data, true);
                  query.refresh();
                }}
              >
                Reload saved note
              </Button>
              <p className="mt-2 text-xs">Copy your unsaved text before reloading.</p>
            </>
          )}
        </div>
      )}
      {draft ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col p-1">
            {viewing ? (
              <div aria-label="Notes preview" className="min-h-0 flex-1 overflow-auto">
                {draft.text ? (
                  <ChatMarkdown
                    text={draft.text}
                    cwd={undefined}
                    environmentId={environmentId}
                    threadRef={threadId === null ? undefined : { environmentId, threadId }}
                    imageBaseDir={noteDirectory(draft.note.path)}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">No notes yet.</p>
                )}
              </div>
            ) : (
              <Textarea
                size="document"
                ref={attachField}
                aria-label={threadId === null ? "Notes" : "Personal thread notes"}
                value={draft.text}
                disabled={!canWrite || sending}
                readOnly={replacing}
                className="min-h-0 flex-1 overflow-auto"
                placeholder="Write your own notes in Markdown…"
                onChange={(event) => editNote(environmentId, owner, { text: event.target.value })}
                onSelect={(event) =>
                  setSelection({
                    start: event.currentTarget.selectionStart,
                    end: event.currentTarget.selectionEnd,
                  })
                }
                onBlur={() => {
                  void flushNote(environmentId, owner).catch(() => {});
                }}
                onPaste={(event) => {
                  const files = imageFiles(event.clipboardData.files);
                  if (files.length === 0) return;
                  event.preventDefault();
                  void insertImages(files, event.currentTarget.selectionEnd);
                }}
                onDragOver={(event) => {
                  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
                }}
                onDrop={(event) => {
                  const files = imageFiles(event.dataTransfer.files);
                  if (files.length === 0) return;
                  event.preventDefault();
                  void insertImages(files, event.currentTarget.selectionEnd);
                }}
              />
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {query.isPending ? "Loading notes…" : "Notes are unavailable."}
        </p>
      )}
    </div>
  );
}
