import { MAX_LISTENER_MESSAGES } from "@weave/contracts";

/** Why messages wait after a run without the owner. A higher count is one all its feeds share. */
export const listenerPausedText = (messages: number) =>
  `The listening thread paused after ${messages} messages without you${
    messages > MAX_LISTENER_MESSAGES ? " in all its channels" : ""
  }. New ones wait for it.`;

/** Why messages wait when the listening thread has no folder to start in. */
export const listenerWithoutFolderText = (threadTitle: string | undefined) =>
  `Messages wait. ${threadTitle ?? "The listening thread"} can’t start, because its folder could not be set up.`;
