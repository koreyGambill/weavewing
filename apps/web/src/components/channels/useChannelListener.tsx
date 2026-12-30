import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { AuthAccessWriteScope, type Channel, type EnvironmentId } from "@weave/contracts";
import { useState, type ReactNode } from "react";

import { useThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { channelDispatch } from "../../state/channels";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportGroupMutation } from "../sidebar/useGroupMutation";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ChannelListener, type ListenerDraft } from "./ChannelListener";
import {
  feedListenerInput,
  feedListenerTask,
  feedNameAtom,
  feedNameFromText,
} from "./feedListener";

/** The draft of a feed's listening thread, saved with the feed's other settings. */
export function useChannelListener(environmentId: EnvironmentId, channel: Channel) {
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.feedListeners === true;
  const canSave = useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(environmentId));
  const canAllowOutside = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const dispatch = useAtomCommand(channelDispatch, { reportFailure: false });
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).data?.tasks;
  const feedName = useAtomValue(feedNameAtom(environmentId));
  const [draft, setDraft] = useState<ListenerDraft | null | undefined>();
  const [nameDraft, setNameDraft] = useState("");
  const [nameInvalid, setNameInvalid] = useState(false);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const stored = tasks === undefined ? null : feedListenerTask(tasks, channel.id);
  const storedDraft =
    stored?.task.threadId == null
      ? null
      : {
          threadId: stored.task.threadId,
          listen: stored.listen,
          outside: channel.listenerOutsideThreadId === stored.task.threadId,
        };
  const value = draft === undefined ? storedDraft : draft;
  const shell = useThreadShell(value ? scopeThreadRef(environmentId, value.threadId) : null);
  const needsName = value?.listen === "addressed" && feedName === "";

  /** Whether the draft can be saved, marking the name when it cannot. */
  const ready = () => {
    // An untouched listener without a name hears nothing, but never keeps other settings from saving.
    const untouched = draft === undefined && nameDraft.trim() === "";
    const valid = !needsName || untouched || Boolean(feedNameFromText(nameDraft));
    setNameInvalid(!valid);
    return valid;
  };
  const save = async (): Promise<boolean> => {
    if (needsName && nameDraft.trim() !== "") {
      const named = await updateSettings({
        environmentId,
        input: { patch: { feedName: feedNameFromText(nameDraft) ?? "" } },
      });
      reportGroupMutation(named, "Could not save your name in channels");
      if (named._tag !== "Success") return false;
    }
    if (draft === undefined) return true;
    if (draft === null) {
      if (stored === null) return true;
      const removed = await remove({ environmentId, input: { id: stored.task.id } });
      reportGroupMutation(removed, "Could not stop the thread from listening");
      return removed._tag === "Success";
    }
    if (shell === null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not save the listening thread",
          description: "That thread was archived or deleted. Choose another one.",
        }),
      );
      return false;
    }
    const saved = await upsert({
      environmentId,
      input: feedListenerInput(channel, shell, draft.listen, stored),
    });
    reportGroupMutation(saved, "Could not save the listening thread");
    if (saved._tag !== "Success") return false;
    // Saved after the thread, whose change ends an earlier permission.
    if (draft.outside === (channel.listenerOutsideThreadId === draft.threadId)) return true;
    const allowed = await dispatch({
      environmentId,
      input: {
        type: "channel.set-listener-outside",
        channelId: channel.id,
        threadId: draft.outside ? draft.threadId : null,
      },
    });
    reportGroupMutation(allowed, "Could not save who may wake the thread");
    return allowed._tag === "Success";
  };
  const field = (saving: boolean): ReactNode =>
    channel.kind !== "feed" || !supported || tasks === undefined ? null : (
      <ChannelListener
        environmentId={environmentId}
        value={value}
        feedName={feedName}
        nameDraft={nameDraft}
        nameInvalid={nameInvalid}
        disabled={saving || !canSave}
        canAllowOutside={canAllowOutside}
        onChange={setDraft}
        onNameChange={(name) => {
          setNameDraft(name);
          setNameInvalid(false);
        }}
      />
    );
  return { ready, save, field };
}
