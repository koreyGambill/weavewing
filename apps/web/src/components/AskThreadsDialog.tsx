import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@weave/contracts";
import { type ClipboardEvent, type DragEvent, useId, useState } from "react";
import { create } from "zustand";

import { randomUUID } from "../lib/utils";
import { useThreadShell, useThreadShells } from "../state/entities";
import { orchestrationEnvironment } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";
import { useThreadSelectionStore } from "../threadSelectionStore";
import {
  ASK_EFFECT_LABELS,
  askCandidates,
  askClosedText,
  askEffect,
  askSummary,
} from "./askThreads.logic";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";

interface AskRequest {
  /** The thread that collects the replies. */
  readonly collector: ScopedThreadRef;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Whether the user already picked these threads, so they start out checked. */
  readonly picked: boolean;
}

const useAskRequest = create<{ readonly request: AskRequest | null }>(() => ({ request: null }));

/** Opens the message to several threads; nothing is sent before the user confirms there. */
export const openAskThreads = (request: AskRequest) => useAskRequest.setState({ request });

const close = () => useAskRequest.setState({ request: null });

export function AskThreadsDialogHost() {
  const request = useAskRequest((state) => state.request);
  return request === null ? null : <AskThreadsDialog request={request} />;
}

/** How long the notice may take to reach the chat after the server confirmed the message. */
const ROW_WAIT_MS = 600;

/** Whether the notice for this message shows up in a chat on screen. */
async function askedRowInView(requestId: string): Promise<boolean> {
  const row = `[data-asked-threads$="${CSS.escape(encodeURIComponent(`user:${requestId}`))}"]`;
  const until = performance.now() + ROW_WAIT_MS;
  while (performance.now() < until) {
    const element = document.querySelector(row);
    if (element !== null)
      return new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve(entry?.isIntersecting === true);
        });
        observer.observe(element);
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

function AskThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <li>
      <label className="flex min-w-0 items-center gap-2 py-1.5 text-sm">
        <Checkbox checked={props.checked} onCheckedChange={props.onCheckedChange} />
        <span className="min-w-0 flex-1 truncate">{props.thread.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {ASK_EFFECT_LABELS[askEffect(props.thread)]}
        </span>
      </label>
    </li>
  );
}

