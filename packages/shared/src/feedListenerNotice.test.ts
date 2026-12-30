import { MAX_LISTENER_MESSAGES, MAX_LISTENER_THREAD_MESSAGES } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { listenerPausedText, listenerWithoutFolderText } from "./feedListenerNotice.ts";

it("says that a pause covers all feeds only when their shared limit caused it", () => {
  expect(listenerPausedText(MAX_LISTENER_MESSAGES)).toBe(
    "The listening thread paused after 10 messages without you. New ones wait for it.",
  );
  expect(listenerPausedText(MAX_LISTENER_THREAD_MESSAGES)).toBe(
    "The listening thread paused after 20 messages without you in all its channels. New ones wait for it.",
  );
});

it("names the thread that has no folder, or says which one it is", () => {
  expect(listenerWithoutFolderText("Front desk")).toContain("Front desk can’t start");
  expect(listenerWithoutFolderText(undefined)).toContain("The listening thread can’t start");
});
