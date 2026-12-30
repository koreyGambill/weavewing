import type { ChannelPost } from "@weave/contracts";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { changeChannelDraft, useChannelDrafts } from "./channelDrafts";

/** The field below the messages. It writes to the open channel, or answers `answering`. */
export function ChannelComposer({
  channelName,
  draftKey,
  answering,
  stopAnswering,
  send,
}: {
  /** Null while all channels show, where only an answer has a place to go. */
  channelName: string | null;
  /** Where the draft is kept, or null without a place to write to. */
  draftKey: string | null;
  answering: ChannelPost | null;
  stopAnswering: () => void;
  /** Whether the message was sent. */
  send: (text: string) => Promise<boolean>;
}) {
  const draft = useChannelDrafts(({ drafts }) => (draftKey === null ? "" : drafts[draftKey])) ?? "";
  const [sending, setSending] = useState(false);
  const closed = channelName === null && answering === null;
  const label = answering
    ? `Answer ${answering.title}`
    : closed
      ? "Pick a channel to write in it"
      : `Message # ${channelName}`;
  const submit = async () => {
    if (!draft.trim() || sending || closed || draftKey === null) return;
    setSending(true);
    // The field stays open while a message is on its way, so what was typed since then stays.
    if (await send(draft.trim()))
      changeChannelDraft(draftKey, (current) =>
        current.startsWith(draft) ? current.slice(draft.length) : current,
      );
    setSending(false);
  };
  return (
    <form
      className="shrink-0 border-t px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {answering ? (
        <div className="mb-1.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate border-s-2 ps-2">
            Answer to <span className="text-foreground">{answering.title}</span>
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Stop answering"
            onClick={stopAnswering}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ) : null}
      <div className="flex items-end gap-1.5 [&_textarea]:resize-none">
        <Textarea
          // A new answer takes the focus to where it is written.
          key={answering?.id ?? "channel"}
          autoFocus={answering !== null}
          rows={1}
          aria-label={label}
          placeholder={answering ? "Answer" : label}
          disabled={closed}
          maxLength={answering ? 4000 : undefined}
          value={draft}
          onChange={({ currentTarget: { value } }) => {
            if (draftKey !== null) changeChannelDraft(draftKey, () => value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && answering) {
              event.stopPropagation();
              stopAnswering();
            }
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void submit();
          }}
        />
        {draft.trim() ? (
          <Button type="submit" size="icon" aria-label="Send" disabled={sending}>
            <ArrowUpIcon aria-hidden />
          </Button>
        ) : null}
      </div>
    </form>
  );
}
