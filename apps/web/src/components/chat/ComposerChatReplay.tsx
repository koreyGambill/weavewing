import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  CHAT_REPLAY_TOKEN_CHOICES,
  type ChatReplayPriority,
  type ScopedThreadRef,
  type ThreadChatReplayPreview,
} from "@weave/contracts";
import type { UnifiedSettings } from "@weave/contracts/settings";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadChatReplayGet } from "../../state/threadInsights";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const PRIORITY_LABELS: Record<ChatReplayPriority, string> = {
  chronological: "Chronological",
  user_first: "Your messages first",
};

const budgetLabel = (tokens: number) => `${tokens / 1_000}k tokens`;

/** How many runs a budget keeps of this thread's chat now, or null before the estimate loads. */
function turnsLabel(
  preview: ThreadChatReplayPreview | null,
  tokens: number,
  priority: ChatReplayPriority,
): string | null {
  const estimate = preview?.estimates.find(
    (entry) => entry.tokens === tokens && entry.priority === priority,
  );
  if (estimate === undefined) return null;
  return estimate.turns === 1 ? "about 1 turn" : `about ${estimate.turns} turns`;
}

/** What a replay leaves out or cannot do in this thread, in the order a reader needs it. */
function replayNotes(preview: ThreadChatReplayPreview | null): ReadonlyArray<string> {
  if (preview === null) return [];
  if (preview.unsupported === "delegated")
    return ["This thread takes its prompts from another agent, so it never replays chat."];
  return [
    ...(preview.eligibleMessages === 0 ? ["This thread has no chat to replay yet."] : []),
    ...(preview.inheritedMessages > 0
      ? ["Chat from the thread this one was forked from is never replayed."]
      : []),
    ...(preview.truncated
      ? ["Estimates count the newest 300 messages and your own newest 20."]
      : []),
  ];
}

/**
 * The Handoff tab's chat replay controls: how much chat from before a compaction the user's next
 * message carries, with this thread's turn estimate beside each budget. The setting is the
 * connection's, so it applies to every thread there.
 */
export function ComposerChatReplay({
  threadRef,
  settings,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly settings: UnifiedSettings;
}) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const canWrite = useEnvironmentScope(threadRef.environmentId, AuthSettingsWriteScope);
  const updateSettings = useUpdateEnvironmentSettings(threadRef.environmentId);
  const query = useEnvironmentQuery(
    canRead
      ? threadChatReplayGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const preview = query.data;
  const tokens = settings.chatReplayTokens;
  const priority = settings.chatReplayPriority;
  const optionLabel = (value: number) => {
    const turns = turnsLabel(preview, value, priority);
    return turns === null ? budgetLabel(value) : `${budgetLabel(value)} · ${turns}`;
  };
  const notes = replayNotes(preview);
  return (
    <section aria-label="Chat replay after compaction" className="mt-3 border-t pt-2 text-xs">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <div className="space-y-0.5">
          <span>Replay chat after compaction</span>
          <Select
            value={tokens === null ? "off" : String(tokens)}
            disabled={!canWrite}
            onValueChange={(next) => {
              if (next === "off") {
                updateSettings({ chatReplayTokens: null });
                return;
              }
              const choice = CHAT_REPLAY_TOKEN_CHOICES.find((value) => String(value) === next);
              if (choice !== undefined) updateSettings({ chatReplayTokens: choice });
            }}
          >
            <SelectTrigger aria-label="Replay chat after compaction" size="compact">
              <SelectValue>
                {(value: string) => (value === "off" ? "Off" : optionLabel(Number(value)))}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="off">Off</SelectItem>
              {CHAT_REPLAY_TOKEN_CHOICES.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {optionLabel(value)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="space-y-0.5">
          <span>Keep first</span>
          <Select
            value={priority}
            disabled={!canWrite || tokens === null}
            onValueChange={(next) => {
              if (next === "chronological" || next === "user_first")
                updateSettings({ chatReplayPriority: next });
            }}
          >
            <SelectTrigger aria-label="Replay priority" size="compact">
              <SelectValue>{PRIORITY_LABELS[priority]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="chronological">{PRIORITY_LABELS.chronological}</SelectItem>
              <SelectItem value="user_first">{PRIORITY_LABELS.user_first}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>
      <p className="mt-1.5 text-muted-foreground">
        After compaction, the next turn you start can include recent chat as history. Steering an
        active turn leaves replay for the next turn. Tool activity and attachments stay out. It is
        on by default, and this setting applies to every thread on this connection.
      </p>
      {!canWrite ? (
        <p className="mt-1 text-muted-foreground">This connection cannot change settings.</p>
      ) : null}
      {query.error && preview === null ? (
        <p className="mt-1 text-muted-foreground">Turn estimates are unavailable: {query.error}</p>
      ) : null}
      {notes.map((note) => (
        <p key={note} className="mt-1 text-muted-foreground">
          {note}
        </p>
      ))}
    </section>
  );
}