function AskThreadsDialog({ request }: { readonly request: AskRequest }) {
  const { collector } = request;
  const id = useId();
  const collectorShell = useThreadShell(collector);
  // An archived thread leaves the list, so its title is kept from when the dialog opened.
  const [openedTitle] = useState(collectorShell?.title);
  const collectorTitle = collectorShell?.title ?? openedTitle ?? "This thread";
  const collectorClosed = collectorShell === null || collectorShell.archivedAt !== null;
  const shells = useThreadShells();
  // What a thread is doing can change while the dialog is open.
  const { reachable, elsewhere } = askCandidates(
    request.threads.map(
      (thread) =>
        shells.find(
          (shell) => shell.id === thread.id && shell.environmentId === thread.environmentId,
        ) ?? thread,
    ),
    collector,
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(request.picked ? reachable.map((thread) => thread.id) : []),
  );
  const [text, setText] = useState("");
  const [attachmentRefused, setAttachmentRefused] = useState(false);
  const [sending, setSending] = useState(false);
  // One id per question, so sending it again reaches nobody twice and completes the same notice.
  // A changed text is a new question to whoever was missed.
  const [question, setQuestion] = useState({ text: "", requestId: "" });
  const askThreads = useAtomCommand(orchestrationEnvironment.askThreads, { reportFailure: false });
  const permitted = useAtomValue(
    orchestrationEnvironment.askThreads.permissionAtom(collector.environmentId),
  );
  // Threads a first try reached; a second one goes only to the rest.
  const [sent, setSent] = useState<ReadonlyArray<string>>([]);
  const offered = reachable.filter((thread) => !sent.includes(thread.id));
  const recipients = offered.filter((thread) => chosen.has(thread.id));
  const summary = askSummary(recipients.map(askEffect));

  const paste = (event: ClipboardEvent) =>
    setAttachmentRefused(event.clipboardData.files.length > 0);
  const dragOver = (event: DragEvent) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  };
  const drop = (event: DragEvent) => {
    if (event.dataTransfer.files.length === 0) return;
    // The browser would open the file in place of the app, and the text would be gone.
    event.preventDefault();
    event.stopPropagation();
    setAttachmentRefused(true);
  };

  const send = async () => {
    const trimmed = text.trim();
    const requestId = question.text === trimmed ? question.requestId : randomUUID();
    setQuestion({ text: trimmed, requestId });
    setSending(true);
    const result = await askThreads({
      environmentId: collector.environmentId,
      input: {
        threadId: collector.threadId,
        threadIds: recipients.map((thread) => thread.id),
        text: trimmed,
        requestId,
        creationSource: "web",
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not send the message",
        description: error instanceof Error ? error.message : undefined,
      });
      return;
    }
    const { sentThreadIds, failedThreadIds } = result.value;
    const failed = recipients.filter((thread) => failedThreadIds.includes(thread.id));
    useThreadSelectionStore
      .getState()
      .removeFromSelection(
        sentThreadIds.map((threadId) =>
          scopedThreadKey(scopeThreadRef(collector.environmentId, threadId)),
        ),
      );
    if (failed.length === 0) {
      close();
      // The asking thread shows the same, so say it only to someone who does not see that.
      if (await askedRowInView(requestId)) return;
      toastManager.add({
        type: "success",
        title: `Sent to ${sentThreadIds.length} ${sentThreadIds.length === 1 ? "thread" : "threads"}`,
        description: `Their replies arrive in "${collectorTitle}".`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: `Sent to ${sentThreadIds.length} of ${recipients.length} threads`,
      description: `Not sent to ${failed.map((thread) => thread.title).join(", ")}. You can try again.`,
    });
    setSent((earlier) => [...earlier, ...sentThreadIds]);
    setChosen(new Set(failedThreadIds));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg" onDragOver={dragOver} onDrop={drop}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <DialogHeader>
            <DialogTitle>Message several threads</DialogTitle>
            <DialogDescription>
              {collectorClosed
                ? askClosedText(collectorTitle, sent.length > 0)
                : `Replies are collected in "${collectorTitle}".`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-text`}>Message</Label>
                <Textarea
                  id={`${id}-text`}
                  autoFocus
                  value={text}
                  // What is typed now would be lost once the dialog closes.
                  readOnly={sending}
                  aria-describedby={attachmentRefused ? `${id}-refused` : undefined}
                  onPaste={paste}
                  onChange={(event) => {
                    setText(event.target.value);
                    // Text pasted along with an image must not hide that the image stayed out.
                    if ((event.nativeEvent as InputEvent).inputType !== "insertFromPaste")
                      setAttachmentRefused(false);
                  }}
                />
                {attachmentRefused ? (
                  <p id={`${id}-refused`} role="alert" className="text-sm text-destructive">
                    Only text can be sent to several threads, so nothing was attached.
                  </p>
                ) : null}
              </div>
              {/* Scrolls by itself, so the cost and the limit below stay in view. */}
              <ul
                aria-label="Threads"
                className="-mx-1 flex max-h-64 flex-col overflow-y-auto px-1"
              >
                {offered.map((thread) => (
                  <AskThreadRow
                    key={thread.id}
                    thread={thread}
                    checked={chosen.has(thread.id)}
                    onCheckedChange={(checked) =>
                      setChosen((current) => {
                        const next = new Set(current);
                        if (checked) next.add(thread.id);
                        else next.delete(thread.id);
                        return next;
                      })
                    }
                  />
                ))}
              </ul>
              {elsewhere > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {elsewhere === 1
                    ? "1 selected thread is on another computer and does not get this message."
                    : `${elsewhere} selected threads are on another computer and do not get this message.`}
                </p>
              ) : null}
              <p aria-live="polite" className="text-sm text-muted-foreground">
                {collectorClosed
                  ? null
                  : reachable.length > 0
                    ? summary.text
                    : request.picked
                      ? "None of the selected threads can get this message."
                      : "No other thread is working. Select threads in the sidebar first."}
              </p>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                collectorClosed || !summary.sendable || text.trim() === "" || sending || !permitted
              }
            >
              {recipients.length === 0
                ? "Send"
                : `Send to ${recipients.length} ${recipients.length === 1 ? "thread" : "threads"}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
