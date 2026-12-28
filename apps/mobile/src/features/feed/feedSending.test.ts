import { AsyncResult } from "effect/reactivity";
import { ChannelError } from "@weave/contracts";
import { Cause } from "effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const drafts = vi.hoisted(() => new Map<string, string>());
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: (key: string) => ({ text: drafts.get(key) ?? "" }),
  setComposerDraftText: (key: string, text: string) => drafts.set(key, text),
}));

import { appAtomRegistry } from "../../state/atom-registry";
import {
  FEED_OFFLINE_TEXT,
  feedSendingAtom,
  sendFeedDrafts,
  settleFeedSending,
} from "./feedSending";

const key = "office:feed-answer:reports:1";
const state = () => appAtomRegistry.get(feedSendingAtom(key));
const send = (answer: () => Promise<unknown>, connected = true) =>
  sendFeedDrafts({ draftKeys: [key], connected, after: 3, send: answer as never });
const ok = async () => AsyncResult.success(undefined);
const failed = (error: unknown) => async () => AsyncResult.failure(Cause.fail(error));

beforeEach(() => {
  drafts.clear();
  drafts.set(key, "Forty left?");
  appAtomRegistry.set(feedSendingAtom(key), null);
});

it("sends once however often it is tapped, and keeps what was typed meanwhile", async () => {
  let finish = () => {};
  const answer = vi.fn(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return AsyncResult.success(undefined);
  });
  const first = send(answer);
  expect(await send(answer)).toBe(false);
  expect(state()).toEqual({ status: "sending" });
  drafts.set(key, "Forty left? And rent");
  finish();
  expect(await first).toBe(true);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(drafts.get(key)).toBe(" And rent");
  expect(state()).toBeNull();
});

it("keeps the text and asks nobody without a connection", async () => {
  const answer = vi.fn(ok);
  expect(await send(answer, false)).toBe(false);
  expect(answer).not.toHaveBeenCalled();
  expect(drafts.get(key)).toBe("Forty left?");
  expect(state()).toEqual({ status: "refused", message: FEED_OFFLINE_TEXT });
});

it("keeps a refused text and says why", async () => {
  await send(failed(new ChannelError({ reason: "post-not-found" })));
  expect(drafts.get(key)).toBe("Forty left?");
  expect(state()).toEqual({
    status: "refused",
    message: "Not sent. This post was deleted or has expired.",
  });
});

it("does not claim to know whether a text arrived when the connection ended", async () => {
  await send(failed({ _tag: "RpcClientError", message: "SocketCloseError" }));
  expect(drafts.get(key)).toBe("Forty left?");
  expect(state()).toEqual({ status: "unknown", texts: ["Forty left?"], after: 3 });
  settleFeedSending([key], ["Forty left?"]);
  expect(drafts.get(key)).toBe("");
  expect(state()).toBeNull();
});
